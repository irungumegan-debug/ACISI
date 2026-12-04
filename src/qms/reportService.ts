import { prisma } from '../db/prisma';
import { kenyaDayRange } from '../utils/kenyaTime';
import { QMS_FEEDBACK_TAGS, QMS_LOW_RATING_MAX, QMS_MIN_GROUP_ANSWERS, QMS_RATING_LINE, QMS_WAIT_BANDS, QmsFeedbackTag } from './constants';

/**
 * ACISI QMS reports, by counting and plain rules (no AI): waiting and
 * serving times per service point, ratings, what patients ticked, the
 * "explaining the ratings" statements (rating by measured wait, by hour,
 * by reason) and the weekly summary. A statement is written only when each
 * group it compares has QMS_MIN_GROUP_ANSWERS answers.
 */

const KENYA_OFFSET_MS = 3 * 60 * 60 * 1000;
const minutes = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 60000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
const kenyaHour = (d: Date) => new Date(d.getTime() + KENYA_OFFSET_MS).getUTCHours();
const kenyaWeekday = (d: Date) => new Date(d.getTime() + KENYA_OFFSET_MS).getUTCDay();
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const tagName = (t: string) => QMS_FEEDBACK_TAGS[t as QmsFeedbackTag] ?? t;
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

export interface PointReport {
  servicePointId: string;
  name: string;
  served: number;
  noShows: number;
  avgWaitMinutes: number | null;
  medianWaitMinutes: number | null;
  avgServiceMinutes: number | null;
  ratings: number;
  avgRating: number | null;
  /** Average rating by measured wait at this point. */
  waitBands: { label: string; answers: number; avgRating: number | null }[];
  /** Plain-language findings (may be empty). */
  findings: string[];
}

export interface QmsReport {
  from: string;
  to: string;
  tickets: number;
  finished: number;
  noShows: number;
  cancelled: number;
  feedbackCount: number;
  feedbackRate: number | null;
  avgRating: number | null;
  topReasons: { tag: string; label: string; count: number }[];
  busiest: { weekday: string; hour: string; tickets: number } | null;
  byHour: { hour: string; tickets: number }[];
  points: PointReport[];
}

