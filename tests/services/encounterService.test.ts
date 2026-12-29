// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('../../src/config/redis', () => require('../helpers/fakeRedis').fakeRedisModule());
jest.mock('../../src/db/prisma', () => ({
  prisma: {
    encounter: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn(), findUniqueOrThrow: jest.fn() },
    patient: { findUniqueOrThrow: jest.fn() },
    notifiableDiseaseCase: { createMany: jest.fn() },
    prescriptionItem: { createMany: jest.fn() },
    serviceOrder: { findMany: jest.fn(async () => []) },
    patientProblem: { findMany: jest.fn(async () => []) },
    staff: { findMany: jest.fn(async () => []) },
    // No HIE consent on these visits: nothing goes to the national record.
    hieVisit: { findUnique: jest.fn(async () => null) },
    // Interactive transactions run against the same mocks.
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn(jest.requireMock('../../src/db/prisma').prisma)),
  },
}));
jest.mock('../../src/services/notifiableDiseaseService', () => ({
  ...jest.requireActual('../../src/services/notifiableDiseaseService'),
  notifyNotifiableCases: jest.fn(async () => undefined),
}));

jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/services/patientService', () => ({ getScopedHistory: jest.fn() }));
jest.mock('../../src/services/labService', () => ({
  getLabOrdersForEncounter: jest.fn(async () => []),
  ageInYears: jest.requireActual('../../src/services/labService').ageInYears,
}));
jest.mock('../../src/services/allergyService', () => ({ listAllergiesForClinic: jest.fn(async () => ({ allergies: [], hiddenElsewhere: false })) }));
jest.mock('../../src/services/staffService', () => ({ findActiveStaffById: jest.fn(), comparePin: jest.fn() }));
jest.mock('../../src/jobs/queue', () => ({ enqueueVisitSummaryEmail: jest.fn(), enqueueHieShrSend: jest.fn() }));
jest.mock('../../src/services/checkoutSmsService', () => ({ sendCheckoutSms: jest.fn() }));

let mockEmailConfigured = true;
jest.mock('../../src/config/email', () => ({
  get emailConfigured() {
    return mockEmailConfigured;
  },
}));

import { prisma } from '../../src/db/prisma';
import { recordAuditEvent } from '../../src/services/auditService';
import { getScopedHistory } from '../../src/services/patientService';
import { findActiveStaffById, comparePin } from '../../src/services/staffService';
import { enqueueVisitSummaryEmail } from '../../src/jobs/queue';
import { sendCheckoutSms } from '../../src/services/checkoutSmsService';
import {
  EncounterNotAccessibleError,
  EncounterNotConsultableError,
  EncounterNotReadyForCheckoutError,
  InvalidPinError,
  checkoutEncounter,
  getDoctorQueue,
  getEncounterForDoctor,
  submitConsultation,
} from '../../src/services/encounterService';

const mockFindMany = prisma.encounter.findMany as jest.Mock;
const mockFindFirst = prisma.encounter.findFirst as jest.Mock;
const mockUpdate = prisma.encounter.update as jest.Mock;
const mockFindPatient = (prisma as unknown as { patient: { findUniqueOrThrow: jest.Mock } }).patient.findUniqueOrThrow;
const mockRecordAudit = recordAuditEvent as jest.Mock;
const mockGetScopedHistory = getScopedHistory as jest.Mock;
const mockFindActiveStaffById = findActiveStaffById as jest.Mock;
const mockComparePin = comparePin as jest.Mock;
const mockEnqueueVisitEmail = enqueueVisitSummaryEmail as jest.Mock;
const mockSendCheckoutSms = sendCheckoutSms as jest.Mock;
const mockUpdateMany = (prisma.encounter as unknown as { updateMany: jest.Mock }).updateMany;
const mockFindUniqueOrThrow = (prisma.encounter as unknown as { findUniqueOrThrow: jest.Mock }).findUniqueOrThrow;

const DOCTOR_STAFF = { id: 'staff-1', name: 'Dr. Amani Wambui', pinHash: 'hashed' };

/** A resolved prescription line: Paracetamol 500 mg Oral Tablet, 2 tablets 3 times a day for 3 days. */
const PARA = {
  productCode: 'GE10177',
  drugName: 'Paracetamol 500 mg Oral Tablet',
  doseValue: 2,
  doseUnit: 'UM10415' as const,
  route: 'RT10025',
  frequency: 'TDS' as const,
  durationDays: 3,
  quantity: 18,
  quantityUnit: 'UM10415' as const,
  instructionCodes: ['TAKE-WITH-OR-AFTER-FOOD'],
  instructions: null as string | null,
  allergyOverrideReason: null as string | null,
};

