/**
 * "Download prescription (PDF)": only the logged-in patient's own visits.
 * Changing the visit ID in the URL to someone else's answers 404, the same
 * as an ID that doesn't exist, and renders nothing.
 */
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';

jest.mock('../../src/portal/session', () => ({ ...jest.requireActual('../../src/portal/session'), loadPatientSession: jest.fn() }));
jest.mock('../../src/services/patientService', () => ({ getOwnVisitHistory: jest.fn() }));
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/db/prisma', () => ({
  prisma: { encounter: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() } },
}));

import { loadPatientSession, PATIENT_SESSION_COOKIE_NAME } from '../../src/portal/session';
import { recordAuditEvent } from '../../src/services/auditService';
import { prisma } from '../../src/db/prisma';
import { portalRecordsRouter } from '../../src/portal/checkin';

const findFirst = prisma.encounter.findFirst as jest.Mock;

function app() {
  const a = express();
  a.use(cookieParser());
  a.use('/records', portalRecordsRouter);
  return a;
}

const own = {
  id: 'enc-1',
  consultedAt: new Date('2026-12-03T07:30:00Z'),
  prescription: 'Amoxicillin ...',
  prescriptionRef: 'RX-ABCD-EFGH',
  clinic: { name: 'Sunrise', county: 'Nairobi' },
  consultedByStaff: { name: 'Dr Achieng' },
  patient: { firstName: 'Wanjiru', lastName: 'Kamau', patientCode: 'ACI-7F2K' },
  prescriptionItems: [
    { id: 'rx-1', drugName: 'Amoxicillin 500 mg Oral Capsule', doseValue: 1, doseUnit: 'UM10032', route: 'RT10025', frequency: 'TDS', durationDays: 5, quantity: 15, quantityUnit: 'UM10032', instructionCodes: null, instructions: null, dispenseStatus: null },
  ],
  pharmacyOrder: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  (loadPatientSession as jest.Mock).mockResolvedValue({ patientId: 'patient-1', patientCode: 'ACI-7F2K', firstName: 'Wanjiru' });
});

it('needs a logged-in patient', async () => {
  const res = await request(app()).get('/records/enc-1/prescription.pdf');
  expect(res.status).toBe(401);
  expect(findFirst).not.toHaveBeenCalled();
});

it("another patient's visit ID is a 404: the visit is looked up together with the logged-in patient's ID", async () => {
  findFirst.mockResolvedValue(null);
  const res = await request(app()).get('/records/enc-someone-else/prescription.pdf').set('Cookie', `${PATIENT_SESSION_COOKIE_NAME}=t`);
  expect(res.status).toBe(404);
  expect(findFirst.mock.calls[0][0].where).toEqual({ id: 'enc-someone-else', patientId: 'patient-1' });
  expect(recordAuditEvent).not.toHaveBeenCalled();
});

it('a visit without a signed prescription is a 404', async () => {
  findFirst.mockResolvedValue({ ...own, consultedAt: null });
  expect((await request(app()).get('/records/enc-1/prescription.pdf').set('Cookie', `${PATIENT_SESSION_COOKIE_NAME}=t`)).status).toBe(404);
  findFirst.mockResolvedValue({ ...own, prescriptionItems: [], prescription: null });
  expect((await request(app()).get('/records/enc-1/prescription.pdf').set('Cookie', `${PATIENT_SESSION_COOKIE_NAME}=t`)).status).toBe(404);
});

it('own visit: a PDF named after the reference, logged like the visit record download', async () => {
  findFirst.mockResolvedValue(own);
  const res = await request(app()).get('/records/enc-1/prescription.pdf').set('Cookie', `${PATIENT_SESSION_COOKIE_NAME}=t`).buffer(true);
  expect(res.status).toBe(200);
  expect(res.headers['content-type']).toBe('application/pdf');
  expect(res.headers['content-disposition']).toBe('attachment; filename="ACISI-prescription-RX-ABCD-EFGH.pdf"');
  expect(res.headers['cache-control']).toBe('no-store');
  expect(recordAuditEvent).toHaveBeenCalledWith({ actorType: 'PATIENT', actorId: 'patient-1', action: 'PATIENT_SELF_DOWNLOADED_PRESCRIPTION', entityType: 'Encounter', entityId: 'enc-1' });
});
