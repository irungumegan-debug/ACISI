/** /api/staff/auth/sso/*: the login routes around single sign-on (the provider step is mocked here; see sso.test.ts). */
process.env.STAFF_MFA_ENABLED = 'true';
process.env.SSO_ENABLED = 'true';
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('../../../src/config/redis', () => require('../../helpers/fakeRedis').fakeRedisModule());
jest.mock('../../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../../src/db/prisma', () => ({ prisma: { staff: { update: jest.fn() } } }));
jest.mock('../../../src/services/sessionRevocation', () => ({ isSessionRevoked: jest.fn(async () => false), revokeSessionsFor: jest.fn() }));
const startSso = jest.fn();
const finishSso = jest.fn();
jest.mock('../../../src/dashboard/sso/ssoService', () => ({
  ...jest.requireActual('../../../src/dashboard/sso/ssoService'),
  startSso: (...a: unknown[]) => startSso(...a),
  finishSso: (...a: unknown[]) => finishSso(...a),
  auditSsoRefused: jest.fn(async () => undefined),
}));

import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { resetFakeRedis } from '../../helpers/fakeRedis';
import { recordAuditEvent } from '../../../src/services/auditService';
import { authRouter } from '../../../src/dashboard/auth';
import { SESSION_COOKIE_NAME } from '../../../src/dashboard/session';
import { SSO_STATE_COOKIE, SsoError } from '../../../src/dashboard/sso/ssoService';

const NURSE = { id: 'n-1', staffCode: 'ACI-STF-NUR1', name: 'Nurse N', role: 'CLINICIAN', phoneNumber: '+254712345678', clinicId: 'c-1', departmentId: null, totpSecret: null, clinic: { name: 'SUMC', qmsOnly: true, qmsEnabled: true } };
const ADMIN = { ...NURSE, id: 'a-1', staffCode: 'ACI-STF-ADM1', role: 'ADMIN', totpSecret: 'JBSWY3DPEHPK3PXP' };

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/staff/auth', authRouter);

beforeEach(() => {
  resetFakeRedis();
  jest.clearAllMocks();
});

it('says whether the login page should offer work-account sign-in', async () => {
  expect((await request(app).get('/api/staff/auth/sso/available')).body).toEqual({ available: true });
});

it('start: answers the sign-in address and sets a short-lived state cookie for the callback only', async () => {
  startSso.mockResolvedValue({ url: 'https://login.microsoftonline.com/x/oauth2/v2.0/authorize?state=abc', state: 'abc' });
  const res = await request(app).post('/api/staff/auth/sso/start').send({ email: 'jane@hospital.ac.ke' });
  expect(res.status).toBe(200);
  expect(res.body.url).toContain('login.microsoftonline.com');
  const cookie = String(res.headers['set-cookie']);
  expect(cookie).toContain(`${SSO_STATE_COOKIE}=abc`);
  expect(cookie).toContain('Path=/api/staff/auth/sso');
  expect(cookie).toContain('HttpOnly');
});

it('start: passes on "no such organisation" and refuses a bad email', async () => {
  startSso.mockRejectedValue(new SsoError('no_clinic', 'Use your staff ID and PIN.', 404));
  expect((await request(app).post('/api/staff/auth/sso/start').send({ email: 'x@y.com' })).status).toBe(404);
  expect((await request(app).post('/api/staff/auth/sso/start').send({ email: 'nope' })).status).toBe(400);
});

it('callback: a front-desk person gets the session and lands on the console', async () => {
  finishSso.mockResolvedValue(NURSE);
  const res = await request(app).get('/api/staff/auth/sso/callback?code=c&state=abc').set('Cookie', `${SSO_STATE_COOKIE}=abc`);
  expect(res.status).toBe(303);
  expect(res.headers.location).toBe('/console/');
  expect(String(res.headers['set-cookie'])).toContain(`${SESSION_COOKIE_NAME}=`);
  expect(finishSso).toHaveBeenCalledWith(expect.objectContaining({ code: 'c', state: 'abc', cookieState: 'abc' }));
  expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'STAFF_SSO_LOGIN', staffId: 'n-1' }));
});

it('callback: an admin with an authenticator app still has to enter the code (no session yet)', async () => {
  finishSso.mockResolvedValue(ADMIN);
  const res = await request(app).get('/api/staff/auth/sso/callback?code=c&state=abc').set('Cookie', `${SSO_STATE_COOKIE}=abc`);
  expect(res.status).toBe(303);
  expect(res.headers.location).toMatch(/^\/console\/login#sso_challenge=[0-9a-f]+&method=authenticator$/);
  expect(String(res.headers['set-cookie'] ?? '')).not.toContain(`${SESSION_COOKIE_NAME}=`);
});

it('callback: a refusal goes back to the login page with a reason code only', async () => {
  finishSso.mockRejectedValue(new SsoError('no_staff', 'No ACISI staff account has this work email.', 403));
  const res = await request(app).get('/api/staff/auth/sso/callback?code=c&state=abc');
  expect(res.headers.location).toBe('/console/login#sso_error=no_staff');
  expect(String(res.headers['set-cookie'] ?? '')).not.toContain(`${SESSION_COOKIE_NAME}=`);
});
