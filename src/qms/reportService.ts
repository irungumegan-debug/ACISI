import { prisma } from '../db/prisma';
import { kenyaDayRange } from '../utils/kenyaTime';
import {
  QMS_ASPECTS,
  QMS_FEEDBACK_TAGS,
  QMS_LOW_RATING_MAX,
  QMS_MIN_ASPECT_MENTIONS,
  QMS_MIN_ASPECT_SHARE,
  QMS_MIN_GROUP_ANSWERS,
  QMS_RATING_LINE,
  QMS_ROOM_TYPES,
  QMS_SERVICE_BANDS,
  QMS_WAIT_BANDS,
  QmsAspect,
  QmsFeedbackTag,
  roomType,
} from './constants';

/**
 * ACISI QMS reports, by counting and plain rules (no AI).
 *
 * Each room (service point) is judged on its own stars: patients rate every
 * room of their visit. For each room the report gives waits and time with
 * staff, the rating and its trend, what patients praise and complain about
 * (from that room type's list), how much each complaint pulls the rating
 * down, how the rating moves with the wait and with the time given, and a
 * short "keep doing" / "work on" list with fixed advice. For the clinic it
 * adds whether patients got the help they came for, the Net Promoter Score,
 * which room makes or breaks the whole visit, and the priorities across
 * rooms. A statement is written only when each group it compares has enough
 * answers (QMS_MIN_GROUP_ANSWERS, QMS_MIN_ASPECT_MENTIONS).
 */

const KENYA_OFFSET_MS = 3 * 60 * 60 * 1000;
const minutes = (a: Date, b: Date) => (b.getTime() - a.getTime()) / 60000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const avg1 = (xs: number[]) => {
  const a = avg(xs);
  return a === null ? null : round1(a);
};
const pct = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
const kenyaHour = (d: Date) => new Date(d.getTime() + KENYA_OFFSET_MS).getUTCHours();
const kenyaWeekday = (d: Date) => new Date(d.getTime() + KENYA_OFFSET_MS).getUTCDay();
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

/** Name of an aspect key (or of an older visit-wide tag). */

function remoteCounts(tickets: { source: string; status: string; arrivedAt: Date | null }[]): QmsReport['remote'] {
  const remote = tickets.filter((t) => t.source === 'REMOTE' && t.status !== 'CANCELLED');
  if (!remote.length) return null;
  return { joined: remote.length, arrived: remote.filter((t) => t.arrivedAt).length, notArrived: remote.filter((t) => !t.arrivedAt && t.status === 'NO_SHOW').length };
}

/** "How I was received" -> "how I was received" (keeps "I" upper case). */
const lowerFirst = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1);
export function aspectName(key: string): string {
  return QMS_ASPECTS[key as QmsAspect]?.label ?? QMS_FEEDBACK_TAGS[key as QmsFeedbackTag] ?? key;
}

/* ------------------------------------------------------------ one room */

/** One patient's answer about one room, with what the queue measured there. */
export interface RoomAnswer {
  rating: number;
  praise: string[];
  issues: string[];
  /** Minutes waited at this room (first call there), if measured. */
  wait: number | null;
  /** Minutes with staff at this room, if measured. */
  service: number | null;
  /** Kenyan hour the patient joined this room's line. */
  hour: number | null;
}

export interface AspectScore {
  key: string;
  label: string;
  praised: number;
  complained: number;
}

export interface AspectFinding {
  key: string;
  label: string;
  count: number;
  /** Share of this room's answers, in %. */
  share: number;
}

export interface ImproveItem extends AspectFinding {
  suggestion: string;
  /** Average room rating from patients who complained about it, and from the others (when both groups are big enough). */
  ratingWith: number | null;
  ratingWithout: number | null;
}

export interface BandScore {
  label: string;
  answers: number;
  avgRating: number | null;
}

export interface RoomInsight {
  answers: number;
  avgRating: number | null;
  previousAnswers: number;
  previousAvgRating: number | null;
  /** Ratings 1..5: how many of each. */
  distribution: number[];
  /** % of answers rating it 1-2, and 5. */
  lowShare: number;
  topShare: number;
  aspects: AspectScore[];
  strengths: AspectFinding[];
  toImprove: ImproveItem[];
  waitBands: BandScore[];
  serviceBands: BandScore[];
  findings: string[];
}

