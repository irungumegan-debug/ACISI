import { prisma } from '../db/prisma';
import { emailClient, emailConfigured, emailFromHeader } from '../config/email';
import { sendSms } from '../services/smsService';
import { kenyaToday } from '../utils/kenyaTime';
import { logger } from '../utils/logger';
import { addDays, analysisText, buildReport, mondayOf, periodWords, QmsReport, summaryText } from './reportService';

/**
 * The queue analysis sent to clinic admins: on request (Queue reports →
 * "Send me this analysis", to the admin who asked) and on the schedule the
 * admin chooses (Queue setup → "Analysis by SMS": daily, weekly, monthly or
 * off). The short summary goes by SMS; the full analysis by email when
 * email is set up and the admin has a work email. Numbers and fixed advice
 * only, never patients' comments (those stay in the console).
 */

export const QMS_SUMMARY_EVERY = ['OFF', 'DAILY', 'WEEKLY', 'MONTHLY'] as const;
export type QmsSummaryEvery = (typeof QMS_SUMMARY_EVERY)[number];
export const QMS_SUMMARY_EVERY_LABEL: Record<QmsSummaryEvery, string> = {
  OFF: 'Off (see it in the console only)',
  DAILY: 'Every morning (yesterday)',
  WEEKLY: 'Every Monday morning (last week)',
  MONTHLY: 'On the 1st of each month (last month)',
};
/** Scheduled analyses go from this Kenyan hour. */
export const QMS_SUMMARY_HOUR = 7;
/** "Send me this analysis": at most this many per admin per day. */
export const QMS_ANALYSIS_REQUESTS_PER_DAY = 5;

export function summaryEvery(value: string | null | undefined): QmsSummaryEvery {
  return (QMS_SUMMARY_EVERY as readonly string[]).includes(value ?? '') ? (value as QmsSummaryEvery) : 'WEEKLY';
}

export function analysisEmailAvailable(): boolean {
  return emailConfigured && emailClient !== null;
}

export interface AnalysisRecipient {
  phoneNumber: string;
  email: string | null;
}

export interface Delivered {
  sms: number;
  email: number;
}

/** SMS (summary) and, where possible, email (full analysis) to each recipient. */
export async function deliverAnalysis(clinicName: string, report: QmsReport, recipients: AnalysisRecipient[], purpose: string): Promise<Delivered> {
  const sms = `ACISI QMS, ${clinicName}. ${summaryText(report)} Details: console, Queue reports.`;
  const subject = `Queue analysis: ${clinicName}, ${periodWords(report.from, report.to).heading}`;
  const body = analysisText(report, clinicName);
  const done: Delivered = { sms: 0, email: 0 };
  for (const r of recipients) {
    if ((await sendSms(r.phoneNumber, sms, purpose)) === 'sent') done.sms++;
    if (r.email && analysisEmailAvailable()) {
      try {
        const result = await emailClient!.emails.send({ from: emailFromHeader, to: [r.email], subject, text: body });
        if (result.error) throw new Error(result.error.message);
        done.email++;
      } catch (err) {
        logger.error({ err }, 'QMS analysis email failed');
      }
    }
  }
  return done;
}

/** "Send me this analysis": the dates the admin is looking at, to that admin only. */
export async function sendAnalysisTo(clinicId: string, staffId: string, from: string, to: string): Promise<Delivered & { phone: boolean; hasEmail: boolean }> {
  const [clinic, staff] = await Promise.all([
    prisma.clinic.findUnique({ where: { id: clinicId }, select: { name: true } }),
    prisma.staff.findUnique({ where: { id: staffId }, select: { phoneNumber: true, email: true } }),
  ]);
  const report = await buildReport(clinicId, from, to);
  const done = await deliverAnalysis(clinic?.name ?? 'your clinic', report, staff ? [staff] : [], 'QMS_ANALYSIS_REQUESTED');
  return { ...done, phone: Boolean(staff), hasEmail: Boolean(staff?.email) && analysisEmailAvailable() };
}

/** The period a scheduled analysis covers today (Kenya), or null when none is due today. */
export function duePeriod(every: QmsSummaryEvery, today: string): { from: string; to: string; key: string } | null {
  if (every === 'DAILY') {
    const day = addDays(today, -1);
    return { from: day, to: day, key: day };
  }
  if (every === 'WEEKLY') {
    if (mondayOf(today) !== today) return null;
    const from = addDays(today, -7);
    return { from, to: addDays(today, -1), key: from };
  }
  if (every === 'MONTHLY') {
    if (today.slice(8) !== '01') return null;
    const to = addDays(today, -1);
    const from = `${to.slice(0, 7)}-01`;
    return { from, to, key: to.slice(0, 7) };
  }
  return null;
}

const SENT_FIELD = { DAILY: 'qmsDailySentFor', WEEKLY: 'qmsWeeklySentFor', MONTHLY: 'qmsMonthlySentFor' } as const;

/** Hourly: from 07:00 (Kenya), each QMS clinic's analysis on its chosen schedule, to its admins, once per period. */
export async function sendScheduledQmsSummaries(now: Date = new Date()): Promise<{ sent: number }> {
  const today = kenyaToday(now);
  const kenyaHourNow = new Date(now.getTime() + 3 * 3600000).getUTCHours();
  if (kenyaHourNow < QMS_SUMMARY_HOUR) return { sent: 0 };
  const clinics = await prisma.clinic.findMany({
    where: { qmsEnabled: true, isActive: true, qmsSummaryEvery: { not: 'OFF' } },
    select: { id: true, name: true, qmsSummaryEvery: true },
  });
  let sent = 0;
  for (const clinic of clinics) {
    const every = summaryEvery(clinic.qmsSummaryEvery);
    if (every === 'OFF') continue;
    const due = duePeriod(every, today);
    if (!due) continue;
    const field = SENT_FIELD[every];
    // Mark first so two workers can't send it twice.
    const claimed = await prisma.clinic.updateMany({
      where: { id: clinic.id, OR: [{ [field]: null }, { [field]: { not: due.key } }] },
      data: { [field]: due.key },
    });
    if (!claimed.count) continue;
    const report = await buildReport(clinic.id, due.from, due.to);
    if (!report.tickets) continue;
    const admins = await prisma.staff.findMany({ where: { clinicId: clinic.id, role: 'ADMIN', isActive: true }, select: { phoneNumber: true, email: true } });
    const done = await deliverAnalysis(clinic.name, report, admins, every === 'WEEKLY' ? 'QMS_WEEKLY_SUMMARY' : `QMS_${every}_SUMMARY`);
    sent += done.sms;
    logger.info({ clinicId: clinic.id, every, admins: admins.length, ...done }, 'QMS scheduled analysis sent');
  }
  return { sent };
}
