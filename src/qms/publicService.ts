import { prisma } from '../db/prisma';
import { recordAuditEvent } from '../services/auditService';
import { QMS_FEEDBACK_DAYS, QMS_FEEDBACK_TAG_KEYS, QMS_FEEDBACK_TAGS } from './constants';
import { ticketLabel } from './smsText';
import { availableStaffIds, peopleAhead, QmsError } from './ticketService';
import { alertsForFeedback } from './alertService';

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
  feedback: { canGive: boolean; given: boolean; tags: { key: string; label: string }[] };
}

async function findByCode(code: string) {
  if (!/^[a-z0-9]{8}$/.test(code)) return null;
  return prisma.qmsTicket.findUnique({
    where: { publicCode: code },
    include: { clinic: { select: { name: true, qmsEnabled: true } }, servicePoint: { select: { name: true } }, feedback: { select: { id: true } } },
  });
}

export async function publicTicketView(code: string): Promise<PublicTicketView | null> {
  const t = await findByCode(code);
  if (!t || !t.clinic.qmsEnabled) return null;
  const waiting = t.status === 'WAITING';
  const staffAway = waiting ? (await availableStaffIds(t.clinicId, t.servicePointId)).size === 0 : false;
  return {
    clinicName: t.clinic.name,
    ticket: ticketLabel(t.number),
    status: t.status,
    servicePoint: t.servicePoint.name,
    peopleAhead: waiting ? await peopleAhead(t) : null,
    staffAway,
    calledTo: t.status === 'CALLED' ? t.calledDeskLabel : null,
    feedback: {
      canGive: t.status === 'DONE' && !t.feedback && feedbackOpen(t.closedAt),
      given: Boolean(t.feedback),
      tags: QMS_FEEDBACK_TAG_KEYS.map((key) => ({ key, label: QMS_FEEDBACK_TAGS[key] })),
    },
  };
}

function feedbackOpen(closedAt: Date | null): boolean {
  return Boolean(closedAt && Date.now() - closedAt.getTime() < QMS_FEEDBACK_DAYS * 86400000);
}

export async function submitFeedback(code: string, input: { rating: number; tags: string[]; comment?: string | null }): Promise<void> {
  const t = await findByCode(code);
  if (!t || !t.clinic.qmsEnabled) throw new QmsError('This link is not valid.', 404);
  if (t.status !== 'DONE') throw new QmsError('Feedback opens once your visit is finished.');
  if (t.feedback) throw new QmsError('Thank you, your feedback was already received.', 409);
  if (!feedbackOpen(t.closedAt)) throw new QmsError(`Feedback closes ${QMS_FEEDBACK_DAYS} days after the visit.`);
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) throw new QmsError('Choose a rating from 1 to 5.');
  const tags = [...new Set(input.tags)].filter((x) => (QMS_FEEDBACK_TAG_KEYS as string[]).includes(x));
  const comment = input.comment?.trim().slice(0, 1000) || null;
  let created;
  try {
    created = await prisma.qmsFeedback.create({ data: { clinicId: t.clinicId, ticketId: t.id, rating: input.rating, tags, qmsComment: comment } });
  } catch {
    throw new QmsError('Thank you, your feedback was already received.', 409);
  }
  await recordAuditEvent({ actorType: 'SYSTEM', clinicId: t.clinicId, action: 'QMS_FEEDBACK_RECEIVED', entityType: 'QmsTicket', entityId: t.id, metadata: { rating: input.rating, tags, withComment: Boolean(comment) } });
  await alertsForFeedback({ clinicId: t.clinicId, ticketId: t.id, rating: created.rating, tags: created.tags, qmsComment: comment });
}

/** The clinic behind a QR poster code, if its queue is on. */
export async function clinicForJoinCode(joinCode: string) {
  if (!/^[A-Za-z0-9]{6,16}$/.test(joinCode)) return null;
  const clinic = await prisma.clinic.findUnique({ where: { qmsJoinCode: joinCode }, select: { id: true, name: true, qmsEnabled: true, isActive: true } });
  if (!clinic || !clinic.qmsEnabled || !clinic.isActive) return null;
  const hasPoint = await prisma.qmsServicePoint.count({ where: { clinicId: clinic.id, isActive: true } });
  return hasPoint ? clinic : null;
}
