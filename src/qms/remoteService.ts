import crypto from 'node:crypto';
import { prisma } from '../db/prisma';
import { recordAuditEvent } from '../services/auditService';
import { sendSms, smsCanReach } from '../services/smsService';
import { kenyaToday } from '../utils/kenyaTime';
import { logger } from '../utils/logger';
import { toE164 } from '../utils/phone';
import { QMS_REMOTE_GRACE_MINUTES, QMS_REMOTE_TRAVEL_CHOICES } from './constants';
import { leaveNowSms, remoteExpiredSms, ticketLabel } from './smsText';
import { createTicket, estimateWaitMinutes, markArrived, peopleAhead, QmsError } from './ticketService';

/**
 * ACISI QMS: check in from home. The patient opens the clinic's "check in
 * from home" link (acisi.co.ke/r/<code>), gives a phone number and their
 * travel time, and gets their ticket link by SMS only (a made-up number
 * gets nothing). Their place in line is held from then, but staff call them
 * only once they have arrived: they scan the QR poster at the entrance (or
 * the front desk marks them arrived). "Leave now" goes by SMS when the
 * estimated wait reaches their travel time. If their turn comes while they
 * are not there, they get QMS_REMOTE_GRACE_MINUTES, then the ticket ends.
 * No location is ever asked: only a travel time.
 */

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** A new, unused code for a clinic's "check in from home" link (8 characters). */
export async function newRemoteCode(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    let code = '';
    for (const b of crypto.randomBytes(8)) code += ALPHABET[b % ALPHABET.length];
    const taken = await prisma.clinic.findFirst({ where: { OR: [{ qmsRemoteCode: code }, { qmsJoinCode: code }] }, select: { id: true } });
    if (!taken) return code;
  }
  throw new Error('Could not make a unique QMS remote code');
}

export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** "HH:MM" in Kenya time now. */
export function kenyaClock(now: Date = new Date()): string {
  return new Date(now.getTime() + 3 * 3600000).toISOString().slice(11, 16);
}

export interface RemoteClinic {
  id: string;
  name: string;
  qmsRemoteOpens: string;
  qmsRemoteCloses: string;
  qmsRemoteDailyLimit: number;
}

/** The clinic behind a "check in from home" code, if the queue and remote check-in are on. */
export async function clinicForRemoteCode(code: string): Promise<RemoteClinic | null> {
  if (!/^[A-Za-z0-9]{6,16}$/.test(code)) return null;
  const clinic = await prisma.clinic.findUnique({
    where: { qmsRemoteCode: code },
    select: { id: true, name: true, qmsEnabled: true, qmsRemoteEnabled: true, isActive: true, qmsRemoteOpens: true, qmsRemoteCloses: true, qmsRemoteDailyLimit: true },
  });
  if (!clinic || !clinic.qmsEnabled || !clinic.qmsRemoteEnabled || !clinic.isActive) return null;
  const hasPoint = await prisma.qmsServicePoint.count({ where: { clinicId: clinic.id, isActive: true } });
  return hasPoint ? clinic : null;
}

export interface RemoteStatus {
  clinicName: string;
  open: boolean;
  opens: string;
  closes: string;
  /** Today's remote tickets reached the clinic's daily limit. */
  full: boolean;
  travelChoices: readonly number[];
}

export async function remoteStatus(clinic: RemoteClinic, now: Date = new Date()): Promise<RemoteStatus> {
  const clock = kenyaClock(now);
  const open = clock >= clinic.qmsRemoteOpens && clock < clinic.qmsRemoteCloses;
  const today = await prisma.qmsTicket.count({ where: { clinicId: clinic.id, day: kenyaToday(now), source: 'REMOTE' } });
  return { clinicName: clinic.name, open, opens: clinic.qmsRemoteOpens, closes: clinic.qmsRemoteCloses, full: today >= clinic.qmsRemoteDailyLimit, travelChoices: QMS_REMOTE_TRAVEL_CHOICES };
}

/** "0712 345 678" -> "07XX XXX 678": shown back so the patient knows where the SMS went. */
export function maskPhone(e164: string): string {
  const local = e164.startsWith('+254') ? `0${e164.slice(4)}` : e164;
  return `${local.slice(0, 2)}XX XXX ${local.slice(-3)}`;
}

/** Today's open remote tickets of this clinic with this phone number (numbers are encrypted, so compared after reading). */
async function openRemoteTicketsFor(clinicId: string, phone: string) {
  const tickets = await prisma.qmsTicket.findMany({
    where: { clinicId, day: kenyaToday(), source: 'REMOTE', status: { in: ['WAITING', 'CALLED'] }, qmsPhone: { not: null } },
    orderBy: { joinedLineAt: 'asc' },
  });
  return tickets.filter((t) => t.qmsPhone === phone);
}