beforeEach(() => {
  jest.clearAllMocks();
  mockEmailConfigured = true;
});

describe('getDoctorQueue', () => {
  it('queries scoped to the given clinic and department, only WAITING/IN_CONSULTATION, and only this doctor\'s own or unassigned encounters', async () => {
    mockFindMany.mockResolvedValue([]);

    await getDoctorQueue('clinic-A', ['dept-1'], 'staff-1');

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          clinicId: 'clinic-A',
          status: { in: ['WAITING', 'IN_CONSULTATION'] },
          checkIn: { departmentId: { in: ['dept-1'] } },
          OR: [{ assignedDoctorId: 'staff-1' }, { assignedDoctorId: null }],
          patient: { deletedAt: null },
        },
      }),
    );
  });
});

describe('doctors in several departments', () => {
  it("covers every department the doctor works in, and only those", async () => {
    mockFindMany.mockResolvedValue([]);
    await getDoctorQueue('clinic-A', ['dept-general', 'dept-braces'], 'staff-1');
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ checkIn: { departmentId: { in: ['dept-general', 'dept-braces'] } } }) }),
    );
  });
});

describe('getEncounterForDoctor (queue-scoping guarantee)', () => {
  it('throws EncounterNotAccessibleError when the encounter does not match this clinic+department — never a generic lookup', async () => {
    mockFindFirst.mockResolvedValue(null); // simulates a real encounter that belongs to a different clinic/department

    await expect(getEncounterForDoctor('enc-other-clinic', 'clinic-A', ['dept-1'], 'staff-1')).rejects.toThrow(
      EncounterNotAccessibleError,
    );
    expect(mockRecordAudit).not.toHaveBeenCalled();
  });

  it('moves WAITING to IN_CONSULTATION, logs the view, and returns scoped history', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', patientId: 'patient-1', status: 'WAITING' });
    mockFindPatient.mockResolvedValue({
      id: 'patient-1',
      patientCode: 'ACI-1042',
      firstName: 'Jane',
      lastName: 'Wanjiru',
      phoneNumber: '+254712345678',
    });
    mockGetScopedHistory.mockResolvedValue({ history: [], hasHiddenHistoryElsewhere: true });

    const detail = await getEncounterForDoctor('enc-1', 'clinic-A', ['dept-1'], 'staff-1');

    expect(mockUpdate).toHaveBeenCalledWith({ where: { id: 'enc-1' }, data: { status: 'IN_CONSULTATION' } });
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PATIENT_HISTORY_VIEWED', entityId: 'patient-1', staffId: 'staff-1' }),
    );
    expect(mockGetScopedHistory).toHaveBeenCalledWith('patient-1', 'clinic-A', { includeDiagnosis: true, viewer: { staffId: 'staff-1', channel: 'DOCTOR_DASHBOARD' } }, 'enc-1');
    expect(detail.status).toBe('IN_CONSULTATION');
    expect(detail.hasHiddenHistoryElsewhere).toBe(true);
  });

  it('does not re-transition an encounter already IN_CONSULTATION', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', patientId: 'patient-1', status: 'IN_CONSULTATION' });
    mockFindPatient.mockResolvedValue({ id: 'patient-1', patientCode: 'ACI-1042', firstName: 'Jane', lastName: 'W', phoneNumber: '+254712345678' });
    mockGetScopedHistory.mockResolvedValue({ history: [], hasHiddenHistoryElsewhere: false });

    await getEncounterForDoctor('enc-1', 'clinic-A', ['dept-1'], 'staff-1');

    expect(mockUpdate).not.toHaveBeenCalled();
  });
});