function bands(answers: RoomAnswer[], value: (a: RoomAnswer) => number | null, defs: readonly { from: number; to: number | null; label: string }[]): BandScore[] {
  return defs.map((b) => {
    const inBand = answers.filter((a) => {
      const v = value(a);
      return v !== null && v >= b.from && (b.to === null || v < b.to);
    });
    return { label: b.label, answers: inBand.length, avgRating: avg1(inBand.map((a) => a.rating)) };
  });
}

/**
 * Everything the report says about one room, from its own answers. Pure:
 * the same answers always give the same insight.
 */
export function analyseRoom(input: { name: string; kind: string; answers: RoomAnswer[]; previous?: { answers: number; avgRating: number | null } }): RoomInsight {
  const { name, answers } = input;
  const n = answers.length;
  const ratings = answers.map((a) => a.rating);
  const avgRating = avg1(ratings);
  const distribution = [1, 2, 3, 4, 5].map((r) => ratings.filter((x) => x === r).length);

  // Praise and complaints per aspect: the room type's list first, then anything else seen.
  const keys: string[] = [...QMS_ROOM_TYPES[roomType(input.kind)].aspects];
  for (const a of answers) for (const k of [...a.praise, ...a.issues]) if (!keys.includes(k)) keys.push(k);
  const aspects: AspectScore[] = keys.map((key) => ({
    key,
    label: aspectName(key),
    praised: answers.filter((a) => a.praise.includes(key)).length,
    complained: answers.filter((a) => a.issues.includes(key)).length,
  }));

  const named = (count: number) => count >= QMS_MIN_ASPECT_MENTIONS && n > 0 && count / n >= QMS_MIN_ASPECT_SHARE;
  const strengths: AspectFinding[] = aspects
    .filter((a) => named(a.praised) && a.praised > a.complained)
    .sort((a, b) => b.praised - a.praised)
    .slice(0, 3)
    .map((a) => ({ key: a.key, label: a.label, count: a.praised, share: pct(a.praised, n) }));

  const toImprove: ImproveItem[] = aspects
    .filter((a) => named(a.complained))
    .map((a) => {
      const withIt = answers.filter((x) => x.issues.includes(a.key)).map((x) => x.rating);
      const without = answers.filter((x) => !x.issues.includes(a.key)).map((x) => x.rating);
      const comparable = withIt.length >= QMS_MIN_ASPECT_MENTIONS && without.length >= QMS_MIN_ASPECT_MENTIONS;
      return {
        key: a.key,
        label: a.label,
        count: a.complained,
        share: pct(a.complained, n),
        suggestion: QMS_ASPECTS[a.key as QmsAspect]?.suggestion ?? '',
        ratingWith: comparable ? avg1(withIt) : null,
        ratingWithout: comparable ? avg1(without) : null,
      };
    })
    // Biggest effect first: how often it comes up, times how much it pulls the rating down.
    .sort((a, b) => impact(b) - impact(a))
    .slice(0, 3);

  const waitBands = bands(answers, (a) => a.wait, QMS_WAIT_BANDS);
  const serviceBands = bands(answers, (a) => a.service, QMS_SERVICE_BANDS);
  const prev = input.previous ?? { answers: 0, avgRating: null };

  const findings: string[] = [];
  if (avgRating !== null && prev.avgRating !== null && n >= QMS_MIN_GROUP_ANSWERS && prev.answers >= QMS_MIN_GROUP_ANSWERS) {
    const change = round1(avgRating - prev.avgRating);
    if (Math.abs(change) >= 0.3) findings.push(`${name} is ${change > 0 ? 'up' : 'down'} from ${prev.avgRating} to ${avgRating} compared with the period before.`);
  }
  findings.push(...waitFindings(name, waitBands));
  const goodService = serviceBands.filter((b) => b.answers >= QMS_MIN_GROUP_ANSWERS && b.avgRating !== null);
  if (goodService.length >= 2) {
    const lo = goodService.reduce((a, b) => (b.avgRating! < a.avgRating! ? b : a));
    const hi = goodService.reduce((a, b) => (b.avgRating! > a.avgRating! ? b : a));
    if (hi.avgRating! - lo.avgRating! >= 0.8) findings.push(`Patients who spent ${lo.label} at ${name} rate it ${lo.avgRating}; ${hi.label}: ${hi.avgRating}.`);
  }
  if (avgRating !== null && avgRating >= QMS_RATING_LINE) {
    const byHour = new Map<number, number[]>();
    for (const a of answers) if (a.hour !== null) byHour.set(a.hour, [...(byHour.get(a.hour) ?? []), a.rating]);
    for (const [h, rs] of [...byHour.entries()].sort((a, b) => a[0] - b[0])) {
      if (rs.length >= QMS_MIN_GROUP_ANSWERS && avg(rs)! < QMS_RATING_LINE) findings.push(`${name} ratings fall to ${avg1(rs)} for patients who arrived between ${hourLabel(h)} and ${hourLabel(h + 1)}.`);
    }
  }
  const driver = toImprove.find((t) => t.ratingWith !== null && t.ratingWithout !== null && t.ratingWithout - t.ratingWith >= 0.5);
  if (driver) findings.push(`When patients mention ${lowerFirst(driver.label)} at ${name}, they rate it ${driver.ratingWith} instead of ${driver.ratingWithout}.`);
  if (!findings.length && n < QMS_MIN_GROUP_ANSWERS) findings.push(`Not enough feedback yet for ${name} (${n} so far; statements need ${QMS_MIN_GROUP_ANSWERS}).`);

  return {
    answers: n,
    avgRating,
    previousAnswers: prev.answers,
    previousAvgRating: prev.avgRating,
    distribution,
    lowShare: pct(ratings.filter((r) => r <= QMS_LOW_RATING_MAX).length, n),
    topShare: pct(ratings.filter((r) => r === 5).length, n),
    aspects,
    strengths,
    toImprove,
    waitBands,
    serviceBands,
    findings,
  };
}

