/**
 * Free check-in (owner, 1 Dec 2026): with CHECKIN_FEE_ENABLED off (the
 * default), a remote check-in at any clinic is NO_FEE, KES 0, with no M-Pesa
 * prompt; nothing is shown as owed, nothing can be paid, and nobody is
 * restricted.
 */
jest.mock('../../src/config/env', () => {
  const actual = jest.requireActual('../../src/config/env');
  return { ...actual, env: { ...actual.env, CHECKIN_FEE_ENABLED: false, FEE_RESTRICTION_ENABLED: true } };
});
jest.mock('../../src/db/prisma', () => ({
  prisma: {
    checkIn: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
    patient: { findUnique: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    encounter: { create: jest.fn() },
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    $transaction: jest.fn(async (fn: (tx: unknown) => unknown) => fn(require('../../src/db/prisma').prisma)),
  },
}));
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/services/realtimeEvents', () => ({
  publishCheckInPaid: jest.fn(),
  publishCheckInFailed: jest.fn(),
  publishQueueChanged: jest.fn(),
}));
jest.mock('../../src/jobs/queue', () => ({ enqueueSmsReceipt: jest.fn() }));
jest.mock('../../src/services/doctorAssignmentService', () => ({ assignDoctorForCheckIn: jest.fn(async () => 'doc-1') }));
jest.mock('../../src/mpesa/stkPush', () => ({ initiateStkPush: jest.fn() }));
jest.mock('../../src/services/appointmentService', () => ({
  findArrivalMatch: jest.fn(async () => null),
  getAppointmentForArrival: jest.fn(),
  markAppointmentCompleted: jest.fn(),
}));

import { prisma } from '../../src/db/prisma';
import { initiateStkPush } from '../../src/mpesa/stkPush';
import { recordAuditEvent } from '../../src/services/auditService';
import { initiateCheckIn, NothingOwedError, payOutstandingFees } from '../../src/services/checkInService';
import { applyFeeRestrictions, assertNotFeeRestricted, getFeeStatus } from '../../src/services/feeService';

const mockCreate = prisma.checkIn.create as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.checkIn.findUnique as jest.Mock).mockResolvedValue(null);
  mockCreate.mockImplementation(async ({ data }) => ({ id: 'ci-free', ...data }));
});

describe('free check-in (CHECKIN_FEE_ENABLED off)', () => {
  it('checks the patient in as NO_FEE, KES 0, straight into the queue, with no M-Pesa prompt', async () => {
    const { checkIn } = await initiateCheckIn({
      ussdSessionId: 'WEB-1',
      patientId: 'patient-1',
      clinicId: 'clinic-A',
      clinicName: 'Sunrise Family Clinic',
      departmentId: 'dept-1',
      phoneNumberE164: '+254712345678',
    });

    expect(checkIn.status).toBe('NO_FEE');
    const data = mockCreate.mock.calls[0][0].data;
    expect(data).toMatchObject({ amountKes: 0, includesOutstandingKes: 0, status: 'NO_FEE' });
    expect(data.queuedBeforePaymentAt).toBeUndefined();
    expect(data.paymentRequestedAt).toBeUndefined();
    expect(prisma.encounter.create).toHaveBeenCalled(); // in the queue
    expect(initiateStkPush).not.toHaveBeenCalled();
    expect(prisma.checkIn.findMany).not.toHaveBeenCalled(); // old fees aren't even looked up
  });

  it('shows nothing owed and never restricts, even with old unpaid fees on file', async () => {
    (prisma.patient.findUnique as jest.Mock).mockResolvedValue({ feeRestrictedAt: new Date('2026-11-01') });
    (prisma.checkIn.findMany as jest.Mock).mockResolvedValue([{ amountKes: 100, includesOutstandingKes: 0, createdAt: new Date('2026-10-01') }]);

    await expect(getFeeStatus('patient-1')).resolves.toMatchObject({ owedKes: 0, reminder: false, restricted: false });
    await expect(assertNotFeeRestricted('patient-1')).resolves.toBeUndefined();
  });

  it('has nothing to pay from the profile', async () => {
    await expect(payOutstandingFees('patient-1')).rejects.toBeInstanceOf(NothingOwedError);
    expect(initiateStkPush).not.toHaveBeenCalled();
  });

  it('lifts any restriction still in place, audit-logged', async () => {
    (prisma.patient.findMany as jest.Mock).mockResolvedValue([{ id: 'patient-1' }]);
    (prisma.patient.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    await expect(applyFeeRestrictions()).resolves.toEqual({ restricted: 0, lifted: 1 });
    expect(prisma.patient.updateMany).toHaveBeenCalledWith({
      where: { id: 'patient-1', feeRestrictedAt: { not: null } },
      data: { feeRestrictedAt: null },
    });
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'FEE_RESTRICTION_LIFTED', entityId: 'patient-1' }));
  });
});
