/** /readyz for the uptime monitor: database, Redis and the once-a-minute queue job. */
const queryRaw = jest.fn();
jest.mock('../../src/db/prisma', () => ({ prisma: { $queryRaw: (...a: unknown[]) => queryRaw(...a) } }));
const ping = jest.fn();
const get = jest.fn();
const set = jest.fn();
jest.mock('../../src/config/redis', () => ({ redis: { ping: () => ping(), get: (k: string) => get(k), set: (...a: unknown[]) => set(...a) } }));

import { checkReadiness, recordQueueSweep, QUEUE_SWEEP_HEARTBEAT_KEY, QUEUE_SWEEP_STALE_MS, STARTUP_GRACE_MS } from '../../src/health/readiness';

const NOW = 1_800_000_000_000;
const LONG_AGO = NOW - 60 * 60_000;

beforeEach(() => {
  queryRaw.mockReset().mockResolvedValue([{ '?column?': 1 }]);
  ping.mockReset().mockResolvedValue('PONG');
  get.mockReset().mockResolvedValue(String(NOW - 30_000));
  set.mockReset().mockResolvedValue('OK');
});

describe('checkReadiness', () => {
  it('is ok when the database, Redis and a recent queue sweep all answer', async () => {
    await expect(checkReadiness(NOW, LONG_AGO)).resolves.toEqual({ ok: true, checks: { database: 'ok', redis: 'ok', queueJobs: 'ok' } });
  });

  it('fails when the database does not answer', async () => {
    queryRaw.mockRejectedValue(new Error('connection refused'));
    const r = await checkReadiness(NOW, LONG_AGO);
    expect(r.ok).toBe(false);
    expect(r.checks.database).toBe('fail');
  });

  it('fails Redis and the queue job when Redis does not answer', async () => {
    ping.mockRejectedValue(new Error('down'));
    const r = await checkReadiness(NOW, LONG_AGO);
    expect(r.checks).toEqual({ database: 'ok', redis: 'fail', queueJobs: 'fail' });
  });

  it('fails the queue job when the last sweep is older than 5 minutes', async () => {
    get.mockResolvedValue(String(NOW - QUEUE_SWEEP_STALE_MS - 1));
    const r = await checkReadiness(NOW, LONG_AGO);
    expect(r.checks.queueJobs).toBe('fail');
  });

  it('gives a fresh start a short grace before the first sweep, then fails', async () => {
    get.mockResolvedValue(null);
    expect((await checkReadiness(NOW, NOW - 30_000)).checks.queueJobs).toBe('ok');
    expect((await checkReadiness(NOW, NOW - STARTUP_GRACE_MS - 1)).checks.queueJobs).toBe('fail');
  });

  it('records the heartbeat with an expiry', async () => {
    await recordQueueSweep(NOW);
    expect(set).toHaveBeenCalledWith(QUEUE_SWEEP_HEARTBEAT_KEY, String(NOW), 'EX', 86400);
  });
});