function impact(t: ImproveItem): number {
  const drop = t.ratingWith !== null && t.ratingWithout !== null ? Math.max(t.ratingWithout - t.ratingWith, 0.1) : 1;
  return t.count * drop;
}

/** How a room's rating moves with the measured wait. */
function waitFindings(name: string, waitBands: BandScore[]): string[] {
  const enough = waitBands.filter((b) => b.answers >= QMS_MIN_GROUP_ANSWERS && b.avgRating !== null);
  const firstGood = enough.findIndex((b) => b.avgRating! >= QMS_RATING_LINE);
  const firstBadAfter = firstGood === -1 ? -1 : enough.findIndex((b, i) => i > firstGood && b.avgRating! < QMS_RATING_LINE);
  if (firstBadAfter !== -1) {
    const from = QMS_WAIT_BANDS.find((b) => b.label === enough[firstBadAfter]!.label)!.from;
    return [`${name} ratings fall below ${QMS_RATING_LINE} once the wait passes ${from} minutes (${enough[firstBadAfter]!.avgRating} for ${enough[firstBadAfter]!.label}).`];
  }
  if (enough.length >= 2 && enough.every((b) => b.avgRating! < QMS_RATING_LINE)) return [`${name} ratings are below ${QMS_RATING_LINE} whatever the wait, so the wait is not the main reason.`];
  return [];
}

/* --------------------------------------------------------- whole clinic */

export interface Nps {
  answers: number;
  promoters: number;
  passives: number;
  detractors: number;
  /** % promoters (9-10) minus % detractors (0-6): -100 to 100. */
  score: number;
}

export function npsOf(scores: number[]): Nps | null {
  if (!scores.length) return null;
  const promoters = scores.filter((s) => s >= 9).length;
  const detractors = scores.filter((s) => s <= 6).length;
  return { answers: scores.length, promoters, passives: scores.length - promoters - detractors, detractors, score: pct(promoters, scores.length) - pct(detractors, scores.length) };
}

export interface PointReport extends RoomInsight {
  servicePointId: string;
  name: string;
  kind: string;
  served: number;
  noShows: number;
  avgWaitMinutes: number | null;
  medianWaitMinutes: number | null;
  avgServiceMinutes: number | null;
  /** Same as answers (kept for older screens). */
  ratings: number;
}