/** Report for Kenyan days from..to (inclusive, YYYY-MM-DD). */
export async function buildReport(clinicId: string, from: string, to: string): Promise<QmsReport> {
  const start = kenyaDayRange(from).start;
  const end = kenyaDayRange(to).end;

  const [points, tickets, steps, feedback] = await Promise.all([
    prisma.qmsServicePoint.findMany({ where: { clinicId }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
    prisma.qmsTicket.findMany({ where: { clinicId, createdAt: { gte: start, lt: end } }, select: { id: true, status: true, createdAt: true } }),
    prisma.qmsTicketStep.findMany({ where: { clinicId, joinedAt: { gte: start, lt: end } } }),
    prisma.qmsFeedback.findMany({ where: { clinicId, ticket: { createdAt: { gte: start, lt: end } } }, select: { ticketId: true, rating: true, tags: true } }),
  ]);

  const ratingByTicket = new Map(feedback.map((f) => [f.ticketId, f]));
  const stepsByPoint = new Map<string, typeof steps>();
  for (const s of steps) stepsByPoint.set(s.servicePointId, [...(stepsByPoint.get(s.servicePointId) ?? []), s]);

  const pointReports: PointReport[] = [];
  for (const p of points) {
    const ps = stepsByPoint.get(p.id) ?? [];
    if (!ps.length && !p.isActive) continue;
    const called = ps.filter((s) => s.calledAt);
    const waits = called.map((s) => minutes(s.joinedAt, s.calledAt!));
    const services = called.filter((s) => s.endedAt && (s.outcome === 'DONE' || s.outcome === 'SENT_ON')).map((s) => minutes(s.calledAt!, s.endedAt!));

    // One wait per ticket at this point (its first called stop here), with that ticket's rating.
    const firstWait = new Map<string, { wait: number; hour: number }>();
    for (const s of called) if (!firstWait.has(s.ticketId)) firstWait.set(s.ticketId, { wait: minutes(s.joinedAt, s.calledAt!), hour: kenyaHour(s.joinedAt) });
    const rated = [...firstWait.entries()].flatMap(([ticketId, w]) => {
      const f = ratingByTicket.get(ticketId);
      return f ? [{ ...w, rating: f.rating, tags: f.tags }] : [];
    });

    const waitBands = QMS_WAIT_BANDS.map((b) => {
      const inBand = rated.filter((r) => r.wait >= b.from && (b.to === null || r.wait < b.to));
      const a = avg(inBand.map((r) => r.rating));
      return { label: b.label, answers: inBand.length, avgRating: a === null ? null : round1(a) };
    });

    pointReports.push({
      servicePointId: p.id,
      name: p.name,
      served: called.length,
      noShows: ps.filter((s) => s.outcome === 'NO_SHOW').length,
      avgWaitMinutes: waits.length ? Math.round(avg(waits)!) : null,
      medianWaitMinutes: waits.length ? Math.round(median(waits)!) : null,
      avgServiceMinutes: services.length ? Math.round(avg(services)!) : null,
      ratings: rated.length,
      avgRating: rated.length ? round1(avg(rated.map((r) => r.rating))!) : null,
      waitBands,
      findings: explainRatings(p.name, waitBands, rated),
    });
  }

  const byHourCounts = new Map<number, number>();
  const slotCounts = new Map<string, number>();
  for (const t of tickets) {
    const h = kenyaHour(t.createdAt);
    byHourCounts.set(h, (byHourCounts.get(h) ?? 0) + 1);
    const slot = `${kenyaWeekday(t.createdAt)}|${h}`;
    slotCounts.set(slot, (slotCounts.get(slot) ?? 0) + 1);
  }
  const busiestSlot = [...slotCounts.entries()].sort((a, b) => b[1] - a[1])[0];

  const tagCounts = new Map<string, number>();
  for (const f of feedback) for (const t of f.tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
  const finished = tickets.filter((t) => t.status === 'DONE').length;

  return {
    from,
    to,
    tickets: tickets.length,
    finished,
    noShows: tickets.filter((t) => t.status === 'NO_SHOW').length,
    cancelled: tickets.filter((t) => t.status === 'CANCELLED').length,
    feedbackCount: feedback.length,
    feedbackRate: finished ? Math.round((feedback.length / finished) * 100) : null,
    avgRating: feedback.length ? round1(avg(feedback.map((f) => f.rating))!) : null,
    topReasons: [...tagCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([tag, count]) => ({ tag, label: tagName(tag), count })),
    busiest: busiestSlot
      ? (() => {
          const [wd, h] = busiestSlot[0].split('|').map(Number) as [number, number];
          return { weekday: WEEKDAYS[wd]!, hour: `${hourLabel(h)}-${hourLabel(h + 1)}`, tickets: busiestSlot[1] };
        })()
      : null,
    byHour: [...byHourCounts.entries()].sort((a, b) => a[0] - b[0]).map(([h, n]) => ({ hour: hourLabel(h), tickets: n })),
    points: pointReports,
  };
}

/**
 * The "explaining the ratings" rules for one service point:
 * 1. by measured wait: the first wait group whose rating falls below the
 *    line, after a group above it ("ratings fall below 3.5 once the wait
 *    passes 30 minutes");
 * 2. by hour: hours whose rating is below the line;
 * 3. by reason: the reason ticked most often in low ratings, as a share.
 * Each needs QMS_MIN_GROUP_ANSWERS answers in every group it compares.
 */
export function explainRatings(
  name: string,
  bands: { label: string; answers: number; avgRating: number | null }[],
  rated: { hour: number; rating: number; tags: string[] }[],
): string[] {
  const findings: string[] = [];
  const enough = bands.filter((b) => b.answers >= QMS_MIN_GROUP_ANSWERS && b.avgRating !== null);
  const firstGood = enough.findIndex((b) => b.avgRating! >= QMS_RATING_LINE);
  const firstBadAfter = firstGood === -1 ? -1 : enough.findIndex((b, i) => i > firstGood && b.avgRating! < QMS_RATING_LINE);
  if (firstBadAfter !== -1) {
    const from = QMS_WAIT_BANDS.find((b) => b.label === enough[firstBadAfter]!.label)!.from;
    findings.push(`${name} ratings fall below ${QMS_RATING_LINE} once the wait passes ${from} minutes (${enough[firstBadAfter]!.avgRating} for ${enough[firstBadAfter]!.label}).`);
  } else if (enough.length >= 2 && enough.every((b) => b.avgRating! < QMS_RATING_LINE)) {
    findings.push(`${name} ratings are below ${QMS_RATING_LINE} whatever the wait, so the wait is not the main reason.`);
  }

  const byHour = new Map<number, number[]>();
  for (const r of rated) byHour.set(r.hour, [...(byHour.get(r.hour) ?? []), r.rating]);
  const overall = avg(rated.map((r) => r.rating));
  if (overall !== null && overall >= QMS_RATING_LINE) {
    for (const [h, rs] of [...byHour.entries()].sort((a, b) => a[0] - b[0])) {
      const a = avg(rs)!;
      if (rs.length >= QMS_MIN_GROUP_ANSWERS && a < QMS_RATING_LINE) findings.push(`${name} ratings fall to ${round1(a)} for patients who arrived between ${hourLabel(h)} and ${hourLabel(h + 1)}.`);
    }
  }

  const low = rated.filter((r) => r.rating <= QMS_LOW_RATING_MAX);
  if (low.length >= QMS_MIN_GROUP_ANSWERS) {
    const counts = new Map<string, number>();
    for (const r of low) for (const t of r.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top) findings.push(`${Math.round((top[1] / low.length) * 100)}% of low ratings from patients who went through ${name} mention ${tagName(top[0]).toLowerCase()}.`);
  }

  if (!findings.length && rated.length < QMS_MIN_GROUP_ANSWERS) findings.push(`Not enough feedback yet for ${name} (${rated.length} so far; statements need ${QMS_MIN_GROUP_ANSWERS} per group).`);
  return findings;
}

/** Monday (YYYY-MM-DD) of the Kenyan week containing `day`. */
export function mondayOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86400000).toISOString().slice(0, 10);
}
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

export interface WeeklySummary {
  weekStart: string;
  weekEnd: string;
  text: string;
  report: QmsReport;
  previousAvgRating: number | null;
}

/** The weekly summary for the week starting weekStart (a Monday), compared with the week before. */
export async function weeklySummary(clinicId: string, weekStart: string): Promise<WeeklySummary> {
  const weekEnd = addDays(weekStart, 6);
  const [report, previous] = await Promise.all([buildReport(clinicId, weekStart, weekEnd), buildReport(clinicId, addDays(weekStart, -7), addDays(weekStart, -1))]);
  const fmt = (d: string) => `${Number(d.slice(8))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(d.slice(5, 7)) - 1]}`;
  const parts: string[] = [`Week of ${fmt(weekStart)}-${fmt(weekEnd)}: ${report.tickets} patients served, ${report.feedbackCount} gave feedback${report.feedbackRate !== null ? ` (${report.feedbackRate}%)` : ''}.`];
  if (report.avgRating !== null) {
    const trend = previous.avgRating === null ? '' : previous.avgRating < report.avgRating ? ` (last week ${previous.avgRating}, up)` : previous.avgRating > report.avgRating ? ` (last week ${previous.avgRating}, down)` : ` (same as last week)`;
    parts.push(`Average rating ${report.avgRating}${trend}.`);
  }
  if (report.topReasons.length) parts.push(`Top complaints: ${report.topReasons.map((r) => `${r.label} (${r.count})`).join(', ')}.`);
  const rated = report.points.filter((p) => p.avgRating !== null && p.ratings >= 5);
  if (rated.length >= 2) {
    const best = [...rated].sort((a, b) => b.avgRating! - a.avgRating!)[0]!;
    const worst = [...rated].sort((a, b) => a.avgRating! - b.avgRating!)[0]!;
    parts.push(`Best: ${best.name}, ${best.avgRating}. Worst: ${worst.name}, ${worst.avgRating}${worst.avgWaitMinutes !== null ? `, average wait ${worst.avgWaitMinutes} minutes` : ''}.`);
  }
  const slowest = report.points.filter((p) => p.avgWaitMinutes !== null).sort((a, b) => b.avgWaitMinutes! - a.avgWaitMinutes!)[0];
  if (slowest) parts.push(`Longest wait: ${slowest.name}, ${slowest.avgWaitMinutes} minutes on average.`);
  if (report.busiest) parts.push(`Busiest: ${report.busiest.weekday} ${report.busiest.hour}.`);
  return { weekStart, weekEnd, text: parts.join(' '), report, previousAvgRating: previous.avgRating };
}
