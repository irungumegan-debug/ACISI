import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';

jest.mock('../../src/services/feeService', () => ({
  getFeeStatus: jest.fn(async () => ({ owedKes: 0, restricted: false, restrictionMessage: null })),
  getOutstandingFees: jest.fn(async () => ({ checkIns: [], totalKes: 0, oldestAt: null })),
  settleOutstandingFees: jest.fn(async () => []),
  liftRestrictionIfClear: jest.fn(async () => false),
}));
jest.mock('../../src/portal/session', () => ({
  ...jest.requireActual('../../src/portal/session'),
  loadPatientSession: jest.fn(),
}));
jest.mock('../../src/db/prisma', () => ({
  prisma: {
    patient: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    clinic: { findUnique: jest.fn() },
    department: { findFirst: jest.fn() },
    legalAcceptance: { findFirst: jest.fn(), createMany: jest.fn() },
    checkIn: { findFirst: jest.fn() },
    encounter: { count: jest.fn() },
  },
}));
jest.mock('../../src/services/checkInService', () => ({
  initiateCheckIn: jest.fn(),
  queryCheckInPayment: jest.fn(),
}));
jest.mock('../../src/services/patientService', () => ({ getOwnVisitHistory: jest.fn() }));
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));

import { loadPatientSession, PATIENT_SESSION_COOKIE_NAME } from '../../src/portal/session';
import { prisma } from '../../src/db/prisma';
import { initiateCheckIn, queryCheckInPayment } from '../../src/services/checkInService';
import { PRIVACY_NOTICE_VERSION, TERMS_OF_SERVICE_VERSION } from '../../src/config/legal';
import { portalCheckinRouter } from '../../src/portal/checkin';
import { portalLegalRouter } from '../../src/portal/legal';
import { portalDetailsRouter } from '../../src/portal/details';

const mockFindAcceptance = prisma.legalAcceptance.findFirst as jest.Mock;
const mockCreateMany = prisma.legalAcceptance.createMany as jest.Mock;
const mockInitiate = initiateCheckIn as jest.Mock;

const SESSION = { patientId: 'patient-1', patientCode: 'ACI-7F2K', firstName: 'Jane' };
const CLINIC = { id: 'clinic-A', name: 'Sunrise Family Clinic', isActive: true };

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/checkin', portalCheckinRouter);
  app.use('/legal', portalLegalRouter);
  app.use('/details', portalDetailsRouter);
  return app;
}

const withCookie = (req: request.Test) => req.set('Cookie', `${PATIENT_SESSION_COOKIE_NAME}=tok`);

beforeEach(() => {
  jest.clearAllMocks();
  (loadPatientSession as jest.Mock).mockResolvedValue(SESSION);
  (prisma.patient.findUnique as jest.Mock).mockResolvedValue({
    id: 'patient-1',
    phoneNumber: '+254712345678',
  });
  (prisma.clinic.findUnique as jest.Mock).mockResolvedValue(CLINIC);
  (prisma.department.findFirst as jest.Mock).mockResolvedValue({ id: 'dept-1' });
  mockInitiate.mockResolvedValue({ checkIn: { id: 'ci-1', status: 'PENDING_PAYMENT' } });
  // No check-in in progress today; looking one up by id finds the new one.
  (prisma.checkIn.findFirst as jest.Mock).mockImplementation(({ where }) =>
    Promise.resolve(where.id ? describedCheckIn({ id: where.id }) : null),
  );
});

function describedCheckIn(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ci-1',
    status: 'PENDING_PAYMENT',
    departmentId: 'dept-1',
    clinic: { name: 'Sunrise Family Clinic' },
    department: { name: 'General' },
    encounter: null,
    createdAt: new Date(),
    ...overrides,
  };
}

