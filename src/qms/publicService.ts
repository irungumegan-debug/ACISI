import { prisma } from '../db/prisma';
import { recordAuditEvent } from '../services/auditService';
import { QMS_REMOTE_GRACE_MINUTES, QMS_ASPECTS, QMS_FEEDBACK_DAYS, QMS_FEEDBACK_MAX_ROOMS, QMS_GOT_HELP, QMS_MORE_FEEDBACK_MAX, QMS_ROOM_TYPES, QmsAspect, QmsGotHelp, roomType } from './constants';
import { ticketLabel } from './smsText';
import { availableStaffIds, estimateWaitMinutes, isOnTheWay, peopleAhead, QmsError } from './ticketService';
import { alertsForAddedFeedback, alertsForFeedback } from './alertService';

/**
 * What the patient's own phone sees (acisi.co.ke/q/<code>, no login): their
 * ticket number, where they are, how many are ahead, where to go when
 * called, then the feedback form. Nothing else about the visit and never
 * the phone number.
 */

export interface PublicTicketView {
  clinicName: string;
  ticket: string;
  status: 'WAITING' | 'CALLED' | 'DONE' | 'NO_SHOW' | 'CANCELLED';
  servicePoint: string;
  peopleAhead: number | null;
  /** Nobody is serving this line right now (break, away or not started). */
  staffAway: boolean;
  calledTo: string | null;
  /** canAddMore: feedback was sent and the patient can still add to it (once, within the feedback days). */
  feedback: { canGive: boolean; given: boolean; canAddMore: boolean; moreAdded: boolean; rooms: FeedbackRoomQuestion[] };
  /** Checked in from home: null for tickets taken at the clinic. */
  remote: RemoteTicketView | null;
}

export interface RemoteTicketView {
  /** Scanned the poster at the entrance (or the front desk checked them in). */
  arrived: boolean;
  travelMinutes: number | null;
  /** Rough minutes until their turn, while on the way. */
  estimateMinutes: number | null;
  /** The "leave now" SMS went (or should have). */
  leaveNow: boolean;
  /** Their turn came while not there: arrive by graceEndsAt. */
  graceEndsAt: string | null;
  /** Ended because they did not arrive in time. */
  ended: boolean;
}

/** One room of the visit the patient is asked about, with that room type's aspects. */
export interface FeedbackRoomQuestion {
  servicePointId: string;
  name: string;
  kind: string;
  aspects: { key: string; label: string }[];
}

/** The rooms where the patient was actually seen, in the order of the visit. */
async function roomsVisited(ticketId: string): Promise<FeedbackRoomQuestion[]> {
  const steps = await prisma.qmsTicketStep.findMany({
    where: { ticketId, calledAt: { not: null }, NOT: { outcome: { in: ['NO_SHOW', 'CANCELLED'] } } },
    orderBy: { calledAt: 'asc' },
    include: { servicePoint: { select: { id: true, name: true, kind: true } } },
  });
  const seen = new Map<string, FeedbackRoomQuestion>();
  for (const s of steps) {
    if (seen.has(s.servicePointId)) continue;
    const kind = roomType(s.servicePoint.kind);
    seen.set(s.servicePointId, {
      servicePointId: s.servicePointId,
      name: s.servicePoint.name,
      kind,
      aspects: QMS_ROOM_TYPES[kind].aspects.map((key) => ({ key, label: QMS_ASPECTS[key].label })),
    });
  }
  return [...seen.values()].slice(0, QMS_FEEDBACK_MAX_ROOMS);
}

async function findByCode(code: string) {
  if (!/^[a-z0-9]{8}$/.test(code)) return null;
  return prisma.qmsTicket.findUnique({
    where: { publicCode: code },
    include: { clinic: { select: { name: true, qmsEnabled: true } }, servicePoint: { select: { name: true } }, feedback: { select: { id: true, moreAddedAt: true } } },
  });
}

export async function publicTicketView(code: string): Promise<PublicTicketView | null> {
  const t = await findByCode(code);
  if (!t || !t.clinic.qmsEnabled) return null;
  const waiting = t.status === 'WAITING';
  const staffAway = waiting ? (await availableStaffIds(t.clinicId, t.servicePointId)).size === 0 : false;
  const canGive = t.status === 'DONE' && !t.feedback && feedbackOpen(t.closedAt);
  return {
    clinicName: t.clinic.name,
    ticket: ticketLabel(t.number),
    status: t.status,
    servicePoint: t.servicePoint.name,
    peopleAhead: waiting ? await peopleAhead(t) : null,
    staffAway,
    calledTo: t.status === 'CALLED' ? t.calledDeskLabel : null,
    feedback: {
      canGive,
      given: Boolean(t.feedback),
      canAddMore: Boolean(t.feedback && !t.feedback.moreAddedAt && feedbackOpen(t.closedAt)),
      moreAdded: Boolean(t.feedback?.moreAddedAt),
      rooms: canGive ? await roomsVisited(t.id) : [],
    },
    remote:
      t.source === 'REMOTE'
        ? {
            arrived: Boolean(t.arrivedAt),
            travelMinutes: t.travelMinutes,
            estimateMinutes: waiting && isOnTheWay(t) ? await estimateWaitMinutes(t) : null,
            leaveNow: Boolean(t.leaveNowSentAt),
            graceEndsAt: waiting && isOnTheWay(t) && t.turnReachedAt ? new Date(t.turnReachedAt.getTime() + QMS_REMOTE_GRACE_MINUTES * 60000).toISOString() : null,
            ended: t.status === 'NO_SHOW' && !t.arrivedAt,
          }
        : null,
  };
}

