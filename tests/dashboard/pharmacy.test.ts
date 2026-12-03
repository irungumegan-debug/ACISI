/**
 * The Pharmacist role sees only pharmacy work, exactly like the lab technician
 * (tests/dashboard/lab.test.ts): every front-desk, doctor and admin route refuses
 * it, and only pharmacists can open the pharmacy queue.
 */
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('../../src/config/redis', () => require('../helpers/fakeRedis').fakeRedisModule());
jest.mock('../../src/dashboard/session', () => ({ ...jest.requireActual('../../src/dashboard/session'), loadDashboardSession: jest.fn() }));
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/services/departmentService', () => ({
  ...jest.requireActual('../../src/services/departmentService'),
  getDoctorDepartmentIds: jest.fn(async () => []),
}));
// Any database call answers "nothing found": the role checks must refuse before any data is read.
jest.mock('../../src/db/prisma', () => {
  const model = new Proxy({}, { get: (_t, method: string) => jest.fn(async () => (method === 'findMany' || method === 'groupBy' ? [] : method === 'count' ? 0 : null)) });
  return { prisma: new Proxy({}, { get: (_t, name: string) => (name === '$transaction' ? jest.fn(async () => []) : model) }) };
});

import { loadDashboardSession, SESSION_COOKIE_NAME } from '../../src/dashboard/session';
import { dashboardRouter } from '../../src/dashboard/router';

const PHARM = { staffId: 'ph-1', staffCode: 'ACI-STF-PH01', staffName: 'Pharm One', role: 'PHARMACIST', clinicId: 'clinic-1', clinicName: 'Sunrise' };

function app() {
  const a = express();
  a.use(express.json());
  a.use(cookieParser());
  a.use('/api/staff', dashboardRouter);
  return a;
}

function call(method: 'get' | 'post' | 'put' | 'patch', path: string) {
  const r = request(app())[method](`/api/staff${path}`).set('Cookie', `${SESSION_COOKIE_NAME}=t`);
  return method === 'get' ? r : r.send({});
}

beforeEach(() => (loadDashboardSession as jest.Mock).mockResolvedValue(PHARM));

const FRONT_DESK_DOCTOR_AND_ADMIN_ROUTES: ['get' | 'post' | 'put' | 'patch', string][] = [
  ['get', '/checkins/today'],
  ['post', '/checkins/ci-1/confirm-payment'],
  ['post', '/checkins/ci-1/checkout'],
  ['get', '/checkins/ci-1/doctor-options'],
  ['post', '/checkins/ci-1/doctor'],
  ['get', '/walk-in/lookup'],
  ['post', '/walk-in'],
  ['get', '/billing/visits/enc-1'],
  ['put', '/billing/visits/enc-1/bill'],
  ['get', '/appointments'],
  ['get', '/phone-verification/pending-signups'],
  ['patch', '/patients/p-1/sms-preference'],
  ['patch', '/patients/p-1/details'],
  ['get', '/patients/p-1/visits/enc-1/record'],
  ['post', '/patients/p-1/record-requests'],
  ['get', '/doctor/queue'],
  ['get', '/doctor/lab-tests'],
  ['post', '/doctor/encounters/enc-1/lab-orders'],
  ['post', '/doctor/encounters/enc-1/consult'],
  ['get', '/clinic/staff'],
  ['get', '/lab-tests'],
  ['post', '/lab-tests'],
  ['get', '/lab/queue'],
  ['post', '/lab/orders/o-1/complete'],
  ['get', '/pharmacy-setting'],
  ['put', '/pharmacy-setting'],
  ['get', '/prescriptions/encounters/enc-1/pharmacy'],
  ['post', '/prescriptions/encounters/enc-1/send-to-pharmacy'],
  ['post', '/dispensing/encounters/enc-1/items/rx-1'],
];

describe('a pharmacist', () => {
  it.each(FRONT_DESK_DOCTOR_AND_ADMIN_ROUTES)('is refused on %s %s', async (method, path) => {
    expect((await call(method, path)).status).toBe(403);
  });

  it('finds no patients through patient search or the patient page', async () => {
    expect((await call('get', '/patients?q=Jane')).body).toEqual({ patients: [] });
    expect((await call('get', '/patients/p-1')).status).toBe(404);
    expect((await call('get', '/files/patient/p-1')).status).toBe(404);
  });

  it('can open the pharmacy queue, and verify a reference (own clinic: none found here)', async () => {
    const res = await call('get', '/pharmacy/queue');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ waiting: [], done: [] });
    expect((await call('get', '/prescriptions/verify?ref=RX-ABCD-EFGH')).status).toBe(404);
  });
});

describe('other roles', () => {
  it.each(['RECEPTIONIST', 'CLINICIAN', 'ADMIN', 'DOCTOR', 'LAB_TECHNICIAN'])('%s is refused on the pharmacy queue', async (role) => {
    (loadDashboardSession as jest.Mock).mockResolvedValue({ ...PHARM, role });
    expect((await call('get', '/pharmacy/queue')).status).toBe(403);
    expect((await call('get', '/pharmacy/orders/po-1')).status).toBe(403);
    expect((await call('post', '/pharmacy/orders/po-1/complete')).status).toBe(403);
  });

  it.each(['DOCTOR', 'LAB_TECHNICIAN'])('%s cannot send to the pharmacy, verify, or download a prescription', async (role) => {
    (loadDashboardSession as jest.Mock).mockResolvedValue({ ...PHARM, role });
    expect((await call('post', '/prescriptions/encounters/enc-1/send-to-pharmacy')).status).toBe(403);
    expect((await call('get', '/prescriptions/verify?ref=RX-ABCD-EFGH')).status).toBe(403);
    expect((await call('get', '/prescriptions/encounters/enc-1/pdf')).status).toBe(403);
  });

  it('only a clinic admin turns the pharmacy on or off', async () => {
    (loadDashboardSession as jest.Mock).mockResolvedValue({ ...PHARM, role: 'RECEPTIONIST' });
    expect((await call('put', '/pharmacy-setting')).status).toBe(403);
  });

  it("front desk: another clinic's visit is not found (looked up with the clinic)", async () => {
    (loadDashboardSession as jest.Mock).mockResolvedValue({ ...PHARM, role: 'RECEPTIONIST' });
    expect((await call('get', '/prescriptions/encounters/enc-other/pdf')).status).toBe(404);
    expect((await call('post', '/prescriptions/encounters/enc-other/send-to-pharmacy')).status).toBe(409); // this clinic has no pharmacy switched on
  });
});
