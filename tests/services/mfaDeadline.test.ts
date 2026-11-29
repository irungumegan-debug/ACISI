/** Multi-factor deadline (owner, 29 Nov 2026; pen test PT-03): 14 days, then only Settings → Multi-factor login. */
process.env.STAFF_MFA_ENABLED = 'true';
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('../../src/config/redis', () => require('../helpers/fakeRedis').fakeRedisModule());
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/db/prisma', () => ({ prisma: { staff: { findUnique: jest.fn() } } }));
jest.mock('../../src/dashboard/session', () => ({
  ...jest.requireActual('../../src/dashboard/session'),
  loadDashboardSession: jest.fn(),
}));

import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { prisma } from '../../src/db/prisma';
import { loadDashboardSession, SESSION_COOKIE_NAME } from '../../src/dashboard/session';
import { requireStaffSession } from '../../src/dashboard/auth';
import { mfaSetupDueAt, mfaSetupOverdue } from '../../src/services/staffMfaService';

const findStaff = prisma.staff.findUnique as unknown as jest.Mock;
const OLD = new Date('2026-11-01T08:00:00Z');
const AFTER_DEADLINE = new Date('2026-12-20T08:00:00Z');

describe('mfaSetupDueAt', () => {
  it('older accounts: 14 days from 1 Dec 2026 (Kenya time)', () => {
    expect(mfaSetupDueAt(OLD).toISOString()).toBe('2026-12-14T21:00:00.000Z');
  });
  it('new accounts: 14 days from sign-up', () => {
    expect(mfaSetupDueAt(new Date('2027-01-05T09:00:00Z')).toISOString()).toBe('2027-01-19T09:00:00.000Z');
  });
});

describe('mfaSetupOverdue', () => {
  beforeEach(() => findStaff.mockReset());
  it('never for front desk, clinicians or lab', async () => {
    for (const role of ['RECEPTIONIST', 'CLINICIAN', 'LAB_TECHNICIAN']) expect(await mfaSetupOverdue('s', role, AFTER_DEADLINE)).toBe(false);
    expect(findStaff).not.toHaveBeenCalled();
  });
  it('not before the first possible deadline (no database lookup)', async () => {
    expect(await mfaSetupOverdue('s', 'DOCTOR', new Date('2026-12-10T08:00:00Z'))).toBe(false);
    expect(findStaff).not.toHaveBeenCalled();
  });
  it('a doctor or admin past the deadline without an app', async () => {
    findStaff.mockResolvedValue({ createdAt: OLD, totpEnabledAt: null });
    expect(await mfaSetupOverdue('s', 'DOCTOR', AFTER_DEADLINE)).toBe(true);
    expect(await mfaSetupOverdue('s', 'ADMIN', AFTER_DEADLINE)).toBe(true);
  });
  it('not once the app is set up', async () => {
    findStaff.mockResolvedValue({ createdAt: OLD, totpEnabledAt: new Date('2026-12-02T08:00:00Z') });
    expect(await mfaSetupOverdue('s', 'DOCTOR', AFTER_DEADLINE)).toBe(false);
  });
  it('not for a new account still inside its 14 days', async () => {
    findStaff.mockResolvedValue({ createdAt: new Date('2026-12-15T08:00:00Z'), totpEnabledAt: null });
    expect(await mfaSetupOverdue('s', 'DOCTOR', AFTER_DEADLINE)).toBe(false);
  });
});

describe('the console after the deadline', () => {
  function app() {
    const a = express();
    a.use(cookieParser());
    a.use('/api/staff/patients', requireStaffSession, (_req, res) => res.json({ ok: true }));
    a.use('/api/staff/auth', requireStaffSession, (_req, res) => res.json({ ok: true }));
    return a;
  }
  const as = (r: request.Test) => r.set('Cookie', `${SESSION_COOKIE_NAME}=tok`);
  beforeEach(() => {
    jest.useFakeTimers({ now: AFTER_DEADLINE, doNotFake: ['nextTick', 'setImmediate'] });
    (loadDashboardSession as jest.Mock).mockResolvedValue({ staffId: 'doc-1', role: 'DOCTOR', clinicId: 'c-1' });
  });
  afterEach(() => jest.useRealTimers());

  it('overdue: everything except login and Settings → Multi-factor login is refused', async () => {
    findStaff.mockResolvedValue({ createdAt: OLD, totpEnabledAt: null });
    const res = await as(request(app()).get('/api/staff/patients')).expect(403);
    expect(res.body.code).toBe('MFA_SETUP_REQUIRED');
    await as(request(app()).get('/api/staff/auth/mfa')).expect(200);
  });
  it('set up: the console works again', async () => {
    findStaff.mockResolvedValue({ createdAt: OLD, totpEnabledAt: new Date('2026-12-21T08:00:00Z') });
    await as(request(app()).get('/api/staff/patients')).expect(200);
  });
  it('front desk is never affected', async () => {
    (loadDashboardSession as jest.Mock).mockResolvedValue({ staffId: 'r-1', role: 'RECEPTIONIST', clinicId: 'c-1' });
    await as(request(app()).get('/api/staff/patients')).expect(200);
  });
});
