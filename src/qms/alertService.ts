import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import {
  QMS_ASPECTS,
  QMS_LINE_STUCK_MINUTES,
  QMS_LONG_WAIT_MINUTES,
  QMS_LOW_RATING_CLUSTER_COUNT,
  QMS_LOW_RATING_CLUSTER_MINUTES,
  QMS_LOW_RATING_MAX,
  QMS_WARNING_WORDS,
  QmsAspect,
} from './constants';
import { ticketLabel } from './smsText';

/**
 * Same-day alerts for a QMS clinic, by plain rules (no AI): a line nobody
 * is serving, a very long wait, a no-show after a long wait (ticketService),
 * low ratings, warning words in a comment, several low ratings at one
 * service point within an hour. Shown in the console (Queue -> Alerts).
 * Messages carry ticket numbers, service points and times; never a phone
 * number or the comment itself.
 */

export type QmsAlertKind = 'LINE_STUCK' | 'LONG_WAIT' | 'NO_SHOW_AFTER_LONG_WAIT' | 'LOW_RATING' | 'WARNING_WORDS' | 'LOW_RATING_CLUSTER';

export async function createAlert(input: { clinicId: string; kind: QmsAlertKind; message: string; servicePointId?: string; ticketId?: string }): Promise<void> {
  try {
    await prisma.qmsAlert.create({ data: input });
  } catch (err) {
    logger.error({ err, kind: input.kind }, 'Could not record QMS alert');
  }
}

/** Words from QMS_WARNING_WORDS found in a comment (whole words; phrases as written). */
export function warningWordsIn(comment: string | null | undefined): string[] {
  if (!comment) return [];
  const text = ` ${comment.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ')} `;
  return QMS_WARNING_WORDS.filter((w) => text.includes(` ${w} `));
}

/** What a patient added after sending feedback: warning words raise the same alert as in the first comment. */
export async function alertsForAddedFeedback(input: { clinicId: string; ticketId: string; text: string }): Promise<void> {
  const words = warningWordsIn(input.text);
  if (!words.length) return;
  const ticket = await prisma.qmsTicket.findUnique({ where: { id: input.ticketId }, select: { number: true } });
  await createAlert({
    clinicId: input.clinicId,
    kind: 'WARNING_WORDS',
    ticketId: input.ticketId,
    message: `Ticket ${ticket ? ticketLabel(ticket.number) : ''}: what the patient added mentions "${words.join('", "')}". Read it under Feedback.`,
  });
}

/** Alerts raised by one feedback answer: a room (or the whole visit) rated 1-2, warning words, several low ratings for one room within an hour. */
export async function alertsForFeedback(feedback: {
  clinicId: string;
  ticketId: string;
  rating: number;
  qmsComment: string | null;
  gotHelp?: string | null;
  rooms: { servicePointId: string; name: string; rating: number; issues: string[] }[];
}): Promise<void> {
  const ticket = await prisma.qmsTicket.findUnique({ where: { id: feedback.ticketId }, include: { steps: { include: { servicePoint: { select: { name: true } } }, orderBy: { joinedAt: 'asc' } } } });
  if (!ticket) return;
  const label = ticketLabel(ticket.number);
  const where = [...new Set(ticket.steps.map((s) => s.servicePoint.name))].join(', ') || 'the visit';
  const aspectNames = (keys: string[]) => keys.map((k) => QMS_ASPECTS[k as QmsAspect]?.label ?? k).join(', ');

  const lowRooms = feedback.rooms.filter((r) => r.rating <= QMS_LOW_RATING_MAX);
  for (const r of lowRooms) {
    await createAlert({
      clinicId: feedback.clinicId,
      kind: 'LOW_RATING',
      ticketId: ticket.id,
      servicePointId: r.servicePointId,
      message: `Ticket ${label} rated ${r.name} ${r.rating} of 5.${r.issues.length ? ` Could be better: ${aspectNames(r.issues)}.` : ''}`,
    });
  }
  if (feedback.rating <= QMS_LOW_RATING_MAX && !lowRooms.length) {
    await createAlert({
      clinicId: feedback.clinicId,
      kind: 'LOW_RATING',
      ticketId: ticket.id,
      message: `Ticket ${label} rated the whole visit ${feedback.rating} of 5 (${where}).${feedback.gotHelp === 'NO' ? ' They did not get the help they came for.' : ''}`,
    });
  }

  const words = warningWordsIn(feedback.qmsComment);
  if (words.length) {
    await createAlert({
      clinicId: feedback.clinicId,
      kind: 'WARNING_WORDS',
      ticketId: ticket.id,
      message: `Ticket ${label}: the comment mentions "${words.join('", "')}" (${where}). Read it under Feedback.`,
    });
  }

  const since = new Date(Date.now() - QMS_LOW_RATING_CLUSTER_MINUTES * 60000);
  for (const r of lowRooms) {
    const low = await prisma.qmsFeedbackRoom.count({
      where: { clinicId: feedback.clinicId, servicePointId: r.servicePointId, rating: { lte: QMS_LOW_RATING_MAX }, createdAt: { gte: since } },
    });
    if (low < QMS_LOW_RATING_CLUSTER_COUNT) continue;
    const recent = await prisma.qmsAlert.count({ where: { clinicId: feedback.clinicId, kind: 'LOW_RATING_CLUSTER', servicePointId: r.servicePointId, createdAt: { gte: since } } });
    if (recent) continue;
    await createAlert({
      clinicId: feedback.clinicId,
      kind: 'LOW_RATING_CLUSTER',
      servicePointId: r.servicePointId,
      message: `${low} patients rated ${r.name} 1 or 2 in the last hour. Something may be going wrong there now.`,
    });
  }
}

