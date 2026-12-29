import crypto from 'node:crypto';
import { Prisma, QmsTicket } from '@prisma/client';
import { prisma } from '../db/prisma';
import { emitTicketEvent } from './integration/webhooks';
import { recordAuditEvent } from '../services/auditService';
import { sendSms } from '../services/smsService';
import { kenyaToday } from '../utils/kenyaTime';
import { toE164 } from '../utils/phone';
import { logger } from '../utils/logger';
import { QMS_BRING_BACK_AFTER, QMS_MAX_CALL_SMS, QMS_NEARLY_NEXT_AHEAD, QMS_NO_SHOW_LONG_WAIT_MINUTES, QMS_REMOTE_DEFAULT_SERVICE_MINUTES, QMS_REMOTE_GRACE_MINUTES } from './constants';
import { callSms, feedbackSms, movedSms, remoteTicketSms, remoteTurnSms, ticketLabel, ticketSms } from './smsText';
import { createAlert } from './alertService';

/**
 * ACISI QMS tickets: taking a ticket, calling, sending on and closing.
 * A ticket carries no name and no health information; its phone number (if
 * given) is only for the SMS and is deleted at the end of the day
 * (jobs.ts). Every change is in the audit log, without the phone number.
 */

/** A request the queue can't carry out; the message is shown to staff or the patient. */
export class QmsError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = 'QmsError';
  }
}

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** 8 random characters for the patient's link (31^8 ≈ 850 billion). */
export function newPublicCode(): string {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

export const DESK_STATUSES = ['AVAILABLE', 'BREAK', 'AWAY'] as const;
export type DeskStatus = (typeof DESK_STATUSES)[number];

const minutesBetween = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60000));

async function clinicName(clinicId: string): Promise<string> {
  const clinic = await prisma.clinic.findUnique({ where: { id: clinicId }, select: { name: true } });
  return clinic?.name ?? 'ACISI';
}

async function activePoint(clinicId: string, servicePointId: string) {
  const point = await prisma.qmsServicePoint.findFirst({ where: { id: servicePointId, clinicId, isActive: true } });
  if (!point) throw new QmsError('That service point does not exist or is switched off.');
  return point;
}

