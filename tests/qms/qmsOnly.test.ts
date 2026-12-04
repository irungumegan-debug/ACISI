/**
 * ACISI QMS: a queue-only client (Clinic.qmsOnly) uses ACISI logins but must
 * never reach the clinical system: every route outside auth, legal, clinic
 * settings and the queue is refused before any data is read.
 */
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('../../src/config/redis', () => require('../helpers/fakeRedis').fakeRedisModule());
jest.mock('../../src/dashboard/session', () => ({ ...jest.requireActual('../../src/dashboard/session'), loadDashboardSession: jest.fn() }));
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/db/prisma', () => {
  const model = new Proxy({}, { get: (_t, method: string) => jest.fn(async () => (method === 'findMany' || method === 'groupBy' ? [] : method === 'count' ? 0 : null)) });
  return { prisma: new Proxy({}, { get: (_t, name: string) => (name === '$transaction' ? jest.fn(async () => []) : model) }) };
});

import { loadDashboardSession, SESSION_COOKIE_NAME } from '../../src/dashboard/session';
import { dashboardRouter } from '../../src/dashboard/router';

const ADMIN = { staffId: 's-1', staffCode: 'ACI-STF-Q001', staffName: 'Queue Admin', role: 'ADMIN', clinicId: 'clinic-q', clinicName: 'Hospital', qmsOnly: true };

function call(method: 'get' | 'post', path: string) {
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  a.use('/api/staff', dashboardRouter);
  const r = request(a)[method](`/api/staff${path}`).set('Cookie', `${SESSION_COOKIE_NAME}=t`);
  return method === 'get' ? r : r.send({});
}

beforeEach(() => (loadDashboardSession as jest.Mock).mockResolvedValue(ADMIN));

const CLINICAL: ['get' | 'post', string][] = [
  ['get', '/patients'],
  ['get', '/patients/p-1'],
  ['get', '/checkins/today'],
  ['post', '/walk-in'],
  ['get', '/doctor/queue'],
  ['get', '/lab/queue'],
  ['get', '/billing/visits/enc-1'],
  ['get', '/appointments'],
  ['get', '/surveillance/cases'],
  ['get', '/billing/reports/daily'],
  ['get', '/hie/status'],
];

describe('a queue-only clinic', () => {
  it.each(CLINICAL)('is refused on %s %s', async (method, path) => {
    const res = await call(method, path);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('QMS_ONLY');
  });

  it('reaches the queue API (refused only because the mocked clinic has no queue switched on)', async () => {
    const res = await call('get', '/qms/board');
    expect(res.status).toBe(404);
    expect(res.body.code).toBeUndefined();
  });

  it('a normal clinic session is not gated', async () => {
    (loadDashboardSession as jest.Mock).mockResolvedValue({ ...ADMIN, qmsOnly: false });
    const res = await call('get', '/patients');
    expect(res.body.code).not.toBe('QMS_ONLY');
  });
});