function feedbackOpen(closedAt: Date | null): boolean {
  return Boolean(closedAt && Date.now() - closedAt.getTime() < QMS_FEEDBACK_DAYS * 86400000);
}

export interface FeedbackInput {
  rating: number;
  comment?: string | null;
  gotHelp?: string | null;
  recommend?: number | null;
  rooms?: { servicePointId: string; rating: number; praise?: string[]; issues?: string[] }[];
}

export async function submitFeedback(code: string, input: FeedbackInput): Promise<void> {
  const t = await findByCode(code);
  if (!t || !t.clinic.qmsEnabled) throw new QmsError('This link is not valid.', 404);
  if (t.status !== 'DONE') throw new QmsError('Feedback opens once your visit is finished.');
  if (t.feedback) throw new QmsError('Thank you, your feedback was already received.', 409);
  if (!feedbackOpen(t.closedAt)) throw new QmsError(`Feedback closes ${QMS_FEEDBACK_DAYS} days after the visit.`);
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) throw new QmsError('Choose a rating from 1 to 5.');
  const gotHelp = input.gotHelp && (QMS_GOT_HELP as readonly string[]).includes(input.gotHelp) ? (input.gotHelp as QmsGotHelp) : null;
  const recommend = Number.isInteger(input.recommend) && input.recommend! >= 0 && input.recommend! <= 10 ? input.recommend! : null;
  const comment = input.comment?.trim().slice(0, 1000) || null;

  // Only rooms of this visit, only that room type's aspects, and an aspect
  // can't be both praise and a complaint (a complaint wins).
  const visited = new Map((await roomsVisited(t.id)).map((r) => [r.servicePointId, r]));
  const rooms: { servicePointId: string; rating: number; praise: QmsAspect[]; issues: QmsAspect[] }[] = [];
  for (const r of input.rooms ?? []) {
    const room = visited.get(r.servicePointId);
    if (!room || rooms.some((x) => x.servicePointId === r.servicePointId)) continue;
    if (!Number.isInteger(r.rating) || r.rating < 1 || r.rating > 5) continue;
    const allowed = new Set(room.aspects.map((a) => a.key));
    const issues = [...new Set(r.issues ?? [])].filter((k) => allowed.has(k)) as QmsAspect[];
    const praise = [...new Set(r.praise ?? [])].filter((k) => allowed.has(k) && !issues.includes(k as QmsAspect)) as QmsAspect[];
    rooms.push({ servicePointId: r.servicePointId, rating: r.rating, praise, issues });
  }

  let created;
  try {
    created = await prisma.qmsFeedback.create({
      data: {
        clinicId: t.clinicId,
        ticketId: t.id,
        rating: input.rating,
        tags: [],
        gotHelp,
        recommend,
        qmsComment: comment,
        rooms: { create: rooms.map((r) => ({ clinicId: t.clinicId, ...r })) },
      },
    });
  } catch {
    throw new QmsError('Thank you, your feedback was already received.', 409);
  }
  await recordAuditEvent({
    actorType: 'SYSTEM',
    clinicId: t.clinicId,
    action: 'QMS_FEEDBACK_RECEIVED',
    entityType: 'QmsTicket',
    entityId: t.id,
    metadata: { rating: input.rating, roomsRated: rooms.length, gotHelp, recommend, withComment: Boolean(comment) },
  });
  await alertsForFeedback({
    clinicId: t.clinicId,
    ticketId: t.id,
    rating: created.rating,
    qmsComment: comment,
    gotHelp,
    rooms: rooms.map((r) => ({ servicePointId: r.servicePointId, name: visited.get(r.servicePointId)!.name, rating: r.rating, issues: r.issues })),
  });
}

/**
 * "Add more": after sending feedback, the patient can add to it once, on
 * the same link, while feedback is open. Kept with the first answer (the
 * admin sees both under Feedback); warning words raise the same alert.
 */
export async function addMoreFeedback(code: string, text: string): Promise<void> {
  const t = await findByCode(code);
  if (!t || !t.clinic.qmsEnabled) throw new QmsError('This link is not valid.', 404);
  if (!t.feedback) throw new QmsError('Please send your feedback first.');
  if (t.feedback.moreAddedAt) throw new QmsError('Thank you, what you added was already received.', 409);
  if (!feedbackOpen(t.closedAt)) throw new QmsError(`Feedback closes ${QMS_FEEDBACK_DAYS} days after the visit.`);
  const more = text.trim().slice(0, QMS_MORE_FEEDBACK_MAX);
  if (!more) throw new QmsError('Write what you would like to add.');
  const saved = await prisma.qmsFeedback.updateMany({ where: { id: t.feedback.id, moreAddedAt: null }, data: { qmsMoreComment: more, moreAddedAt: new Date() } });
  if (!saved.count) throw new QmsError('Thank you, what you added was already received.', 409);
  await recordAuditEvent({ actorType: 'SYSTEM', clinicId: t.clinicId, action: 'QMS_FEEDBACK_ADDED_TO', entityType: 'QmsTicket', entityId: t.id, metadata: { length: more.length } });
  await alertsForAddedFeedback({ clinicId: t.clinicId, ticketId: t.id, text: more });
}

/** The clinic behind a QR poster code, if its queue is on. */
export async function clinicForJoinCode(joinCode: string) {
  if (!/^[A-Za-z0-9]{6,16}$/.test(joinCode)) return null;
  const clinic = await prisma.clinic.findUnique({ where: { qmsJoinCode: joinCode }, select: { id: true, name: true, qmsEnabled: true, isActive: true } });
  if (!clinic || !clinic.qmsEnabled || !clinic.isActive) return null;
  const hasPoint = await prisma.qmsServicePoint.count({ where: { clinicId: clinic.id, isActive: true } });
  return hasPoint ? clinic : null;
}
