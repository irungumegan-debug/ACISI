import { prisma } from '../db/prisma';
import { redis } from '../config/redis';

/**
 * Deep health check for the outside uptime monitor (deploy/monitor/):
 * /healthz only says the app answers; /readyz also checks that the database
 * and Redis answer and that the once-a-minute queue job (QMS call reminders,
 * "nearly next" SMS, queue alerts) has run recently. Only names and ok/fail
 * are returned: never an error message, host or setting.
 */

export const QUEUE_SWEEP_HEARTBEAT_KEY = 'health:queue-sweep';
/** The sweep runs every minute; older than this means the job worker is stuck. */
export const QUEUE_SWEEP_STALE_MS = 5 * 60_000;
/** Right after a restart the first sweep hasn't run yet: no complaint for this long. */
export const STARTUP_GRACE_MS = 3 * 60_000;
const CHECK_TIMEOUT_MS = 3_000;

export type CheckResult = 'ok' | 'fail';
export interface Readiness {
  ok: boolean;
  checks: { database: CheckResult; redis: CheckResult; queueJobs: CheckResult };
}

const startedAt = Date.now();

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS).unref())]);
}

/** Called by the queue-alerts worker after each successful sweep. */
export async function recordQueueSweep(now: number = Date.now()): Promise<void> {
  await redis.set(QUEUE_SWEEP_HEARTBEAT_KEY, String(now), 'EX', 24 * 3600);
}

export async function checkReadiness(now: number = Date.now(), appStartedAt: number = startedAt): Promise<Readiness> {
  const database: CheckResult = await withTimeout(prisma.$queryRaw`SELECT 1`).then(
    () => 'ok' as const,
    () => 'fail' as const,
  );
  let redisCheck: CheckResult = 'fail';
  let lastSweep: number | null = null;
  try {
    const [pong, beat] = await withTimeout(Promise.all([redis.ping(), redis.get(QUEUE_SWEEP_HEARTBEAT_KEY)]));
    if (pong === 'PONG') redisCheck = 'ok';
    const n = beat === null ? NaN : Number(beat);
    lastSweep = Number.isFinite(n) ? n : null;
  } catch {
    redisCheck = 'fail';
  }
  let queueJobs: CheckResult;
  if (redisCheck === 'fail') queueJobs = 'fail';
  else if (lastSweep !== null && now - lastSweep <= QUEUE_SWEEP_STALE_MS) queueJobs = 'ok';
  else queueJobs = now - appStartedAt < STARTUP_GRACE_MS ? 'ok' : 'fail';
  const checks = { database, redis: redisCheck, queueJobs };
  return { ok: Object.values(checks).every((c) => c === 'ok'), checks };
}
