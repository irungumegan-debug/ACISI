import type { Request, Response } from 'express';

jest.mock('../../src/config/redis', () => ({ redis: {} }));

import { deviceId, overQmsLimit, QMS_DEVICE_COOKIE } from '../../src/qms/publicLimits';

/** In-memory stand-in for Redis INCR/EXPIRE. */
function fakeCounter() {
  const counts = new Map<string, number>();
  return {
    counts,
    incr: async (key: string) => {
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return n;
    },
    expire: async () => 1,
  };
}

/** A phone: keeps the device cookie the server sets, like a browser. */
function phone(ip: string) {
  const jar: Record<string, string> = {};
  return () => {
    const req = { ip, secure: true, cookies: { ...jar } } as unknown as Request;
    const res = {
      cookie: (name: string, value: string) => {
        jar[name] = value;
      },
    } as unknown as Response;
    return { req, res };
  };
}

describe('ACISI QMS public limits: per phone, not per Wi-Fi (B7)', () => {
  it('50 phones on one Wi-Fi each get a ticket (was 5 of 50 before the fix)', async () => {
    const counter = fakeCounter();
    let refused = 0;
    for (let i = 0; i < 50; i++) {
      const { req, res } = phone('41.90.1.1')();
      if (await overQmsLimit('join', req, res, 5, 300, counter)) refused++;
    }
    expect(refused).toBe(0);
  });

  it('one phone is still limited to 5 tickets in the window', async () => {
    const counter = fakeCounter();
    const visit = phone('41.90.1.1');
    const results: boolean[] = [];
    for (let i = 0; i < 7; i++) {
      const { req, res } = visit();
      results.push(await overQmsLimit('join', req, res, 5, 300, counter));
    }
    expect(results).toEqual([false, false, false, false, false, true, true]);
  });

  it('the per-network backstop still stops someone clearing cookies', async () => {
    const counter = fakeCounter();
    let refused = 0;
    for (let i = 0; i < 310; i++) {
      const { req, res } = phone('41.90.1.1')();
      if (await overQmsLimit('join', req, res, 5, 300, counter)) refused++;
    }
    expect(refused).toBe(10);
  });

  it('the device cookie is random, httpOnly, scoped to /api/qms, and kept when valid', () => {
    const set: { name: string; value: string; opts: Record<string, unknown> }[] = [];
    const res = { cookie: (name: string, value: string, opts: Record<string, unknown>) => set.push({ name, value, opts }) } as unknown as Response;
    const id = deviceId({ cookies: {}, secure: true } as unknown as Request, res);
    expect(id).toMatch(/^[a-f0-9]{32}$/);
    expect(set[0]).toMatchObject({ name: QMS_DEVICE_COOKIE, value: id, opts: { httpOnly: true, secure: true, path: '/api/qms' } });
    expect(deviceId({ cookies: { [QMS_DEVICE_COOKIE]: id } } as unknown as Request, res)).toBe(id);
    expect(set).toHaveLength(1);
    // A forged value is replaced, not trusted.
    expect(deviceId({ cookies: { [QMS_DEVICE_COOKIE]: 'x; evil' }, secure: true } as unknown as Request, res)).not.toBe('x; evil');
  });
});