export interface Priority {
  room: string;
  servicePointId: string;
  label: string;
  count: number;
  share: number;
  suggestion: string;
  ratingWith: number | null;
  ratingWithout: number | null;
}

export interface QmsReport {
  from: string;
  to: string;
  tickets: number;
  finished: number;
  noShows: number;
  cancelled: number;
  /** Checked in from home: how many, how many arrived, how many never came in time. */
  remote: { joined: number; arrived: number; notArrived: number } | null;
  feedbackCount: number;
  feedbackRate: number | null;
  /** The whole visit, 1-5. */
  avgRating: number | null;
  previousAvgRating: number | null;
  gotHelp: { answers: number; yes: number; partly: number; no: number } | null;
  nps: Nps | null;
  previousNps: number | null;
  /** Most common complaints across all rooms. */
  topReasons: { tag: string; label: string; count: number }[];
  /** What to work on first, across rooms. */
  priorities: Priority[];
  /** What patients praise most, across rooms. */
  keepDoing: { room: string; label: string; count: number; share: number }[];
  /** Clinic-wide statements. */
  findings: string[];
  busiest: { weekday: string; hour: string; tickets: number } | null;
  byHour: { hour: string; tickets: number }[];
  points: PointReport[];
}

type FeedbackRow = {
  ticketId: string;
  rating: number;
  tags: string[];
  gotHelp: string | null;
  recommend: number | null;
  rooms: { servicePointId: string; rating: number; praise: string[]; issues: string[] }[];
};

function feedbackIn(clinicId: string, start: Date, end: Date): Promise<FeedbackRow[]> {
  return prisma.qmsFeedback.findMany({
    where: { clinicId, ticket: { createdAt: { gte: start, lt: end } } },
    select: { ticketId: true, rating: true, tags: true, gotHelp: true, recommend: true, rooms: { select: { servicePointId: true, rating: true, praise: true, issues: true } } },
  });
}

/** Per room: its own ratings (or, for older answers with no room ratings, the visit's). */
function roomRatings(feedback: FeedbackRow[]): Map<string, { ticketId: string; rating: number; praise: string[]; issues: string[] }[]> {
  const byPoint = new Map<string, { ticketId: string; rating: number; praise: string[]; issues: string[] }[]>();
  for (const f of feedback) for (const r of f.rooms) byPoint.set(r.servicePointId, [...(byPoint.get(r.servicePointId) ?? []), { ticketId: f.ticketId, ...r }]);
  return byPoint;
}