describe('web check-in: Privacy Notice checkbox', () => {
  const body = { clinicId: 'clinic-A', departmentId: 'dept-1' };

  it('says the checkbox is needed at a clinic the patient has not acknowledged, with the clinic name', async () => {
    mockFindAcceptance.mockResolvedValue(null);
    const res = await withCookie(request(buildApp()).get('/checkin/privacy-notice?clinicId=clinic-A'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      acknowledgmentRequired: true,
      clinicName: 'Sunrise Family Clinic',
      version: PRIVACY_NOTICE_VERSION,
    });
    expect(mockFindAcceptance.mock.calls[0][0].where).toMatchObject({
      patientId: 'patient-1',
      clinicId: 'clinic-A',
    });
  });

  it('a restricted account (unpaid ACISI fee, C20) cannot check in remotely, with the agreed message', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fees = require('../../src/services/feeService');
    fees.getFeeStatus.mockResolvedValueOnce({
      restricted: true,
      restrictionMessage: 'Your account is restricted until your unpaid check-in fee of KSh 100 is paid.',
    });
    const res = await withCookie(request(buildApp()).post('/checkin').send({ ...body, privacyNoticeAcknowledged: true }));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Your account is restricted until your unpaid check-in fee of KSh 100 is paid.');
    expect(mockInitiate).not.toHaveBeenCalled();
  });

  it('cannot check in without ticking it, and nothing is recorded or charged', async () => {
    mockFindAcceptance.mockResolvedValue(null);
    for (const extra of [{}, { privacyNoticeAcknowledged: false }]) {
      const res = await withCookie(
        request(buildApp())
          .post('/checkin')
          .send({ ...body, ...extra }),
      );
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('PRIVACY_NOTICE_ACK_REQUIRED');
      expect(res.body.error).toContain('Sunrise Family Clinic');
    }
    expect(mockInitiate).not.toHaveBeenCalled();
    expect(mockCreateMany).not.toHaveBeenCalled();
  });

  it('records the acknowledgment with the version, clinic and check-in when ticked', async () => {
    mockFindAcceptance.mockResolvedValue(null);
    const res = await withCookie(
      request(buildApp())
        .post('/checkin')
        .send({ ...body, privacyNoticeAcknowledged: true }),
    );
    expect(res.status).toBe(201);
    expect(mockCreateMany).toHaveBeenCalledWith({
      data: [
        {
          document: 'PRIVACY_NOTICE',
          version: PRIVACY_NOTICE_VERSION,
          context: 'PATIENT_WEB_CHECKIN',
          patientId: 'patient-1',
          clinicId: 'clinic-A',
          checkInId: 'ci-1',
        },
      ],
    });
  });

  it('does not ask again at a clinic already acknowledged for the current version', async () => {
    mockFindAcceptance.mockResolvedValue({ id: 'la-1' });
    const status = await withCookie(request(buildApp()).get('/checkin/privacy-notice?clinicId=clinic-A'));
    expect(status.body.acknowledgmentRequired).toBe(false);

    const res = await withCookie(request(buildApp()).post('/checkin').send(body));
    expect(res.status).toBe(201);
    expect(mockInitiate).toHaveBeenCalled();
    expect(mockCreateMany).not.toHaveBeenCalled();
  });

  it('404s for an unknown clinic', async () => {
    (prisma.clinic.findUnique as jest.Mock).mockResolvedValue(null);
    expect((await withCookie(request(buildApp()).get('/checkin/privacy-notice?clinicId=nope'))).status).toBe(
      404,
    );
  });
});

describe('portal login: accept the current Terms once', () => {
  it('asks when there is no acceptance of the current Terms', async () => {
    mockFindAcceptance.mockResolvedValue(null);
    const res = await withCookie(request(buildApp()).get('/legal'));
    expect(res.status).toBe(200);
    expect(res.body.termsAcceptanceRequired).toBe(true);
  });

  it('does not ask once accepted', async () => {
    mockFindAcceptance.mockResolvedValue({ id: 'la-1' });
    expect((await withCookie(request(buildApp()).get('/legal'))).body.termsAcceptanceRequired).toBe(false);
  });

  it('cannot accept without ticking the box', async () => {
    for (const body of [{}, { accept: false }, { accept: 'yes' }]) {
      expect((await withCookie(request(buildApp()).post('/legal/accept').send(body))).status).toBe(400);
    }
    expect(mockCreateMany).not.toHaveBeenCalled();
  });

  it('records the Terms and Privacy Notice with their versions', async () => {
    const res = await withCookie(request(buildApp()).post('/legal/accept').send({ accept: true }));
    expect(res.status).toBe(201);
    expect(mockCreateMany).toHaveBeenCalledWith({
      data: [
        {
          document: 'TERMS_OF_SERVICE',
          version: TERMS_OF_SERVICE_VERSION,
          context: 'PATIENT_PORTAL_LOGIN',
          patientId: 'patient-1',
        },
        {
          document: 'PRIVACY_NOTICE',
          version: PRIVACY_NOTICE_VERSION,
          context: 'PATIENT_PORTAL_LOGIN',
          patientId: 'patient-1',
        },
      ],
    });
  });

  it('needs a logged-in patient', async () => {
    (loadPatientSession as jest.Mock).mockResolvedValue(null);
    expect((await withCookie(request(buildApp()).post('/legal/accept').send({ accept: true }))).status).toBe(
      401,
    );
  });
});

