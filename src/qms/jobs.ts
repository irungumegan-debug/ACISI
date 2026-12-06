import { prisma } from '../db/prisma';
import { sendSms } from '../services/smsService';
import { kenyaToday } from '../utils/kenyaTime';
import { logger } from '../utils/logger';
import { QMS_CALL_REMINDER_MINUTES, QMS_NEARLY_NEXT_AHEAD } from './constants';
import { callSms, nearlyNextSms } from './smsText';
import { peopleAhead } from './ticketService';
import { sweepQueueAlerts } from './alertService';
import { sweepRemote } from './remoteService';
import { mondayOf, addDays, weeklySummary } from './reportService';

/**
 * Scheduled QMS work. Every minute (with the "nearly next" sweep):
 * nearly-your-turn SMS, one reminder to a called patient who hasn't come,
 * "leave now" and the 10-minute grace for patients checking in from home,
 * and the line-stuck / long-wait alerts. Every hour (maintenance): delete
 * phone numbers from tickets of earlier days, close tickets left open from
 * earlier days, and send the weekly summary on Monday morning.
 */

export async function sweepQms(now: Date = new Date()): Promise<{ nearlyNext: number; reminders: number; alerts: number; leaveNow: number; remoteEnded: number }> {
  const today = kenyaToday(now);
  let nearlyNext = 0;
  let reminders = 0;

  const waiting = await prisma.qmsTicket.findMany({
    // Patients checking in from home who haven't arrived get "leave now" instead (remoteService).
    where: { day: today, status: 'WAITING', qmsPhone: { not: null }, nearlyNextSentAt: null, clinic: { qmsEnabled: true }, NOT: { source: 'REMOTE', arrivedAt: null } },
    include: { clinic: { select: { name: true } }, servicePoint: { select: { name: true } } },
    take: 500,
  });
  for (const t of waiting) {
    const ahead = await peopleAhead(t);
    if (ahead > QMS_NEARLY_NEXT_AHEAD) continue;
    // Mark first so a slow SMS can't be sent twice by the next sweep.
    const claimed = await prisma.qmsTicket.updateMany({ where: { id: t.id, nearlyNextSentAt: null }, data: { nearlyNextSentAt: now } });
    if (!claimed.count) continue;
    await sendSms(t.qmsPhone!, nearlyNextSms({ clinicName: t.clinic.name, number: t.number, pointName: t.servicePoint.name, peopleAhead: ahead }), 'QMS_NEARLY_NEXT', t.clinicId);
    nearlyNext++;
  }

  const remindBefore = new Date(now.getTime() - QMS_CALL_REMINDER_MINUTES * 60000);
  const called = await prisma.qmsTicket.findMany({
    where: { day: today, status: 'CALLED', qmsPhone: { not: null }, callSmsCount: 1, calledAt: { lte: remindBefore }, clinic: { qmsEnabled: true } },
    include: { clinic: { select: { name: true } } },
    take: 200,
  });
  for (const t of called) {
    const claimed = await prisma.qmsTicket.updateMany({ where: { id: t.id, callSmsCount: 1, status: 'CALLED' }, data: { callSmsCount: 2 } });
    if (!claimed.count) continue;
    await sendSms(t.qmsPhone!, callSms({ clinicName: t.clinic.name, number: t.number, deskLabel: t.calledDeskLabel ?? 'the desk', reminder: true }), 'QMS_CALL', t.clinicId);
    reminders++;
  }

  const remote = await sweepRemote(now);
  const { raised } = await sweepQueueAlerts(now);
  return { nearlyNext, reminders, alerts: raised, leaveNow: remote.leaveNow, remoteEnded: remote.ended };
}

/** Hourly: phone numbers and visit links kept only for the day; tickets from earlier days closed. */
export async function qmsDailyCleanup(now: Date = new Date()): Promise<{ phonesDeleted: number; ticketsClosed: number }> {
  const today = kenyaToday(now);
  const phones = await prisma.qmsTicket.updateMany({ where: { day: { lt: today }, qmsPhone: { not: null } }, data: { qmsPhone: null, phoneDeletedAt: now } });
  // The link to an ACISI visit is only for the day too (it is cleared on close; this catches the rest).
  await prisma.qmsTicket.updateMany({ where: { day: { lt: today }, encounterId: { not: null } }, data: { encounterId: null } });
  const stale = await prisma.qmsTicket.findMany({ where: { day: { lt: today }, status: { in: ['WAITING', 'CALLED'] } }, select: { id: true } });
  for (const t of stale) {
    await prisma.qmsTicket.update({ where: { id: t.id }, data: { status: 'CANCELLED', closedAt: now } });
    await prisma.qmsTicketStep.updateMany({ where: { ticketId: t.id, endedAt: null }, data: { endedAt: now, outcome: 'CANCELLED' } });
  }
  return { phonesDeleted: phones.count, ticketsClosed: stale.length };
}

/** Monday from 07:00 (Kenya): last week's summary by SMS to each QMS clinic's admins, once. */
export async function sendWeeklyQmsSummaries(now: Date = new Date()): Promise<{ sent: number }> {
  const today = kenyaToday(now);
  const kenyaHourNow = new Date(now.getTime() + 3 * 3600000).getUTCHours();
  if (mondayOf(today) !== today || kenyaHourNow < 7) return { sent: 0 };
  const lastWeek = addDays(today, -7);
  const clinics = await prisma.clinic.findMany({ where: { qmsEnabled: true, isActive: true, OR: [{ qmsWeeklySentFor: null }, { qmsWeeklySentFor: { not: lastWeek } }] }, select: { id: true, name: true } });
  let sent = 0;
  for (const clinic of clinics) {
    const claimed = await prisma.clinic.updateMany({ where: { id: clinic.id, OR: [{ qmsWeeklySentFor: null }, { qmsWeeklySentFor: { not: lastWeek } }] }, data: { qmsWeeklySentFor: lastWeek } });
    if (!claimed.count) continue;
    const summary = await weeklySummary(clinic.id, lastWeek);
    if (!summary.report.tickets) continue;
    const admins = await prisma.staff.findMany({ where: { clinicId: clinic.id, role: 'ADMIN', isActive: true }, select: { phoneNumber: true } });
    for (const a of admins) {
      await sendSms(a.phoneNumber, `ACISI QMS, ${clinic.name}. ${summary.text} Details: console, Queue reports.`, 'QMS_WEEKLY_SUMMARY');
      sent++;
    }
    logger.info({ clinicId: clinic.id, admins: admins.length }, 'QMS weekly summary sent');
  }
  return { sent };
}