describe('submitConsultation', () => {
  it('rejects an encounter that is not in the doctor\'s own clinic+department', async () => {
    mockFindFirst.mockResolvedValue(null);

    await expect(
      submitConsultation({
        encounterId: 'enc-1',
        clinicId: 'clinic-A',
        departmentIds: ['dept-1'],
        staffId: 'staff-1',
        diagnosisCodes: [{ code: '1E32', title: 'Influenza, virus not identified' }],
        diagnosis: 'Flu',
        prescriptionItems: [PARA],
        pin: '1234',
      }),
    ).rejects.toThrow(EncounterNotAccessibleError);
    expect(mockFindActiveStaffById).not.toHaveBeenCalled();
  });

  it('rejects an encounter already past consultation (READY_FOR_CHECKOUT/DONE)', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT' });

    await expect(
      submitConsultation({
        encounterId: 'enc-1',
        clinicId: 'clinic-A',
        departmentIds: ['dept-1'],
        staffId: 'staff-1',
        diagnosisCodes: [{ code: '1E32', title: 'Influenza, virus not identified' }],
        diagnosis: 'Flu',
        prescriptionItems: [PARA],
        pin: '1234',
      }),
    ).rejects.toThrow(EncounterNotConsultableError);
    expect(mockFindActiveStaffById).not.toHaveBeenCalled();
  });

  it('rejects a wrong PIN — this IS the signing gate, so nothing is persisted and a CONSULTATION_SIGN_FAILED event is recorded', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'IN_CONSULTATION' });
    mockFindActiveStaffById.mockResolvedValue(DOCTOR_STAFF);
    mockComparePin.mockResolvedValue(false);

    await expect(
      submitConsultation({
        encounterId: 'enc-1',
        clinicId: 'clinic-A',
        departmentIds: ['dept-1'],
        staffId: 'staff-1',
        diagnosisCodes: [{ code: '1E32', title: 'Influenza, virus not identified' }],
        diagnosis: 'Flu',
        prescriptionItems: [PARA],
        pin: 'wrong',
      }),
    ).rejects.toThrow(InvalidPinError);

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CONSULTATION_SIGN_FAILED', entityId: 'enc-1', staffId: 'staff-1' }),
    );
  });

  it('rejects when the signing staff record cannot be found (e.g. deactivated), same as a wrong PIN', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'IN_CONSULTATION' });
    mockFindActiveStaffById.mockResolvedValue(null);

    await expect(
      submitConsultation({
        encounterId: 'enc-1',
        clinicId: 'clinic-A',
        departmentIds: ['dept-1'],
        staffId: 'staff-1',
        diagnosisCodes: [{ code: '1E32', title: 'Influenza, virus not identified' }],
        diagnosis: 'Flu',
        prescriptionItems: [PARA],
        pin: '1234',
      }),
    ).rejects.toThrow(InvalidPinError);
    expect(mockComparePin).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('on a correct PIN, moves a valid encounter to READY_FOR_CHECKOUT, records CONSULTATION_SIGNED, and never touches payment/SMS', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'IN_CONSULTATION' });
    mockFindActiveStaffById.mockResolvedValue(DOCTOR_STAFF);
    mockComparePin.mockResolvedValue(true);
    mockUpdate.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT' });

    await submitConsultation({
      encounterId: 'enc-1',
      clinicId: 'clinic-A',
      departmentIds: ['dept-1'],
      staffId: 'staff-1',
      diagnosis: 'Flu',
      diagnosisCodes: [{ code: '1E32', title: 'Influenza, virus not identified' }],
      prescriptionItems: [PARA],
      pin: '1234',
    });

    expect(mockComparePin).toHaveBeenCalledWith(DOCTOR_STAFF, '1234');
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'READY_FOR_CHECKOUT' }) }),
    );
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CONSULTATION_SIGNED', entityId: 'enc-1', staffId: 'staff-1' }),
    );
  });
});