/** Report for Kenyan days from..to (inclusive, YYYY-MM-DD), compared with the same number of days just before. */
export async function buildReport(clinicId: string, from: string, to: string): Promise<QmsReport> {
  const start = kenyaDayRange(from).start;
  const end = kenyaDayRange(to).end;
  const span = end.getTime() - start.getTime();
  const prevStart = new Date(start.getTime() - span);

  const [points, tickets, steps, feedback, previousFeedback] = await Promise.all([
    prisma.qmsServicePoint.findMany({ where: { clinicId }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
    prisma.qmsTicket.findMany({ where: { clinicId, createdAt: { gte: start, lt: end } }, select: { id: true, status: true, createdAt: true, source: true, arrivedAt: true } }),
    prisma.qmsTicketStep.findMany({ where: { clinicId, joinedAt: { gte: start, lt: end } } }),
    feedbackIn(clinicId, start, end),
    feedbackIn(clinicId, prevStart, start),
  ]);

  const visitByTicket = new Map(feedback.map((f) => [f.ticketId, f]));
  const legacyTickets = new Set(feedback.filter((f) => !f.rooms.length).map((f) => f.ticketId));
  const rooms = roomRatings(feedback);
  const previousRooms = roomRatings(previousFeedback);
  const stepsByPoint = new Map<string, typeof steps>();
  for (const s of steps) stepsByPoint.set(s.servicePointId, [...(stepsByPoint.get(s.servicePointId) ?? []), s]);

  const pointReports: PointReport[] = [];
  for (const p of points) {
    const ps = stepsByPoint.get(p.id) ?? [];
    const answersHere = rooms.get(p.id) ?? [];
    if (!ps.length && !answersHere.length && !p.isActive) continue;
    const called = ps.filter((s) => s.calledAt);
    const waits = called.map((s) => minutes(s.joinedAt, s.calledAt!));
    const serviceOf = (s: (typeof steps)[number]) => (s.calledAt && s.endedAt && (s.outcome === 'DONE' || s.outcome === 'SENT_ON') ? minutes(s.calledAt, s.endedAt) : null);
    const services = called.map(serviceOf).filter((x): x is number => x !== null);

    // What the queue measured for each ticket at this room (its first call here).
    const measured = new Map<string, { wait: number; service: number | null; hour: number }>();
    for (const s of called) if (!measured.has(s.ticketId)) measured.set(s.ticketId, { wait: minutes(s.joinedAt, s.calledAt!), service: serviceOf(s), hour: kenyaHour(s.joinedAt) });

    const answers: RoomAnswer[] = answersHere.map((r) => {
      const m = measured.get(r.ticketId);
      return { rating: r.rating, praise: r.praise, issues: r.issues, wait: m?.wait ?? null, service: m?.service ?? null, hour: m?.hour ?? null };
    });
    // Older answers had one rating for the whole visit: count it for each room the patient went through.
    for (const [ticketId, m] of measured) if (legacyTickets.has(ticketId)) answers.push({ rating: visitByTicket.get(ticketId)!.rating, praise: [], issues: [], ...m });

    const prevAnswers = previousRooms.get(p.id) ?? [];
    const insight = analyseRoom({ name: p.name, kind: p.kind, answers, previous: { answers: prevAnswers.length, avgRating: avg1(prevAnswers.map((a) => a.rating)) } });
    pointReports.push({
      ...insight,
      servicePointId: p.id,
      name: p.name,
      kind: roomType(p.kind),
      served: called.length,
      noShows: ps.filter((s) => s.outcome === 'NO_SHOW').length,
      avgWaitMinutes: waits.length ? Math.round(avg(waits)!) : null,
      medianWaitMinutes: waits.length ? Math.round(median(waits)!) : null,
      avgServiceMinutes: services.length ? Math.round(avg(services)!) : null,
      ratings: insight.answers,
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

  const reasonCounts = new Map<string, number>();
  for (const f of feedback) {
    for (const t of f.tags) reasonCounts.set(t, (reasonCounts.get(t) ?? 0) + 1);
    for (const r of f.rooms) for (const i of r.issues) reasonCounts.set(i, (reasonCounts.get(i) ?? 0) + 1);
  }
  const finished = tickets.filter((t) => t.status === 'DONE').length;

  const helpAnswers = feedback.map((f) => f.gotHelp).filter((g): g is string => Boolean(g));
  const gotHelp = helpAnswers.length
    ? { answers: helpAnswers.length, yes: helpAnswers.filter((g) => g === 'YES').length, partly: helpAnswers.filter((g) => g === 'PARTLY').length, no: helpAnswers.filter((g) => g === 'NO').length }
    : null;
  const nps = npsOf(feedback.map((f) => f.recommend).filter((r): r is number => r !== null));
  const previousNps = npsOf(previousFeedback.map((f) => f.recommend).filter((r): r is number => r !== null));

  const priorities: Priority[] = pointReports
    .flatMap((p) => p.toImprove.map((t) => ({ room: p.name, servicePointId: p.servicePointId, ...t })))
    .sort((a, b) => impact(b) - impact(a))
    .slice(0, 5)
    .map(({ room, servicePointId, label, count, share, suggestion, ratingWith, ratingWithout }) => ({ room, servicePointId, label, count, share, suggestion, ratingWith, ratingWithout }));
  const keepDoing = pointReports
    .flatMap((p) => p.strengths.map((s) => ({ room: p.name, label: s.label, count: s.count, share: s.share })))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const findings: string[] = [];
  if (gotHelp && gotHelp.answers >= QMS_MIN_GROUP_ANSWERS) {
    const notFully = gotHelp.partly + gotHelp.no;
    if (pct(notFully, gotHelp.answers) >= 20) findings.push(`${pct(notFully, gotHelp.answers)}% of patients did not fully get the help they came for (${gotHelp.no} no, ${gotHelp.partly} partly).`);
  }
  // The room that makes or breaks the whole visit: the visit rating when it went badly vs well.
  let breaker: { name: string; whenLow: number; whenGood: number } | null = null;
  for (const p of pointReports) {
    const here = rooms.get(p.servicePointId) ?? [];
    const low = here.filter((r) => r.rating <= QMS_LOW_RATING_MAX).map((r) => visitByTicket.get(r.ticketId)!.rating);
    const good = here.filter((r) => r.rating >= 4).map((r) => visitByTicket.get(r.ticketId)!.rating);
    if (low.length < QMS_MIN_ASPECT_MENTIONS || good.length < QMS_MIN_ASPECT_MENTIONS) continue;
    const gap = avg(good)! - avg(low)!;
    if (gap >= 1 && (!breaker || gap > breaker.whenGood - breaker.whenLow)) breaker = { name: p.name, whenLow: avg1(low)!, whenGood: avg1(good)! };
  }
  if (breaker) findings.push(`${breaker.name} makes or breaks the visit: when it goes badly, patients rate the whole visit ${breaker.whenLow}; when it goes well, ${breaker.whenGood}.`);
  if (nps && nps.answers >= QMS_MIN_GROUP_ANSWERS && previousNps && previousNps.answers >= QMS_MIN_GROUP_ANSWERS && Math.abs(nps.score - previousNps.score) >= 10) {
    findings.push(`Would-recommend score ${nps.score > previousNps.score ? 'up' : 'down'} from ${previousNps.score} to ${nps.score}.`);
  }

  return {
    from,
    to,
    tickets: tickets.length,
    finished,
    noShows: tickets.filter((t) => t.status === 'NO_SHOW').length,
    cancelled: tickets.filter((t) => t.status === 'CANCELLED').length,
    remote: remoteCounts(tickets),
    feedbackCount: feedback.length,
    feedbackRate: finished ? Math.round((feedback.length / finished) * 100) : null,
    avgRating: avg1(feedback.map((f) => f.rating)),
    previousAvgRating: avg1(previousFeedback.map((f) => f.rating)),
    gotHelp,
    nps,
    previousNps: previousNps?.score ?? null,
    topReasons: [...reasonCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tag, count]) => ({ tag, label: aspectName(tag), count })),
    priorities,
    keepDoing,
    findings,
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-12-07" -> "7 Dec". */
export function shortDay(d: string): string {
  return `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
}

/** How a period is named in the summary: its heading and what it is compared with. */
export interface PeriodWords {
  heading: string;
  previous: string;
}

/** Words for a period from..to: a day, a Monday-Sunday week, a calendar month, or any dates. */
export function periodWords(from: string, to: string): PeriodWords {
  if (from === to) return { heading: `${shortDay(from)}`, previous: 'the day before' };
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  if (days === 7 && mondayOf(from) === from) return { heading: `Week of ${shortDay(from)}-${shortDay(to)}`, previous: 'last week' };
  if (from.slice(8) === '01' && from.slice(0, 7) === to.slice(0, 7) && addDays(to, 1).slice(8) === '01') {
    return { heading: `${MONTHS[Number(from.slice(5, 7)) - 1]} ${from.slice(0, 4)}`, previous: 'the month before' };
  }
  return { heading: `${shortDay(from)}-${shortDay(to)} ${to.slice(0, 4)}`, previous: `the ${days} days before` };
}

/** The short summary of a report (short enough for an SMS), compared with the same number of days before. */
export function summaryText(report: QmsReport): string {
  const words = periodWords(report.from, report.to);
  const parts: string[] = [`${words.heading}: ${report.tickets} patients, ${report.feedbackCount} gave feedback${report.feedbackRate !== null ? ` (${report.feedbackRate}%)` : ''}.`];
  if (report.avgRating !== null) {
    const prev = report.previousAvgRating;
    const trend = prev === null ? '' : prev < report.avgRating ? ` (${words.previous} ${prev}, up)` : prev > report.avgRating ? ` (${words.previous} ${prev}, down)` : ` (same as ${words.previous})`;
    parts.push(`Visit rating ${report.avgRating}${trend}.`);
  }
  if (report.nps) parts.push(`Would recommend: ${report.nps.score}${report.previousNps !== null ? ` (${words.previous} ${report.previousNps})` : ''}.`);
  const rated = report.points.filter((p) => p.avgRating !== null && p.answers >= 5);
  if (rated.length >= 2) {
    const best = [...rated].sort((a, b) => b.avgRating! - a.avgRating!)[0]!;
    const worst = [...rated].sort((a, b) => a.avgRating! - b.avgRating!)[0]!;
    parts.push(`Best: ${best.name} ${best.avgRating}. Lowest: ${worst.name} ${worst.avgRating}.`);
  }
  const first = report.priorities[0];
  if (first) parts.push(`Work on: ${first.room}, ${lowerFirst(first.label)} (${first.count} patients).`);
  const strength = report.keepDoing[0];
  if (strength) parts.push(`Praised: ${strength.room}, ${lowerFirst(strength.label)}.`);
  const slowest = report.points.filter((p) => p.avgWaitMinutes !== null).sort((a, b) => b.avgWaitMinutes! - a.avgWaitMinutes!)[0];
  if (slowest) parts.push(`Longest wait: ${slowest.name}, ${slowest.avgWaitMinutes} min.`);
  if (report.remote) parts.push(`From home: ${report.remote.joined}, ${report.remote.arrived} arrived.`);
  return parts.join(' ');
}

/**
 * The full analysis as plain text (for email): the summary, then what to
 * work on, what to keep doing, findings and each room. Numbers and fixed
 * advice only: never patients' comments (they can name people or patients).
 */
export function analysisText(report: QmsReport, clinicName: string): string {
  const words = periodWords(report.from, report.to);
  const lines: string[] = [`ACISI QMS analysis, ${clinicName}`, `${words.heading} (${report.from} to ${report.to}), compared with ${words.previous}.`, '', summaryText(report), ''];
  lines.push(`Patients: ${report.tickets}. Finished: ${report.finished}. Not here: ${report.noShows}. Cancelled: ${report.cancelled}.`);
  if (report.gotHelp) lines.push(`Got the help they came for: ${report.gotHelp.yes} yes, ${report.gotHelp.partly} partly, ${report.gotHelp.no} no.`);
  if (report.busiest) lines.push(`Busiest: ${report.busiest.weekday} ${report.busiest.hour} (${report.busiest.tickets} patients).`);
  if (report.priorities.length) {
    lines.push('', 'WORK ON FIRST');
    report.priorities.forEach((p, i) => lines.push(`${i + 1}. ${p.room}: ${p.label} (${p.count} patients, ${p.share}%). ${p.suggestion}`));
  }
  if (report.keepDoing.length) {
    lines.push('', 'KEEP DOING');
    report.keepDoing.forEach((k, i) => lines.push(`${i + 1}. ${k.room}: ${k.label} (${k.count} patients).`));
  }
  if (report.findings.length) {
    lines.push('', 'FINDINGS');
    for (const f of report.findings) lines.push(`- ${f}`);
  }
  if (report.points.length) {
    lines.push('', 'ROOMS');
    for (const p of report.points) {
      const bits = [`served ${p.served}`];
      if (p.avgWaitMinutes !== null) bits.push(`average wait ${p.avgWaitMinutes} min`);
      if (p.avgServiceMinutes !== null) bits.push(`time with staff ${p.avgServiceMinutes} min`);
      if (p.avgRating !== null) bits.push(`rating ${p.avgRating} from ${p.answers} answers${p.previousAvgRating !== null ? ` (before: ${p.previousAvgRating})` : ''}`);
      lines.push(`${p.name}: ${bits.join(', ')}.`);
      for (const f of p.findings) lines.push(`  - ${f}`);
    }
  }
  lines.push('', 'Patients\' comments are not in this email: read them in the console, Queue reports, Feedback.');
  return lines.join('\n');
}

/** The weekly summary for the week starting weekStart (a Monday), compared with the week before. Short enough for an SMS. */
export async function weeklySummary(clinicId: string, weekStart: string): Promise<WeeklySummary> {
  const weekEnd = addDays(weekStart, 6);
  const report = await buildReport(clinicId, weekStart, weekEnd);
  return { weekStart, weekEnd, text: summaryText(report), report, previousAvgRating: report.previousAvgRating };
}
