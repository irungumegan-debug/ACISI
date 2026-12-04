import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import {
  QMS_FEEDBACK_TAGS,
  QMS_LINE_STUCK_MINUTES,
  QMS_LONG_WAIT_MINUTES,
  QMS_LOW_RATING_CLUSTER_COUNT,
  QMS_LOW_RATING_CLUSTER_MINUTES,
  QMS_LOW_RATING_MAX,
  QMS_WARNING_WORDS,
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

/** Alerts raised by one feedback answer. */
export async function alertsForFeedback(feedback: { clinicId: string; ticketId: string; rating: number; tags: string[]; qmsComment: string | null }): Promise<void> {
  const ticket = await prisma.qmsTicket.findUnique({ where: { id: feedback.ticketId }, include: { steps: { include: { servicePoint: { select: { name: true } } }, orderBy: { joinedAt: 'asc' } } } });
  if (!ticket) return;
  const label = ticketLabel(ticket.number);
  const points = [...new Map(ticket.steps.map((s) => [s.servicePointId, s.servicePoint.name])).entries()];
  const where = points.map(([, n]) => n).join(', ') || 'the visit';

  if (feedback.rating <= QMS_LOW_RATING_MAX) {
    const tags = feedback.tags.map((t) => QMS_FEEDBACK_TAGS[t as keyof typeof QMS_FEEDBACK_TAGS] ?? t);
    const attitude = feedback.tags.includes('STAFF_ATTITUDE') ? ' Staff attitude was ticked.' : '';
    await createAlert({
      clinicId: feedback.clinicId,
      kind: 'LOW_RATING',
      ticketId: ticket.id,
      message: `Ticket ${label} rated the visit ${feedback.rating} of 5 (${where}).${tags.length ? ` Could be better: ${tags.join(', ')}.` : ''}${attitude}`,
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

  if (feedback.rating <= QMS_LOW_RATING_MAX) {
    const since = new Date(Date.now() - QMS_LOW_RATING_CLUSTER_MINUTES * 60000);
    for (const [pointId, pointName] of points) {
      const low = await prisma.qmsFeedback.count({
        where: { clinicId: feedback.clinicId, rating: { lte: QMS_LOW_RATING_MAX }, createdAt: { gte: since }, ticket: { steps: { some: { servicePointId: pointId } } } },
      });
      if (low < QMS_LOW_RATING_CLUSTER_COUNT) continue;
      const recent = await prisma.qmsAlert.count({ where: { clinicId: feedback.clinicId, kind: 'LOW_RATING_CLUSTER', servicePointId: pointId, createdAt: { gte: since } } });
      if (recent) continue;
      await createAlert({
        clinicId: feedback.clinicId,
        kind: 'LOW_RATING_CLUSTER',
        servicePointId: pointId,
        message: `${low} low ratings in the last hour from patients who went through ${pointName}. Something may be going wrong there now.`,
      });
    }
  }
}

/** Once a minute: lines nobody is serving, and very long waits. */
export async function sweepQueueAlerts(now: Date = new Date()): Promise<{ raised: number }> {
  let raised = 0;
  const stuckBefore = new Date(now.getTime() - QMS_LINE_STUCK_MINUTES * 60000);
  const longBefore = new Date(now.getTime() - QMS_LONG_WAIT_MINUTES * 60000);

  const oldestWaiting = await prisma.qmsTicket.groupBy({
    by: ['clinicId', 'servicePointId'],
    where: { status: 'WAITING', clinic: { qmsEnabled: true } },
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
    where: { status: 'WAITING', joinedLineAt: { lte: longBefore }, clinic: { qmsEnabled: true } },
    include: { servicePoint: { select: { name: true } } },
    take: 200,
  });
  for (const t of longWaits) {
    const already = await prisma.qmsAlert.count({ where: { clinicId: t.clinicId, kind: 'LONG_WAIT', ticketId: t.id, servicePointId: t.servicePointId } });
    if (already) continue;
    const minutes = Math.round((now.getTime() - t.joinedLineAt.getTime()) / 60000);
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