/** The first active service point (lowest order): where new tickets start. */
export async function entryPoint(clinicId: string) {
  const point = await prisma.qmsServicePoint.findFirst({ where: { clinicId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
  if (!point) throw new QmsError('Add a service point first (Queue settings).');
  return point;
}

/** People ahead of a waiting ticket in its line: higher priority first, then who joined first. */
export async function peopleAhead(ticket: Pick<QmsTicket, 'id' | 'clinicId' | 'servicePointId' | 'priority' | 'joinedLineAt' | 'status'>): Promise<number> {
  if (ticket.status !== 'WAITING') return 0;
  return prisma.qmsTicket.count({
    where: {
      clinicId: ticket.clinicId,
      servicePointId: ticket.servicePointId,
      status: 'WAITING',
      id: { not: ticket.id },
      OR: ticket.priority
        ? [{ priority: true, joinedLineAt: { lt: ticket.joinedLineAt } }]
        : [{ priority: true }, { joinedLineAt: { lt: ticket.joinedLineAt } }],
    },
  });
}

/** A remote ticket whose patient hasn't reached the clinic yet: it keeps its place but is never called. */
export function isOnTheWay(t: Pick<QmsTicket, 'source' | 'arrivedAt'>): boolean {
  return t.source === 'REMOTE' && !t.arrivedAt;
}

/**
 * Minutes until a waiting ticket is likely called: people ahead × the room's
 * usual time per patient (last 7 days, else QMS_REMOTE_DEFAULT_SERVICE_MINUTES),
 * shared between the staff serving that line now (at least one).
 */
export async function estimateWaitMinutes(ticket: Pick<QmsTicket, 'id' | 'clinicId' | 'servicePointId' | 'priority' | 'joinedLineAt' | 'status'>): Promise<number> {
  const ahead = await peopleAhead(ticket);
  if (ahead === 0) return 0;
  const since = new Date(Date.now() - 7 * 86400000);
  const steps = await prisma.qmsTicketStep.findMany({
    where: { clinicId: ticket.clinicId, servicePointId: ticket.servicePointId, calledAt: { not: null, gte: since }, endedAt: { not: null }, outcome: { in: ['DONE', 'SENT_ON'] } },
    select: { calledAt: true, endedAt: true },
    orderBy: { calledAt: 'desc' },
    take: 200,
  });
  const minutes = steps.map((st) => (st.endedAt!.getTime() - st.calledAt!.getTime()) / 60000).filter((m) => m >= 0 && m < 240);
  const perPatient = minutes.length >= 5 ? Math.min(60, Math.max(2, minutes.reduce((a, b) => a + b, 0) / minutes.length)) : QMS_REMOTE_DEFAULT_SERVICE_MINUTES;
  const desks = Math.max(1, (await availableStaffIds(ticket.clinicId, ticket.servicePointId)).size);
  return Math.round((ahead * perPatient) / desks);
}

async function smsTicket(ticket: QmsTicket, message: string, purpose: string): Promise<boolean> {
  if (!ticket.qmsPhone) return false;
  const outcome = await sendSms(ticket.qmsPhone, message, purpose, ticket.clinicId);
  return outcome === 'sent';
}

export interface CreateTicketInput {
  clinicId: string;
  servicePointId?: string;
  phone?: string | null;
  priority?: boolean;
  source: 'DESK' | 'QR' | 'REMOTE' | 'API';
  staffId?: string;
  /** API only: the key the hospital's system used, and its own reference for the ticket. */
  apiKeyId?: string;
  externalRef?: string | null;
  /** REMOTE only: the patient's travel time (minutes). */
  travelMinutes?: number;
  /** ACISI clinics: the visit this ticket follows (src/qms/visitTicket.ts). */
  encounterId?: string;
}

export interface CreatedTicket {
  id: string;
  number: number;
  label: string;
  publicCode: string;
  servicePointName: string;
  peopleAhead: number;
  smsSent: boolean;
}

/** Takes a ticket (front desk or the patient's own phone) and texts the patient if a number was given. */
export async function createTicket(input: CreateTicketInput): Promise<CreatedTicket> {
  let phone: string | null = null;
  if (input.phone && input.phone.trim()) {
    try {
      phone = toE164(input.phone);
    } catch {
      throw new QmsError('That phone number is not valid. Use a Kenyan number like 0712 345 678, or leave it empty.');
    }
  }
  const point = input.servicePointId ? await activePoint(input.clinicId, input.servicePointId) : await entryPoint(input.clinicId);
  const day = kenyaToday();

  let ticket: QmsTicket | null = null;
  for (let attempt = 0; attempt < 5 && !ticket; attempt++) {
    try {
      ticket = await prisma.$transaction(async (tx) => {
        const last = await tx.qmsTicket.findFirst({ where: { clinicId: input.clinicId, day }, orderBy: { number: 'desc' }, select: { number: true } });
        const created = await tx.qmsTicket.create({
          data: {
            clinicId: input.clinicId,
            day,
            number: (last?.number ?? 0) + 1,
            publicCode: newPublicCode(),
            qmsPhone: phone,
            source: input.source,
            priority: input.source === 'REMOTE' ? false : Boolean(input.priority),
            travelMinutes: input.source === 'REMOTE' ? input.travelMinutes ?? null : null,
            servicePointId: point.id,
            createdByStaffId: input.staffId ?? null,
            encounterId: input.encounterId ?? null,
            qmsExternalRef: input.externalRef ?? null,
          },
        });
        await tx.qmsTicketStep.create({ data: { ticketId: created.id, clinicId: input.clinicId, servicePointId: point.id, joinedAt: created.joinedLineAt } });
        return created;
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        // The visit got its ticket a moment ago (two updates at once): nothing more to do.
        if (
          input.encounterId &&
          (await prisma.qmsTicket.findUnique({
            where: { encounterId: input.encounterId },
            select: { id: true },
          }))
        ) {
          throw new QmsError('This visit already has a ticket.', 409);
        }
        // Two tickets taken at the same moment got the same number: try again.
        continue;
      }
      throw err;
    }
  }
  if (!ticket) throw new QmsError('Could not take a ticket, please try again.', 503);

  const ahead = await peopleAhead(ticket);
  let smsSent = false;
  if (phone && input.source === 'REMOTE') {
    const leaveNow = (await estimateWaitMinutes(ticket)) <= (ticket.travelMinutes ?? 0);
    smsSent = await smsTicket(ticket, remoteTicketSms({ clinicName: await clinicName(ticket.clinicId), number: ticket.number, peopleAhead: ahead, publicCode: ticket.publicCode, leaveNow }), 'QMS_TICKET');
    if (leaveNow) await prisma.qmsTicket.update({ where: { id: ticket.id }, data: { leaveNowSentAt: new Date() } });
  } else if (phone) {
    smsSent = await smsTicket(ticket, ticketSms({ clinicName: await clinicName(ticket.clinicId), number: ticket.number, pointName: point.name, peopleAhead: ahead, publicCode: ticket.publicCode }), 'QMS_TICKET');
    // The ticket SMS already says how many are ahead: no separate "nearly next" when that's few.
    if (ahead <= QMS_NEARLY_NEXT_AHEAD) await prisma.qmsTicket.update({ where: { id: ticket.id }, data: { nearlyNextSentAt: new Date() } });
  }

  await recordAuditEvent({
    actorType: input.staffId ? 'STAFF' : 'SYSTEM',
    actorId: input.staffId,
    staffId: input.staffId,
    clinicId: input.clinicId,
    action: 'QMS_TICKET_CREATED',
    entityType: 'QmsTicket',
    entityId: ticket.id,
    metadata: { number: ticket.number, servicePointId: point.id, source: input.source, smsable: Boolean(phone), priority: ticket.priority, ...(ticket.travelMinutes != null ? { travelMinutes: ticket.travelMinutes } : {}), ...(input.apiKeyId ? { apiKeyId: input.apiKeyId } : {}) },
  });
  emitTicketEvent('QMS_TICKET_CREATED', ticket.id, input.clinicId);

  return { id: ticket.id, number: ticket.number, label: ticketLabel(ticket.number), publicCode: ticket.publicCode, servicePointName: point.name, peopleAhead: ahead, smsSent };
}

/* ------------------------------------------------------------------ desks */

export async function getDesk(staffId: string) {
  return prisma.qmsDesk.findUnique({ where: { staffId } });
}

export async function setDesk(input: { staffId: string; clinicId: string; servicePointId: string; label: string; status: DeskStatus }) {
  await activePoint(input.clinicId, input.servicePointId);
  const label = input.label.trim();
  if (!label) throw new QmsError('Give your desk or room a name patients will see, e.g. "Room 2".');
  return prisma.qmsDesk.upsert({
    where: { staffId: input.staffId },
    create: { staffId: input.staffId, clinicId: input.clinicId, servicePointId: input.servicePointId, label, status: input.status },
    update: { clinicId: input.clinicId, servicePointId: input.servicePointId, label, status: input.status },
  });
}

/** Staff available at a service point now: desks set today and marked AVAILABLE. */
export async function availableStaffIds(clinicId: string, servicePointId: string): Promise<Set<string>> {
  const desks = await prisma.qmsDesk.findMany({ where: { clinicId, servicePointId, status: 'AVAILABLE', updatedAt: { gte: startOfKenyaDay() } }, select: { staffId: true } });
  return new Set(desks.map((d) => d.staffId));
}

function startOfKenyaDay(): Date {
  const today = kenyaToday();
  return new Date(Date.parse(`${today}T00:00:00Z`) - 3 * 60 * 60 * 1000);
}

/* ---------------------------------------------------------------- calling */

async function loadTicket(clinicId: string, ticketId: string): Promise<QmsTicket> {
  const ticket = await prisma.qmsTicket.findFirst({ where: { id: ticketId, clinicId } });
  if (!ticket) throw new QmsError('Ticket not found.', 404);
  return ticket;
}

async function openStep(ticketId: string) {
  return prisma.qmsTicketStep.findFirst({ where: { ticketId, endedAt: null }, orderBy: { joinedAt: 'desc' } });
}

async function audit(staffId: string, clinicId: string, action: string, ticket: QmsTicket, metadata: Record<string, unknown> = {}) {
  await recordAuditEvent({ actorType: 'STAFF', actorId: staffId, staffId, clinicId, action, entityType: 'QmsTicket', entityId: ticket.id, metadata: { number: ticket.number, ...metadata } });
  // The hospital's own system, when it has a webhook (src/qms/integration/): queued, never waits.
  emitTicketEvent(action, ticket.id, clinicId);
}

/** The ticket this staff member has called and not finished, if any. */
export async function currentTicketFor(staffId: string, clinicId: string) {
  return prisma.qmsTicket.findFirst({ where: { clinicId, status: 'CALLED', calledByStaffId: staffId }, orderBy: { calledAt: 'desc' } });
}

/**
 * Calls the next patient to this staff member's desk: first anyone sent back
 * to them ("come back to me"), then priority tickets, then whoever joined
 * the line first. A ticket kept for another staff member is skipped while
 * that person is available at this service point.
 */
export async function callNext(staffId: string, clinicId: string): Promise<QmsTicket | null> {
  const desk = await getDesk(staffId);
  if (!desk || desk.clinicId !== clinicId) throw new QmsError('Choose your service point and desk first.');
  await activePoint(clinicId, desk.servicePointId);
  const current = await currentTicketFor(staffId, clinicId);
  if (current) throw new QmsError(`Finish ticket ${ticketLabel(current.number)} first (Done, Send to or No-show).`, 409);
  if (desk.status !== 'AVAILABLE') await prisma.qmsDesk.update({ where: { staffId }, data: { status: 'AVAILABLE' } });

  const waiting = await prisma.qmsTicket.findMany({
    where: { clinicId, servicePointId: desk.servicePointId, status: 'WAITING' },
    orderBy: [{ priority: 'desc' }, { joinedLineAt: 'asc' }],
    take: 100,
  });
  const available = await availableStaffIds(clinicId, desk.servicePointId);
  // "Come back to me" holds a patient for that staff member only once they are back in
  // that line (returnServicePointId cleared on arrival); on the way (e.g. at the lab) it doesn't.
  const reservedFor = (t: (typeof waiting)[number]) => (t.returnServicePointId ? null : t.returnToStaffId);
  const mine = waiting.filter((t) => reservedFor(t) === staffId);
  const open = waiting.filter((t) => {
    const r = reservedFor(t);
    return !r || (r !== staffId && !available.has(r));
  });

  // Patients checking in from home keep their place but are called only once they've arrived.
  // Those passed over while their turn has come get one "your turn now" SMS and QMS_REMOTE_GRACE_MINUTES.
  const passed: typeof waiting = [];
  try {
    for (const candidate of [...mine, ...open]) {
      if (isOnTheWay(candidate)) {
        passed.push(candidate);
        continue;
      }
      const called = await claimCall(candidate, staffId, clinicId, desk);
      if (called) return called;
    }
    // Nobody here to call: only the first patient on the way has reached their turn.
    passed.splice(1);
    return null;
  } finally {
    await remoteTurnReached(passed, clinicId);
  }
}

async function remoteTurnReached(tickets: QmsTicket[], clinicId: string): Promise<void> {
  for (const t of tickets) {
    if (t.turnReachedAt) continue;
    const marked = await prisma.qmsTicket.updateMany({ where: { id: t.id, turnReachedAt: null, arrivedAt: null, status: 'WAITING' }, data: { turnReachedAt: new Date() } });
    if (!marked.count) continue;
    await smsTicket(t, remoteTurnSms({ clinicName: await clinicName(clinicId), number: t.number, graceMinutes: QMS_REMOTE_GRACE_MINUTES }), 'QMS_CALL');
    await recordAuditEvent({ actorType: 'SYSTEM', clinicId, action: 'QMS_REMOTE_TURN_REACHED', entityType: 'QmsTicket', entityId: t.id, metadata: { number: t.number } });
  }
}

async function claimCall(candidate: QmsTicket, staffId: string, clinicId: string, desk: { servicePointId: string; label: string }): Promise<QmsTicket | null> {
  const now = new Date();
  const claimed = await prisma.qmsTicket.updateMany({
    where: { id: candidate.id, status: 'WAITING' },
    // The hold is used up when they are called back in that line; kept while elsewhere on the way.
    data: { status: 'CALLED', calledAt: now, calledByStaffId: staffId, calledDeskLabel: desk.label, callSmsCount: 0, ...(candidate.returnServicePointId ? {} : { returnToStaffId: null }) },
  });
  if (claimed.count === 0) return null; // another desk took it a moment ago
  const step = await openStep(candidate.id);
  if (step) await prisma.qmsTicketStep.update({ where: { id: step.id }, data: { calledAt: now, calledByStaffId: staffId, deskLabel: desk.label } });
  let ticket = await loadTicket(clinicId, candidate.id);
  if (await smsTicket(ticket, callSms({ clinicName: await clinicName(clinicId), number: ticket.number, deskLabel: desk.label, reminder: false }), 'QMS_CALL')) {
    ticket = await prisma.qmsTicket.update({ where: { id: ticket.id }, data: { callSmsCount: 1 } });
  }
  await audit(staffId, clinicId, 'QMS_TICKET_CALLED', ticket, { servicePointId: desk.servicePointId });
  return ticket;
}

/**
 * A patient who checked in from home is at the clinic (poster scan, or the
 * front desk with staffId). From now on they are called in their place.
 */
export async function markArrived(clinicId: string, ticketId: string, staffId?: string): Promise<QmsTicket> {
  const ticket = await loadTicket(clinicId, ticketId);
  if (ticket.source !== 'REMOTE') throw new QmsError('Only a ticket taken from home needs checking in.');
  if (ticket.arrivedAt) return ticket;
  if (ticket.status !== 'WAITING') throw new QmsError(ticket.status === 'NO_SHOW' ? 'This ticket ended because the patient did not arrive in time. Give them a new ticket.' : 'This ticket is already closed.');
  const now = new Date();
  const done = await prisma.qmsTicket.updateMany({ where: { id: ticket.id, status: 'WAITING', arrivedAt: null }, data: { arrivedAt: now } });
  if (done.count) {
    // Reports count the wait in the clinic, not the time at home: the step's wait starts now.
    const step = await openStep(ticket.id);
    if (step) await prisma.qmsTicketStep.update({ where: { id: step.id }, data: { joinedAt: now } });
  }
  const updated = await loadTicket(clinicId, ticketId);
  if (done.count) {
    // Close to the front already: no separate "nearly your turn" SMS needed.
    if ((await peopleAhead(updated)) <= QMS_NEARLY_NEXT_AHEAD && !updated.nearlyNextSentAt) await prisma.qmsTicket.update({ where: { id: ticket.id }, data: { nearlyNextSentAt: now } });
    await recordAuditEvent({
      actorType: staffId ? 'STAFF' : 'SYSTEM',
      actorId: staffId,
      staffId,
      clinicId,
      action: 'QMS_REMOTE_ARRIVED',
      entityType: 'QmsTicket',
      entityId: ticket.id,
      metadata: { number: ticket.number, by: staffId ? 'DESK' : 'POSTER', afterTurn: Boolean(ticket.turnReachedAt) },
    });
  }
  return updated;
}

/** Calls the same patient again (another SMS, up to QMS_MAX_CALL_SMS). */
export async function recall(staffId: string, clinicId: string, ticketId: string): Promise<{ smsSent: boolean }> {
  const ticket = await loadTicket(clinicId, ticketId);
  if (ticket.status !== 'CALLED') throw new QmsError('Only a called ticket can be recalled.');
  let smsSent = false;
  if (ticket.callSmsCount < QMS_MAX_CALL_SMS) {
    smsSent = await smsTicket(ticket, callSms({ clinicName: await clinicName(clinicId), number: ticket.number, deskLabel: ticket.calledDeskLabel ?? 'the desk', reminder: true }), 'QMS_CALL');
    if (smsSent) await prisma.qmsTicket.update({ where: { id: ticket.id }, data: { callSmsCount: { increment: 1 } } });
  }
  await audit(staffId, clinicId, 'QMS_TICKET_RECALLED', ticket);
  return { smsSent };
}

/** Puts a called ticket back in its line at its old place (called by mistake, or the patient asked for a moment). */
export async function putBack(staffId: string, clinicId: string, ticketId: string): Promise<void> {
  const ticket = await loadTicket(clinicId, ticketId);
  if (ticket.status !== 'CALLED') throw new QmsError('Only a called ticket can be put back in line.');
  await prisma.qmsTicket.update({ where: { id: ticket.id }, data: { status: 'WAITING', calledAt: null, calledByStaffId: null, calledDeskLabel: null, callSmsCount: 0 } });
  const step = await openStep(ticket.id);
  if (step) await prisma.qmsTicketStep.update({ where: { id: step.id }, data: { calledAt: null, calledByStaffId: null, deskLabel: null } });
  await audit(staffId, clinicId, 'QMS_TICKET_PUT_BACK', ticket);
}

/** The called patient didn't come. Raises an alert if they had waited long (they may have left). */
export async function noShow(staffId: string, clinicId: string, ticketId: string): Promise<void> {
  const ticket = await loadTicket(clinicId, ticketId);
  if (ticket.status !== 'CALLED') throw new QmsError('Only a called ticket can be marked No-show.');
  const now = new Date();
  await prisma.qmsTicket.update({ where: { id: ticket.id }, data: { status: 'NO_SHOW', closedAt: now } });
  const step = await openStep(ticket.id);
  if (step) await prisma.qmsTicketStep.update({ where: { id: step.id }, data: { endedAt: now, outcome: 'NO_SHOW' } });
  await audit(staffId, clinicId, 'QMS_TICKET_NO_SHOW', ticket);
  const waited = step ? minutesBetween(step.joinedAt, ticket.calledAt ?? now) : 0;
  if (waited >= QMS_NO_SHOW_LONG_WAIT_MINUTES) {
    const point = await prisma.qmsServicePoint.findUnique({ where: { id: ticket.servicePointId }, select: { name: true } });
    await createAlert({
      clinicId,
      kind: 'NO_SHOW_AFTER_LONG_WAIT',
      servicePointId: ticket.servicePointId,
      ticketId: ticket.id,
      message: `Ticket ${ticketLabel(ticket.number)} did not come when called at ${point?.name ?? 'a service point'} after waiting ${waited} minutes. They may have given up and left.`,
    });
  }
}

type LinePlace = Pick<QmsTicket, 'priority' | 'joinedLineAt' | 'source' | 'arrivedAt'>;

/**
 * Where "Bring back" puts a returning no-show in its line: after the next
 * `after` patients who can be called (patients still on their way from home
 * don't count), never ahead of their own priority group's rules. With fewer
 * waiting, at the end of the line. The line is ordered by priority, then
 * joinedLineAt (as callNext), so the place is expressed as those two values.
 */
export function bringBackPlace(waiting: LinePlace[], priority: boolean, now: Date, after: number = QMS_BRING_BACK_AFTER): { priority: boolean; joinedLineAt: Date } {
  const line = [...waiting].sort((a, b) => Number(b.priority) - Number(a.priority) || a.joinedLineAt.getTime() - b.joinedLineAt.getTime());
  // Index just after the `after`-th patient who can be called (the end if there are fewer).
  let target = line.length;
  let counted = 0;
  for (let i = 0; i < line.length && after > 0; i++) {
    if (isOnTheWay(line[i]!)) continue;
    if (++counted === after) {
      target = i + 1;
      break;
    }
  }
  if (after <= 0) target = 0;
  // The ticket keeps its own priority, so it can only sit within its group.
  const groupStart = priority ? 0 : line.filter((t) => t.priority).length;
  const groupEnd = priority ? line.filter((t) => t.priority).length : line.length;
  const k = Math.min(Math.max(target, groupStart), groupEnd);
  const prev = k > groupStart ? line[k - 1]! : null;
  const next = k < groupEnd ? line[k]! : null;
  if (!next) return { priority, joinedLineAt: now }; // end of its group
  if (!prev) return { priority, joinedLineAt: new Date(next.joinedLineAt.getTime() - 1) };
  const gap = next.joinedLineAt.getTime() - prev.joinedLineAt.getTime();
  return { priority, joinedLineAt: new Date(prev.joinedLineAt.getTime() + Math.max(1, Math.floor(gap / 2))) };
}

/** A no-show patient turned up after all: back in the same line, after the next QMS_BRING_BACK_AFTER patients. */
export async function bringBack(staffId: string, clinicId: string, ticketId: string): Promise<void> {
  const ticket = await loadTicket(clinicId, ticketId);
  if (ticket.status !== 'NO_SHOW' || ticket.day !== kenyaToday()) throw new QmsError('Only a no-show from today can be brought back.');
  const now = new Date();
  const waiting = await prisma.qmsTicket.findMany({
    where: { clinicId, servicePointId: ticket.servicePointId, status: 'WAITING' },
    orderBy: [{ priority: 'desc' }, { joinedLineAt: 'asc' }],
    select: { priority: true, joinedLineAt: true, source: true, arrivedAt: true },
    take: 100,
  });
  const place = bringBackPlace(waiting, ticket.priority, now);
  await prisma.qmsTicket.update({
    where: { id: ticket.id },
    // They are standing at the desk: arrivedAt = now, so boards and the long-wait alert count
    // their wait from now, not from the earlier joinedLineAt that holds their place in line.
    data: { status: 'WAITING', priority: place.priority, closedAt: null, joinedLineAt: place.joinedLineAt, arrivedAt: now, calledAt: null, calledByStaffId: null, calledDeskLabel: null, callSmsCount: 0, nearlyNextSentAt: now, ...(ticket.source === 'REMOTE' ? { turnReachedAt: null } : {}) },
  });
  await prisma.qmsTicketStep.create({ data: { ticketId: ticket.id, clinicId, servicePointId: ticket.servicePointId, joinedAt: now } });
  await audit(staffId, clinicId, 'QMS_TICKET_BROUGHT_BACK', ticket);
}

export async function cancelTicket(staffId: string, clinicId: string, ticketId: string): Promise<void> {
  const ticket = await loadTicket(clinicId, ticketId);
  if (ticket.status !== 'WAITING' && ticket.status !== 'CALLED')
    throw new QmsError('This ticket is already closed.');
  await closeCancelled(ticket, staffId);
}

/** Ends a ticket without a visit (cancelled by staff, or its ACISI visit is gone). No feedback SMS. */
export async function closeCancelled(ticket: QmsTicket, staffId?: string): Promise<void> {
  const now = new Date();
  await prisma.qmsTicket.update({
    where: { id: ticket.id },
    data: { status: 'CANCELLED', closedAt: now, encounterId: null },
  });
  const step = await openStep(ticket.id);
  if (step)
    await prisma.qmsTicketStep.update({
      where: { id: step.id },
      data: { endedAt: now, outcome: 'CANCELLED' },
    });
  await auditAs(staffId, ticket, 'QMS_TICKET_CANCELLED');
}

export interface FinishInput {
  /** NEXT: the usual route (or back to whoever asked for the patient back). SEND: to sendToServicePointId. END: the visit is over. */
  action: 'NEXT' | 'SEND' | 'END';
  sendToServicePointId?: string;
  /** With SEND: bring the patient back to me afterwards. */
  returnToMe?: boolean;
}

export interface FinishResult {
  status: 'MOVED' | 'DONE';
  servicePointName?: string;
  peopleAhead?: number;
}

/**
 * Staff finished with a patient (called, or still waiting when the front
 * desk moves them). The patient joins the next line and stays seated; they
 * walk in only when someone there presses Call next. At the end of the
 * visit the feedback SMS goes out.
 */
export async function finishTicket(staffId: string, clinicId: string, ticketId: string, input: FinishInput): Promise<FinishResult> {
  const ticket = await loadTicket(clinicId, ticketId);
  if (ticket.status !== 'CALLED' && ticket.status !== 'WAITING') throw new QmsError('This ticket is already closed.');
  const current = await prisma.qmsServicePoint.findFirst({ where: { id: ticket.servicePointId, clinicId } });

  let targetId: string | null = null;
  let returnToStaffId = ticket.returnToStaffId;
  let returnServicePointId = ticket.returnServicePointId;
  if (input.action === 'SEND') {
    if (!input.sendToServicePointId) throw new QmsError('Choose where to send the patient.');
    targetId = (await activePoint(clinicId, input.sendToServicePointId)).id;
    if (targetId === ticket.servicePointId) throw new QmsError('The patient is already in that line.');
    if (input.returnToMe) {
      returnToStaffId = staffId;
      returnServicePointId = ticket.servicePointId;
    }
  } else if (input.action === 'NEXT') {
    if (returnServicePointId && returnServicePointId !== ticket.servicePointId) {
      targetId = returnServicePointId;
    } else if (current?.nextServicePointId) {
      const next = await prisma.qmsServicePoint.findFirst({ where: { id: current.nextServicePointId, clinicId, isActive: true } });
      targetId = next?.id ?? null;
    }
  }
  // Arriving back where they were asked for: the "come back" is used up once they get there.
  if (targetId && targetId === returnServicePointId) returnServicePointId = null;
  if (!targetId) {
    returnToStaffId = null;
    returnServicePointId = null;
  }

  if (!targetId) {
    await endVisit(ticket, staffId);
    return { status: 'DONE' };
  }
  const moved = await sendOn(ticket, targetId, { returnToStaffId, returnServicePointId }, staffId, {
    returnToMe: Boolean(input.returnToMe),
  });
  return { status: 'MOVED', servicePointName: moved.servicePointName, peopleAhead: moved.peopleAhead };
}

async function auditAs(
  staffId: string | undefined,
  ticket: QmsTicket,
  action: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  if (staffId) return audit(staffId, ticket.clinicId, action, ticket, metadata);
  await recordAuditEvent({
    actorType: 'SYSTEM',
    clinicId: ticket.clinicId,
    action,
    entityType: 'QmsTicket',
    entityId: ticket.id,
    metadata: { number: ticket.number, ...metadata },
  });
  emitTicketEvent(action, ticket.id, ticket.clinicId);
}

/**
 * The visit is over: the ticket is DONE and the patient gets the feedback
 * link. A ticket that followed an ACISI visit lets go of it here, so the
 * feedback that comes afterwards can't be traced back to the patient.
 * staffId absent: the system closed it (the ACISI visit finished).
 */
export async function endVisit(ticket: QmsTicket, staffId?: string): Promise<void> {
  const now = new Date();
  const step = await openStep(ticket.id);
  if (step)
    await prisma.qmsTicketStep.update({ where: { id: step.id }, data: { endedAt: now, outcome: 'DONE' } });
  const done = await prisma.qmsTicket.update({
    where: { id: ticket.id },
    data: {
      status: 'DONE',
      closedAt: now,
      returnToStaffId: null,
      returnServicePointId: null,
      encounterId: null,
    },
  });
  await auditAs(staffId, done, 'QMS_TICKET_DONE');
  if (
    await smsTicket(
      done,
      feedbackSms({ clinicName: await clinicName(done.clinicId), publicCode: done.publicCode }),
      'QMS_FEEDBACK',
    )
  ) {
    await prisma.qmsTicket.update({ where: { id: done.id }, data: { feedbackSmsSentAt: new Date() } });
  }
}

/**
 * The patient joins another line (and stays seated until someone there
 * calls them); SMS "next is <room>". Works from any open status: a no-show
 * whose ACISI visit carried on anyway is clearly here, so it is back in
 * line. A patient from home who is being sent on was served, so has arrived.
 */
export async function sendOn(
  ticket: QmsTicket,
  targetId: string,
  hold: { returnToStaffId: string | null; returnServicePointId: string | null } = {
    returnToStaffId: null,
    returnServicePointId: null,
  },
  staffId?: string,
  metadata: Record<string, unknown> = {},
): Promise<{ servicePointName?: string; peopleAhead: number }> {
  const now = new Date();
  const step = await openStep(ticket.id);
  if (step)
    await prisma.qmsTicketStep.update({ where: { id: step.id }, data: { endedAt: now, outcome: 'SENT_ON' } });
  const moved = await prisma.qmsTicket.update({
    where: { id: ticket.id },
    data: {
      status: 'WAITING',
      closedAt: null,
      servicePointId: targetId,
      joinedLineAt: now,
      calledAt: null,
      calledByStaffId: null,
      calledDeskLabel: null,
      callSmsCount: 0,
      nearlyNextSentAt: null,
      ...hold,
      ...(isOnTheWay(ticket) && step?.calledAt ? { arrivedAt: now } : {}),
    },
  });
  await prisma.qmsTicketStep.create({
    data: { ticketId: moved.id, clinicId: moved.clinicId, servicePointId: targetId, joinedAt: now },
  });
  const target = await prisma.qmsServicePoint.findUnique({ where: { id: targetId }, select: { name: true } });
  const ahead = await peopleAhead(moved);
  // A patient still at home hears from "leave now" instead.
  if (moved.qmsPhone && !isOnTheWay(moved)) {
    await smsTicket(
      moved,
      movedSms({
        clinicName: await clinicName(moved.clinicId),
        number: moved.number,
        pointName: target?.name ?? 'the next step',
        peopleAhead: ahead,
      }),
      'QMS_TICKET',
    );
    if (ahead <= QMS_NEARLY_NEXT_AHEAD)
      await prisma.qmsTicket.update({ where: { id: moved.id }, data: { nearlyNextSentAt: new Date() } });
  }
  await auditAs(staffId, moved, 'QMS_TICKET_SENT_ON', {
    fromServicePointId: ticket.servicePointId,
    toServicePointId: targetId,
    ...metadata,
  });
  return { servicePointName: target?.name, peopleAhead: ahead };
}

/**
 * Calls one particular patient to this staff member's room (ACISI: the
 * doctor opening a patient or pressing Call next, the lab or pharmacy
 * opening their order). Screen, chime and SMS as for Call next. The desk
 * moves to the ticket's line if the staff member was set up elsewhere;
 * without a desk, `fallbackLabel` names the room ("Dr Achieng", "Lab").
 * A patient from home who is being called in is treated as arrived.
 * Returns null when the ticket can't be called (closed, or with someone else).
 */
export async function callTicket(
  staffId: string,
  clinicId: string,
  ticketId: string,
  fallbackLabel: string,
): Promise<QmsTicket | null> {
  const ticket = await loadTicket(clinicId, ticketId);
  if (ticket.status === 'CALLED' && ticket.calledByStaffId === staffId) return ticket;
  if (ticket.status !== 'WAITING' && ticket.status !== 'NO_SHOW') return null;
  let desk = await getDesk(staffId);
  if (
    !desk ||
    desk.clinicId !== clinicId ||
    desk.servicePointId !== ticket.servicePointId ||
    desk.status !== 'AVAILABLE'
  ) {
    const label =
      desk && desk.clinicId === clinicId ? desk.label : fallbackLabel.trim().slice(0, 30) || 'the desk';
    desk = await setDesk({
      staffId,
      clinicId,
      servicePointId: ticket.servicePointId,
      label,
      status: 'AVAILABLE',
    });
  }
  if (ticket.status === 'NO_SHOW') {
    // Opened again after "Not here": they've turned up.
    const now = new Date();
    await prisma.qmsTicket.update({ where: { id: ticket.id }, data: { status: 'WAITING', closedAt: null } });
    if (!(await openStep(ticket.id)))
      await prisma.qmsTicketStep.create({
        data: { ticketId: ticket.id, clinicId, servicePointId: ticket.servicePointId, joinedAt: now },
      });
  }
  if (isOnTheWay(ticket)) await markArrived(clinicId, ticket.id);
  return claimCall(await loadTicket(clinicId, ticket.id), staffId, clinicId, desk);
}

/** Moves every waiting ticket from one service point to another (e.g. a room closed for the day). */
export async function moveLine(staffId: string, clinicId: string, fromId: string, toId: string): Promise<number> {
  await activePoint(clinicId, toId);
  if (fromId === toId) throw new QmsError('Choose a different service point.');
  const tickets = await prisma.qmsTicket.findMany({ where: { clinicId, servicePointId: fromId, status: 'WAITING' }, orderBy: { joinedLineAt: 'asc' } });
  for (const t of tickets) {
    const now = new Date();
    const step = await openStep(t.id);
    if (step) await prisma.qmsTicketStep.update({ where: { id: step.id }, data: { endedAt: now, outcome: 'SENT_ON' } });
    // Keep their place: the old join time carries over into the new line.
    await prisma.qmsTicket.update({ where: { id: t.id }, data: { servicePointId: toId, returnToStaffId: null, returnServicePointId: null } });
    await prisma.qmsTicketStep.create({ data: { ticketId: t.id, clinicId, servicePointId: toId, joinedAt: now } });
  }
  await recordAuditEvent({ actorType: 'STAFF', actorId: staffId, staffId, clinicId, action: 'QMS_LINE_MOVED', entityType: 'QmsServicePoint', entityId: fromId, metadata: { toServicePointId: toId, tickets: tickets.length } });
  logger.info({ clinicId, fromId, toId, count: tickets.length }, 'QMS line moved');
  return tickets.length;
}
