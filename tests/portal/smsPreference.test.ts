import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';

jest.mock('../../src/portal/session', () => ({
  ...jest.requireActual('../../src/portal/session'),
  loadPatientSession: jest.fn(),
}));
jest.mock('../../src/db/prisma', () => ({
  prisma: { patient: { findUniqueOrThrow: jest.fn(), update: jest.fn() } },
}));
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));

import { loadPatientSession, PATIENT_SESSION_COOKIE_NAME } from '../../src/portal/session';
import { prisma } from '../../src/db/prisma';
import { recordAuditEvent } from '../../src/services/auditService';
import { portalSmsPreferenceRouter } from '../../src/portal/smsPreference';

const findPatient = prisma.patient.findUniqueOrThrow as unknown as jest.Mock;
const updatePatient = prisma.patient.update as unknown as jest.Mock;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/sms-preference', portalSmsPreferenceRouter);
  return app;
}
const asPatient = (req: request.Test) => req.set('Cookie', `${PATIENT_SESSION_COOKIE_NAME}=tok`);

beforeEach(() => {
  jest.clearAllMocks();
  (loadPatientSession as jest.Mock).mockResolvedValue({ patientId: 'p-1', patientCode: 'ACI-7F2K', firstName: 'Jane' });
  findPatient.mockResolvedValue({ smsOptOut: false, smsOptOutUpdatedAt: null });
});

describe('patient SMS preference (Privacy Notice: change the setting in your patient portal)', () => {
  it('no session: 401', async () => {
    (loadPatientSession as jest.Mock).mockResolvedValue(null);
    await request(buildApp()).get('/sms-preference').expect(401);
    await request(buildApp()).put('/sms-preference').send({ smsOptOut: true }).expect(401);
  });

  it('reads the patient’s own setting only', async () => {
    const res = await asPatient(request(buildApp()).get('/sms-preference')).expect(200);
    expect(res.body).toEqual({ smsOptOut: false, updatedAt: null });
    expect(findPatient).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'p-1' } }));
  });

  it('turns SMS off, stamps the time and audit-logs the change', async () => {
    const at = new Date('2026-11-29T10:00:00Z');
    updatePatient.mockResolvedValue({ smsOptOut: true, smsOptOutUpdatedAt: at });
    const res = await asPatient(request(buildApp()).put('/sms-preference')).send({ smsOptOut: true }).expect(200);
    expect(res.body).toEqual({ smsOptOut: true, updatedAt: at.toISOString() });
    expect(updatePatient).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'p-1' }, data: expect.objectContaining({ smsOptOut: true }) }));
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'PATIENT_SMS_PREFERENCE_CHANGED', entityId: 'p-1', metadata: { smsOptOut: true, source: 'PORTAL_ACCOUNT' } }));
  });

  it('no change: nothing written, nothing logged', async () => {
    await asPatient(request(buildApp()).put('/sms-preference')).send({ smsOptOut: false }).expect(200);
    expect(updatePatient).not.toHaveBeenCalled();
    expect(recordAuditEvent).not.toHaveBeenCalled();
  });

  it('bad input: 400', async () => {
    await asPatient(request(buildApp()).put('/sms-preference')).send({ smsOptOut: 'yes' }).expect(400);
    expect(updatePatient).not.toHaveBeenCalled();
  });
});