describe('checkoutEncounter', () => {
  beforeEach(() => {
    mockUpdateMany.mockResolvedValue({ count: 1 });
    mockFindUniqueOrThrow.mockResolvedValue({ id: 'enc-1', status: 'DONE' });
  });

  it('rejects an encounter not yet ready for checkout', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'IN_CONSULTATION', patient: { email: null } });

    await expect(checkoutEncounter('enc-1', 'clinic-A', 'staff-1')).rejects.toThrow(EncounterNotReadyForCheckoutError);
    expect(mockEnqueueVisitEmail).not.toHaveBeenCalled();
    expect(mockSendCheckoutSms).not.toHaveBeenCalled();
  });

  it('only moves READY_FOR_CHECKOUT to DONE, and sends the one checkout SMS', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT', patient: { email: null } });

    await checkoutEncounter('enc-1', 'clinic-A', 'staff-1');

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: 'enc-1', status: 'READY_FOR_CHECKOUT' },
      data: expect.objectContaining({ status: 'DONE', checkedOutByStaffId: 'staff-1' }),
    });
    expect(mockSendCheckoutSms).toHaveBeenCalledTimes(1);
    expect(mockSendCheckoutSms).toHaveBeenCalledWith('enc-1');
  });

  it('a second, simultaneous checkout is refused and sends no second SMS', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT', patient: { email: null } });
    mockUpdateMany.mockResolvedValue({ count: 0 }); // the other click won

    await expect(checkoutEncounter('enc-1', 'clinic-A', 'staff-1')).rejects.toThrow(EncounterNotReadyForCheckoutError);
    expect(mockSendCheckoutSms).not.toHaveBeenCalled();
  });

  it('marks DONE, defaulting to sms-only (no email)', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT', patient: { email: 'jane@example.com' } });

    await checkoutEncounter('enc-1', 'clinic-A', 'staff-1');
    expect(mockEnqueueVisitEmail).not.toHaveBeenCalled();
  });

  it("doesn't enqueue email for an explicit 'sms' delivery method even when the patient has an email on file", async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT', patient: { email: 'jane@example.com' } });

    await checkoutEncounter('enc-1', 'clinic-A', 'staff-1', 'sms');
    expect(mockEnqueueVisitEmail).not.toHaveBeenCalled();
  });

  it("enqueues email in addition to (never instead of) SMS when 'sms_and_email' is chosen and the patient has an email", async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT', patient: { email: 'jane@example.com' } });

    await checkoutEncounter('enc-1', 'clinic-A', 'staff-1', 'sms_and_email');
    expect(mockEnqueueVisitEmail).toHaveBeenCalledWith({ encounterId: 'enc-1' });
  });

  it("skips email (SMS still sent) when 'sms_and_email' is chosen but the patient has no email on file", async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT', patient: { email: null } });

    await checkoutEncounter('enc-1', 'clinic-A', 'staff-1', 'sms_and_email');
    expect(mockEnqueueVisitEmail).not.toHaveBeenCalled();
  });

  it("skips email (SMS still sent) when 'sms_and_email' is chosen and the patient has an email, but email delivery isn't configured", async () => {
    mockEmailConfigured = false;
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT', patient: { email: 'jane@example.com' } });

    await checkoutEncounter('enc-1', 'clinic-A', 'staff-1', 'sms_and_email');
    expect(mockEnqueueVisitEmail).not.toHaveBeenCalled();
  });

  it('records the chosen delivery method on the checkout audit event', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'READY_FOR_CHECKOUT', patient: { email: 'jane@example.com' } });

    await checkoutEncounter('enc-1', 'clinic-A', 'staff-1', 'sms_and_email');

    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ENCOUNTER_CHECKED_OUT', metadata: { deliveryMethod: 'sms_and_email' } }),
    );
  });
});

describe('signing PIN shares the per-account wrong-PIN lockout (C6)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { recordWrongPin, isLockedOut } = require('../../src/services/pinLockout');
  const { PIN_LOCKOUT } = require('../../src/config/constants');
  const { PinLockedOutError } = require('../../src/services/encounterService');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const input = {
    encounterId: 'enc-1',
    clinicId: 'clinic-A',
    departmentIds: ['dept-1'],
    staffId: 'lock-doc',
    diagnosis: 'Flu',
    diagnosisCodes: [{ code: '1E32', title: 'Influenza, virus not identified' }],
    prescriptionItems: [PARA],
    pin: '1234',
  };

  it('a doctor locked out at login cannot sign, and the PIN is not even checked', async () => {
    for (let i = 0; i < PIN_LOCKOUT.maxAttempts; i++) await recordWrongPin('staff:lock-doc');
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'IN_CONSULTATION' });
    mockComparePin.mockClear();
    await expect(submitConsultation(input)).rejects.toThrow(PinLockedOutError);
    expect(mockComparePin).not.toHaveBeenCalled();
  });

  it('wrong signing PINs count towards the same lock', async () => {
    mockFindFirst.mockResolvedValue({ id: 'enc-1', status: 'IN_CONSULTATION' });
    mockFindActiveStaffById.mockResolvedValue(DOCTOR_STAFF);
    mockComparePin.mockResolvedValue(false);
    const staffId = 'count-doc';
    for (let i = 0; i < PIN_LOCKOUT.maxAttempts - 1; i++) {
      await expect(submitConsultation({ ...input, staffId })).rejects.toThrow(InvalidPinError);
    }
    await expect(submitConsultation({ ...input, staffId })).rejects.toThrow(PinLockedOutError);
    expect(await isLockedOut(`staff:${staffId}`)).toBe(true);
  });
});