/** Checks in from home. The ticket link goes only by SMS; the answer never contains it. */
export async function remoteJoin(clinic: RemoteClinic, input: { phone: string; travelMinutes: number }): Promise<{ ticket: string; phone: string }> {
  let phone: string;
  try {
    phone = toE164(input.phone);
  } catch {
    throw new QmsError('That phone number is not valid. Use a Kenyan number like 0712 345 678.');
  }
  if (!smsCanReach(phone)) throw new QmsError('Checking in from home works with Safaricom numbers for now. Please take a ticket when you get to the clinic.');
  if (!QMS_REMOTE_TRAVEL_CHOICES.includes(input.travelMinutes)) throw new QmsError('Choose how long it takes you to get to the clinic.');
  const status = await remoteStatus(clinic);
  if (!status.open) throw new QmsError(`Checking in from home is open from ${status.opens} to ${status.closes}.`);
  if (status.full) throw new QmsError('Checking in from home is full for today. Please take a ticket when you get to the clinic.');
  if ((await openRemoteTicketsFor(clinic.id, phone)).length) throw new QmsError('This phone number already has a ticket today. Open the link in the SMS we sent you.', 409);

  const created = await createTicket({ clinicId: clinic.id, source: 'REMOTE', phone, travelMinutes: input.travelMinutes });
  if (!created.smsSent) {
    // Without the SMS the patient has no link: don't hold a place nobody can use.
    const now = new Date();
    await prisma.qmsTicket.update({ where: { id: created.id }, data: { status: 'CANCELLED', closedAt: now } });
    await prisma.qmsTicketStep.updateMany({ where: { ticketId: created.id, endedAt: null }, data: { endedAt: now, outcome: 'CANCELLED' } });
    logger.warn({ clinicId: clinic.id }, 'QMS remote check-in: SMS not sent, ticket cancelled');
    throw new QmsError('We could not send the SMS to that number. Check the number and try again, or take a ticket at the clinic.', 502);
  }
  return { ticket: created.label, phone: maskPhone(phone) };
}

export type ArriveResult = { status: 'ARRIVED'; code: string } | { status: 'ENDED' } | { status: 'NONE' };

/**
 * The patient scanned the clinic's QR poster holding a ticket taken from
 * home (the code remembered on their phone, or found by phone number).
 * Only the poster's own clinic counts, so scanning proves they are there.
 */
export async function arriveAtClinic(clinicId: string, input: { code?: string | null; phone?: string | null }): Promise<ArriveResult> {
  let ticket = null;
  if (input.code && /^[a-z0-9]{8}$/.test(input.code)) {
    ticket = await prisma.qmsTicket.findFirst({ where: { publicCode: input.code, clinicId, source: 'REMOTE', day: kenyaToday() } });
  } else if (input.phone) {
    let phone: string;
    try {
      phone = toE164(input.phone);
    } catch {
      throw new QmsError('That phone number is not valid. Use the number you checked in with.');
    }
    ticket = (await openRemoteTicketsFor(clinicId, phone))[0] ?? null;
    if (!ticket) {
      const ended = await prisma.qmsTicket.findMany({ where: { clinicId, day: kenyaToday(), source: 'REMOTE', status: 'NO_SHOW', arrivedAt: null, qmsPhone: { not: null } } });
      if (ended.some((t) => t.qmsPhone === phone)) return { status: 'ENDED' };
    }
  }
  if (!ticket) return { status: 'NONE' };
  if (ticket.status === 'NO_SHOW' && !ticket.arrivedAt) return { status: 'ENDED' };
  if (ticket.status !== 'WAITING' && ticket.status !== 'CALLED') return { status: 'NONE' };
  await markArrived(clinicId, ticket.id);
  return { status: 'ARRIVED', code: ticket.publicCode };
}

/**
 * Every minute: "leave now" SMS when the estimated wait reaches the
 * patient's travel time, and the end of tickets whose turn came more than
 * QMS_REMOTE_GRACE_MINUTES ago without the patient arriving.
 */
export async function sweepRemote(now: Date = new Date()): Promise<{ leaveNow: number; ended: number }> {
  const today = kenyaToday(now);
  let leaveNow = 0;
  let ended = 0;

  const onTheWay = await prisma.qmsTicket.findMany({
    where: { day: today, source: 'REMOTE', status: 'WAITING', arrivedAt: null, leaveNowSentAt: null, turnReachedAt: null, clinic: { qmsEnabled: true } },
    include: { clinic: { select: { name: true } } },
    take: 500,
  });
  for (const t of onTheWay) {
    if ((await estimateWaitMinutes(t)) > (t.travelMinutes ?? 0)) continue;
    const claimed = await prisma.qmsTicket.updateMany({ where: { id: t.id, leaveNowSentAt: null }, data: { leaveNowSentAt: now } });
    if (!claimed.count) continue;
    if (t.qmsPhone) await sendSms(t.qmsPhone, leaveNowSms({ clinicName: t.clinic.name, number: t.number, peopleAhead: await peopleAhead(t) }), 'QMS_NEARLY_NEXT', t.clinicId);
    leaveNow++;
  }

  const graceOver = new Date(now.getTime() - QMS_REMOTE_GRACE_MINUTES * 60000);
  const late = await prisma.qmsTicket.findMany({
    where: { day: today, source: 'REMOTE', status: 'WAITING', arrivedAt: null, turnReachedAt: { lte: graceOver } },
    include: { clinic: { select: { name: true } } },
    take: 200,
  });
  for (const t of late) {
    const closed = await prisma.qmsTicket.updateMany({ where: { id: t.id, status: 'WAITING', arrivedAt: null }, data: { status: 'NO_SHOW', closedAt: now } });
    if (!closed.count) continue;
    await prisma.qmsTicketStep.updateMany({ where: { ticketId: t.id, endedAt: null }, data: { endedAt: now, outcome: 'NO_SHOW' } });
    if (t.qmsPhone) await sendSms(t.qmsPhone, remoteExpiredSms({ clinicName: t.clinic.name, number: t.number }), 'QMS_CALL', t.clinicId);
    await recordAuditEvent({ actorType: 'SYSTEM', clinicId: t.clinicId, action: 'QMS_REMOTE_NOT_ARRIVED', entityType: 'QmsTicket', entityId: t.id, metadata: { number: t.number } });
    logger.info({ clinicId: t.clinicId, ticket: ticketLabel(t.number) }, 'QMS remote ticket ended: did not arrive');
    ended++;
  }
  return { leaveNow, ended };
}