/** Once a minute: lines nobody is serving, and very long waits. */
export async function sweepQueueAlerts(now: Date = new Date()): Promise<{ raised: number }> {
  let raised = 0;
  const stuckBefore = new Date(now.getTime() - QMS_LINE_STUCK_MINUTES * 60000);
  const longBefore = new Date(now.getTime() - QMS_LONG_WAIT_MINUTES * 60000);

  const oldestWaiting = await prisma.qmsTicket.groupBy({
    by: ['clinicId', 'servicePointId'],
    // Patients still on their way from home aren't waiting in the clinic.
    where: { status: 'WAITING', clinic: { qmsEnabled: true }, NOT: { source: 'REMOTE', arrivedAt: null } },
    _min: { joinedLineAt: true },
    _count: { _all: true },
  });
  for (const line of oldestWaiting) {
    const oldest = line._min.joinedLineAt;
    if (!oldest || oldest > stuckBefore) continue;
    const recentCall = await prisma.qmsTicketStep.count({ where: { clinicId: line.clinicId, servicePointId: line.servicePointId, calledAt: { gte: stuckBefore } } });
    if (recentCall) continue;
    const open = await prisma.qmsAlert.count({ where: { clinicId: line.clinicId, kind: 'LINE_STUCK', servicePointId: line.servicePointId, resolvedAt: null } });
    if (open) continue;
    const point = await prisma.qmsServicePoint.findUnique({ where: { id: line.servicePointId }, select: { name: true } });
    await createAlert({
      clinicId: line.clinicId,
      kind: 'LINE_STUCK',
      servicePointId: line.servicePointId,
      message: `${line._count._all} waiting at ${point?.name ?? 'a service point'} and nobody has been called there for ${QMS_LINE_STUCK_MINUTES} minutes. Is anyone at the desk?`,
    });
    raised++;
  }

  const longWaits = await prisma.qmsTicket.findMany({
    where: { status: 'WAITING', joinedLineAt: { lte: longBefore }, clinic: { qmsEnabled: true }, NOT: { source: 'REMOTE', arrivedAt: null } },
    include: { servicePoint: { select: { name: true } } },
    take: 200,
  });
  for (const t of longWaits) {
    // From home: the wait in the clinic starts on arrival.
    if (t.arrivedAt && t.arrivedAt > longBefore) continue;
    const already = await prisma.qmsAlert.count({ where: { clinicId: t.clinicId, kind: 'LONG_WAIT', ticketId: t.id, servicePointId: t.servicePointId } });
    if (already) continue;
    const since = t.arrivedAt && t.arrivedAt > t.joinedLineAt ? t.arrivedAt : t.joinedLineAt;
    const minutes = Math.round((now.getTime() - since.getTime()) / 60000);
    await createAlert({
      clinicId: t.clinicId,
      kind: 'LONG_WAIT',
      ticketId: t.id,
      servicePointId: t.servicePointId,
      message: `Ticket ${ticketLabel(t.number)} has waited ${minutes} minutes at ${t.servicePoint.name}.`,
    });
    raised++;
  }
  return { raised };
}