describe('doctor access is limited to the current queue (C1)', () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { getEncounterForDoctor, doctorQueueFilter } = require('../../src/services/encounterService');
  /* eslint-enable @typescript-eslint/no-require-imports */

  it('only WAITING / IN_CONSULTATION visits in their departments, assigned to them or nobody', () => {
    expect(doctorQueueFilter('clinic-A', ['dept-1'], 'doc-1')).toEqual({
      clinicId: 'clinic-A',
      status: { in: ['WAITING', 'IN_CONSULTATION'] },
      checkIn: { departmentId: { in: ['dept-1'] } },
      OR: [{ assignedDoctorId: 'doc-1' }, { assignedDoctorId: null }],
      patient: { deletedAt: null },
    });
  });

  it('opening a visit uses that filter, so a signed (READY_FOR_CHECKOUT/DONE) visit is "not found"', async () => {
    mockFindFirst.mockResolvedValue(null);
    await expect(getEncounterForDoctor('enc-old', 'clinic-A', ['dept-1'], 'doc-1')).rejects.toThrow(EncounterNotAccessibleError);
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: { id: 'enc-old', ...doctorQueueFilter('clinic-A', ['dept-1'], 'doc-1') },
    });
  });
});

describe('checkout SMS is sent directly, not through a separate visit-summary queue', () => {
  it('the job queue has no separate visit-summary SMS', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const queue = jest.requireActual('../../src/jobs/queue');
    expect(queue.enqueueVisitSummarySms).toBeUndefined();
    expect(queue.visitSummarySmsQueue).toBeUndefined();
  });
});

describe('notifiable diseases at signing', () => {
  const createMany = (prisma as unknown as { notifiableDiseaseCase: { createMany: jest.Mock } }).notifiableDiseaseCase.createMany;
  const { notifyNotifiableCases } = jest.requireMock('../../src/services/notifiableDiseaseService') as { notifyNotifiableCases: jest.Mock };
  const sign = (codes: { code: string; title: string }[]) =>
    submitConsultation({
      encounterId: 'enc-n',
      clinicId: 'clinic-A',
      departmentIds: ['dept-1'],
      staffId: 'staff-notif',
      diagnosis: '',
      diagnosisCodes: codes,
      prescriptionItems: [PARA],
      pin: '1234',
    });

  beforeEach(() => {
    createMany.mockReset();
    notifyNotifiableCases.mockClear();
    mockFindFirst.mockResolvedValue({ id: 'enc-n', status: 'IN_CONSULTATION' });
    mockFindActiveStaffById.mockResolvedValue(DOCTOR_STAFF);
    mockComparePin.mockResolvedValue(true);
    mockUpdate.mockResolvedValue({ id: 'enc-n', patientId: 'pat-1', status: 'READY_FOR_CHECKOUT' });
  });

  it('a cholera diagnosis records an immediately reportable case, in the same save, and alerts', async () => {
    const result = await sign([{ code: '1A00', title: 'Cholera' }]);
    expect(createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ diseaseId: 'cholera', reporting: 'IMMEDIATE', icd11Code: '1A00', patientId: 'pat-1', clinicId: 'clinic-A', diagnosedByStaffId: 'staff-notif' })],
        skipDuplicates: true,
      }),
    );
    expect(result.notifiable).toEqual([{ diseaseId: 'cholera', name: 'Cholera', reporting: 'IMMEDIATE', icd11Code: '1A00', ihr: 'ASSESS' }]);
    expect(notifyNotifiableCases).toHaveBeenCalledWith(expect.objectContaining({ clinicId: 'clinic-A', encounterId: 'enc-n' }));
  });

  it('a subcode matches its disease (1F40.Z -> malaria, weekly)', async () => {
    const result = await sign([{ code: '1F40.Z', title: 'Malaria due to Plasmodium falciparum, unspecified' }]);
    expect(result.notifiable).toEqual([expect.objectContaining({ diseaseId: 'malaria', reporting: 'WEEKLY', icd11Code: '1F40.Z' })]);
  });

  it('a diagnosis that is not notifiable records nothing', async () => {
    const result = await sign([{ code: 'BA00', title: 'Essential hypertension' }]);
    expect(createMany).not.toHaveBeenCalled();
    expect(result.notifiable).toEqual([]);
  });
});