describe('web check-in: optional ID document and next of kin', () => {
  const body = { clinicId: 'clinic-A', departmentId: 'dept-1' };
  const mockUpdate = prisma.patient.update as jest.Mock;

  beforeEach(() => mockFindAcceptance.mockResolvedValue({ id: 'la-1' }));

  it("pre-fills from the patient's own record", async () => {
    (prisma.patient.findFirst as jest.Mock).mockResolvedValue({
      id: 'patient-1',
      idType: 'PASSPORT',
      idNumber: 'AK123456',
      nextOfKinName: null,
      nextOfKinPhone: null,
    });
    const res = await withCookie(request(buildApp()).get('/details'));
    expect(res.body).toEqual({
      idType: 'PASSPORT',
      idNumber: 'AK123456',
      nextOfKinName: null,
      nextOfKinPhone: null,
    });
    expect((prisma.patient.findFirst as jest.Mock).mock.calls[0][0].where).toMatchObject({ id: 'patient-1' });
  });

  it('saves what was entered with the check-in', async () => {
    const res = await withCookie(
      request(buildApp())
        .post('/checkin')
        .send({
          ...body,
          identity: {
            idType: 'BIRTH_CERTIFICATE',
            idNumber: '123 4567',
            nextOfKinName: '',
            nextOfKinPhone: '',
          },
        }),
    );
    expect(res.status).toBe(201);
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: 'patient-1' },
      data: { idType: 'BIRTH_CERTIFICATE', idNumber: '1234567' },
    });
  });

  it('checks in normally when nothing is entered, without touching the record', async () => {
    const res = await withCookie(
      request(buildApp())
        .post('/checkin')
        .send({ ...body, identity: { idType: '', idNumber: '' } }),
    );
    expect(res.status).toBe(201);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('refuses invalid details before charging the check-in fee', async () => {
    const res = await withCookie(
      request(buildApp())
        .post('/checkin')
        .send({ ...body, identity: { nextOfKinPhone: '999' } }),
    );
    expect(res.status).toBe(400);
    expect(mockInitiate).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe('web check-in: one check-in per clinic per day, and status polling', () => {
  const body = { clinicId: 'clinic-A', departmentId: 'dept-1', privacyNoticeAcknowledged: true };
  const mockFindCheckIn = prisma.checkIn.findFirst as jest.Mock;
  const mockCountEncounters = prisma.encounter.count as jest.Mock;

  beforeEach(() => mockFindAcceptance.mockResolvedValue({ id: 'la-1' }));

  it('creates a check-in and returns it with the clinic and department', async () => {
    const res = await withCookie(request(buildApp()).post('/checkin').send(body));
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      checkInId: 'ci-1',
      status: 'PENDING_PAYMENT',
      clinicName: 'Sunrise Family Clinic',
      departmentName: 'General',
      inQueue: false,
      amountKes: null,
      queuePosition: null,
      promptResend: null,
      existing: false,
    });
    // Only PAID visits not yet finished, and PENDING_PAYMENT ones still within the STK window, count.
    const lookup = mockFindCheckIn.mock.calls[0][0].where;
    expect(lookup).toMatchObject({ patientId: 'patient-1', clinicId: 'clinic-A' });
    // A free check-in (NO_FEE) also counts, so checking in twice never makes a second visit.
    expect(lookup.OR.map((o: { status: unknown }) => o.status)).toEqual([{ in: ['PAID', 'NO_FEE'] }, 'PENDING_PAYMENT']);
    // A pending check-in blocks for the whole day (the query settles it, or it becomes NEEDS_REVIEW).
    expect(lookup.OR[1].createdAt.gte).toEqual(lookup.OR[0].createdAt.gte);
  });

  it('hands back a check-in already PAID at this clinic today instead of charging again', async () => {
    mockFindCheckIn.mockImplementation(() =>
      Promise.resolve(
        describedCheckIn({
          id: 'ci-paid',
          status: 'PAID',
          encounter: {
            id: 'enc-1',
            clinicId: 'clinic-A',
            status: 'WAITING',
            assignedDoctorId: 'doc-1',
            createdAt: new Date(),
          },
        }),
      ),
    );
    mockCountEncounters.mockResolvedValue(2);

    const res = await withCookie(request(buildApp()).post('/checkin').send(body));

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      checkInId: 'ci-paid',
      status: 'PAID',
      queuePosition: 3,
      existing: true,
    });
    expect(mockInitiate).not.toHaveBeenCalled();
  });

  it('hands back a check-in still awaiting M-Pesa instead of sending a second prompt', async () => {
    mockFindCheckIn.mockResolvedValue(describedCheckIn({ id: 'ci-pending' }));
    const res = await withCookie(request(buildApp()).post('/checkin').send(body));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ checkInId: 'ci-pending', status: 'PENDING_PAYMENT', existing: true });
    expect(mockInitiate).not.toHaveBeenCalled();
  });

  it("returns the patient's own check-in status for polling", async () => {
    mockFindCheckIn.mockResolvedValue(describedCheckIn({ status: 'FAILED' }));
    const res = await withCookie(request(buildApp()).get('/checkin/ci-1'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      checkInId: 'ci-1',
      status: 'FAILED',
      clinicName: 'Sunrise Family Clinic',
      departmentName: 'General',
      inQueue: false,
      amountKes: null,
      queuePosition: null,
      promptResend: null,
    });
    expect(mockFindCheckIn.mock.calls[0][0].where).toEqual({ id: 'ci-1', patientId: 'patient-1' });
  });

  it("404s for another patient's check-in", async () => {
    mockFindCheckIn.mockResolvedValue(null);
    expect((await withCookie(request(buildApp()).get('/checkin/ci-other'))).status).toBe(404);
  });

  it('asks Safaricom directly while the patient waits, once the check-in has been pending 20 seconds', async () => {
    const pending = describedCheckIn({ createdAt: new Date(Date.now() - 25_000) });
    mockFindCheckIn.mockResolvedValueOnce(pending).mockResolvedValueOnce({ ...pending, status: 'PAID' });
    (queryCheckInPayment as jest.Mock).mockResolvedValue('PAID');

    const res = await withCookie(request(buildApp()).get('/checkin/ci-1'));

    expect(queryCheckInPayment).toHaveBeenCalledWith('ci-1');
    expect(res.body.status).toBe('PAID');
  });

  it('leaves it to the callback for the first 20 seconds', async () => {
    mockFindCheckIn.mockResolvedValue(describedCheckIn({ createdAt: new Date(Date.now() - 5_000) }));
    await withCookie(request(buildApp()).get('/checkin/ci-1'));
    expect(queryCheckInPayment).not.toHaveBeenCalled();
  });

  it('keeps answering the poll if the query fails', async () => {
    mockFindCheckIn.mockResolvedValue(describedCheckIn({ createdAt: new Date(Date.now() - 60_000) }));
    (queryCheckInPayment as jest.Mock).mockRejectedValue(new Error('Daraja down'));
    const res = await withCookie(request(buildApp()).get('/checkin/ci-1'));
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('PENDING_PAYMENT');
  });

  it('never queries a check-in that is already settled', async () => {
    mockFindCheckIn.mockResolvedValue(
      describedCheckIn({ status: 'PAID', createdAt: new Date(Date.now() - 60_000) }),
    );
    await withCookie(request(buildApp()).get('/checkin/ci-1'));
    expect(queryCheckInPayment).not.toHaveBeenCalled();
  });
});