describe('structured prescriptions and the allergy check at signing', () => {
  const rxCreate = (prisma as unknown as { prescriptionItem: { createMany: jest.Mock } }).prescriptionItem.createMany;
  const { listAllergiesForClinic } = jest.requireMock('../../src/services/allergyService') as { listAllergiesForClinic: jest.Mock };
  const AMOX = { ...PARA, productCode: 'GE10151', drugName: 'Amoxicillin 250 mg/Clavulanic acid 125 mg Oral Tablet', instructionCodes: [] };
  const penicillin = { id: 'al-1', category: 'MEDICATION', substance: 'Penicillin', removedAt: null };
  const sign = (items: typeof PARA[]) =>
    submitConsultation({
      encounterId: 'enc-rx',
      clinicId: 'clinic-A',
      departmentIds: ['dept-1'],
      staffId: 'staff-rx',
      diagnosis: '',
      diagnosisCodes: [{ code: '1E32', title: 'Influenza, virus not identified' }],
      prescriptionItems: items,
      prescriptionAdvice: 'Drink plenty of fluids',
      pin: '1234',
    });

  beforeEach(() => {
    rxCreate.mockReset();
    mockFindFirst.mockResolvedValue({ id: 'enc-rx', patientId: 'pat-1', status: 'IN_CONSULTATION' });
    mockFindActiveStaffById.mockResolvedValue(DOCTOR_STAFF);
    mockComparePin.mockResolvedValue(true);
    mockUpdate.mockResolvedValue({ id: 'enc-rx', patientId: 'pat-1', status: 'READY_FOR_CHECKOUT' });
    listAllergiesForClinic.mockResolvedValue({ allergies: [], hiddenElsewhere: false });
  });

  it('saves one row per medicine and writes the readable prescription text from them', async () => {
    await sign([PARA]);
    expect(mockUpdate.mock.lastCall[0].data.prescription).toBe(
      'Paracetamol 500 mg Oral Tablet: 2 tablets 3 times a day for 3 days (18 tablets). Take with or after food.\nDrink plenty of fluids',
    );
    expect(rxCreate).toHaveBeenCalledWith({
      data: [expect.objectContaining({ encounterId: 'enc-rx', position: 0, productCode: 'GE10177', instructionCodes: 'TAKE-WITH-OR-AFTER-FOOD', allergyOverrideReason: null })],
    });
  });

  it('no medicine is allowed: no prescription text, no reference, and the advice goes with the care plan', async () => {
    await sign([]);
    const data = mockUpdate.mock.lastCall[0].data;
    expect(data.prescription).toBeNull();
    expect(data.prescriptionRef).toBeUndefined();
    expect(data.carePlan).toBe('Advice: Drink plenty of fluids');
    expect(data.status).toBe('READY_FOR_CHECKOUT');
  });

  it('a penicillin allergy blocks co-amoxiclav until the doctor gives a reason, and the PIN is not even checked', async () => {
    listAllergiesForClinic.mockResolvedValue({ allergies: [penicillin], hiddenElsewhere: false });
    mockComparePin.mockClear();
    await expect(sign([PARA, AMOX])).rejects.toMatchObject({ conflicts: [expect.objectContaining({ index: 1, allergyId: 'al-1' })] });
    expect(mockComparePin).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'enc-rx' } }));
  });

  it('with a reason it is signed, the reason is kept on that line only, and the override is audit-logged (IDs only)', async () => {
    listAllergiesForClinic.mockResolvedValue({ allergies: [penicillin], hiddenElsewhere: false });
    await sign([{ ...PARA, allergyOverrideReason: 'not needed' }, { ...AMOX, allergyOverrideReason: 'Reaction was mild; benefits outweigh' }]);
    const rows = rxCreate.mock.lastCall[0].data;
    expect(rows[0].allergyOverrideReason).toBeNull();
    expect(rows[1].allergyOverrideReason).toBe('Reaction was mild; benefits outweigh');
    expect(mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PRESCRIPTION_ALLERGY_OVERRIDDEN', entityId: 'enc-rx', metadata: { lines: 1, allergyIds: ['al-1'] } }),
    );
  });

  it('food and removed allergies are not checked against medicines', async () => {
    listAllergiesForClinic.mockResolvedValue({
      allergies: [
        { id: 'al-2', category: 'FOOD', substance: 'Amoxicillin', removedAt: null },
        { ...penicillin, removedAt: new Date() },
      ],
      hiddenElsewhere: false,
    });
    await expect(sign([AMOX])).resolves.toBeTruthy();
  });
});
