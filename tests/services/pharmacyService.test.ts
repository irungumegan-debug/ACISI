/** Pharmacy: send at checkout, pharmacy queue, dispensed / partly dispensed, verification by reference. */
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/services/realtimeEvents', () => ({ publishQueueChanged: jest.fn() }));
jest.mock('../../src/db/prisma', () => {
  const prisma = {
    clinic: { findUnique: jest.fn(), update: jest.fn() },
    staff: { count: jest.fn(async () => 1) },
    encounter: { findFirst: jest.fn(), findUnique: jest.fn(), updateMany: jest.fn() },
    pharmacyOrder: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(async () => []), updateMany: jest.fn() },
    prescriptionItem: { update: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));
  return { prisma };
});

import { Prisma } from '@prisma/client';
import { prisma } from '../../src/db/prisma';
import { recordAuditEvent } from '../../src/services/auditService';
import { publishQueueChanged } from '../../src/services/realtimeEvents';
import {
  completePharmacyOrder,
  ensurePrescriptionRef,
  getPharmacyQueue,
  patientPrescriptionStatus,
  sendToPharmacy,
  verifyPrescription,
} from '../../src/services/pharmacyService';
import { generatePrescriptionRef, normalisePrescriptionRef } from '../../src/utils/idCodes';

const db = prisma as unknown as {
  clinic: { findUnique: jest.Mock; update: jest.Mock };
  encounter: { findFirst: jest.Mock; findUnique: jest.Mock; updateMany: jest.Mock };
  pharmacyOrder: { create: jest.Mock; findFirst: jest.Mock; findMany: jest.Mock; updateMany: jest.Mock };
  prescriptionItem: { update: jest.Mock };
};
const audit = recordAuditEvent as jest.Mock;

const amox = {
  id: 'rx-1', drugName: 'Amoxicillin 500 mg Oral Capsule', doseValue: 1, doseUnit: 'UM10032', route: 'RT10025', frequency: 'TDS',
  durationDays: 5, quantity: 15, quantityUnit: 'UM10032', instructionCodes: null, instructions: null, dispenseStatus: null,
};
const para = { ...amox, id: 'rx-2', drugName: 'Paracetamol 500 mg Oral Tablet', doseValue: 2, doseUnit: 'UM10415', quantity: 30, quantityUnit: 'UM10415' };

function orderRow(status = 'SENT') {
  return {
    id: 'po-1',
    clinicId: 'c1',
    status,
    sentAt: new Date('2026-12-03T08:00:00Z'),
    sentByStaff: { name: 'Front Desk' },
    dispensedAt: null,
    dispensedByStaff: null,
    pharmacyNote: null,
    encounter: {
      patientId: 'p1',
      checkInId: 'ci-1',
      consultedAt: new Date('2026-12-03T07:30:00Z'),
      createdAt: new Date('2026-12-03T07:00:00Z'),
      prescriptionRef: 'RX-ABCD-EFGH',
      consultedByStaff: { name: 'Dr Achieng' },
      patient: { firstName: 'Wanjiru', lastName: 'Kamau', patientCode: 'ACI-7F2K' },
      prescriptionItems: [amox, para],
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  db.clinic.findUnique.mockResolvedValue({ pharmacyEnabled: true });
});

describe('prescription reference', () => {
  it('looks like RX-XXXX-XXXX and reads back however it is typed', () => {
    const ref = generatePrescriptionRef();
    expect(ref).toMatch(/^RX-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(normalisePrescriptionRef(` rx ${ref.slice(3).toLowerCase()} `)).toBe(ref);
    expect(normalisePrescriptionRef('RX-123')).toBeNull();
  });

  it('keeps an existing reference; gives an older visit one, trying again on a clash', async () => {
    db.encounter.findUnique.mockResolvedValueOnce({ prescriptionRef: 'RX-AAAA-BBBB' });
    expect(await ensurePrescriptionRef('e1')).toBe('RX-AAAA-BBBB');
    db.encounter.findUnique.mockResolvedValueOnce({ prescriptionRef: null }).mockResolvedValueOnce({ prescriptionRef: null }).mockResolvedValueOnce({ prescriptionRef: 'RX-CCCC-DDDD' });
    db.encounter.updateMany.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' })).mockResolvedValueOnce({ count: 1 });
    expect(await ensurePrescriptionRef('e2')).toBe('RX-CCCC-DDDD');
    expect(db.encounter.updateMany.mock.calls[0][0].where).toEqual({ id: 'e2', prescriptionRef: null });
  });
});

describe('front desk: Send to pharmacy', () => {
  const visit = { id: 'e1', status: 'READY_FOR_CHECKOUT', checkInId: 'ci-1', patientId: 'p1', pharmacyOrder: null, _count: { prescriptionItems: 2 } };

  it('a clinic without a pharmacy is refused (checkout unchanged)', async () => {
    db.clinic.findUnique.mockResolvedValue({ pharmacyEnabled: false });
    await expect(sendToPharmacy({ encounterId: 'e1', clinicId: 'c1', staffId: 's1' })).rejects.toMatchObject({ status: 409 });
    expect(db.pharmacyOrder.create).not.toHaveBeenCalled();
  });

  it('only this clinic’s visits, only after the doctor signed, only with medicines, only once', async () => {
    db.encounter.findFirst.mockResolvedValueOnce(null);
    await expect(sendToPharmacy({ encounterId: 'e1', clinicId: 'c1', staffId: 's1' })).rejects.toMatchObject({ status: 404 });
    expect(db.encounter.findFirst.mock.calls[0][0].where).toEqual({ id: 'e1', clinicId: 'c1', patient: { deletedAt: null } });

    db.encounter.findFirst.mockResolvedValueOnce({ ...visit, status: 'IN_CONSULTATION' });
    await expect(sendToPharmacy({ encounterId: 'e1', clinicId: 'c1', staffId: 's1' })).rejects.toThrow(/finished/);
    db.encounter.findFirst.mockResolvedValueOnce({ ...visit, _count: { prescriptionItems: 0 } });
    await expect(sendToPharmacy({ encounterId: 'e1', clinicId: 'c1', staffId: 's1' })).rejects.toThrow(/no prescribed medicines/);
    db.encounter.findFirst.mockResolvedValueOnce({ ...visit, pharmacyOrder: { id: 'po-0' } });
    await expect(sendToPharmacy({ encounterId: 'e1', clinicId: 'c1', staffId: 's1' })).rejects.toThrow(/already/);
  });

  it('creates the order, gives it a reference, logs it and refreshes the queues', async () => {
    db.encounter.findFirst.mockResolvedValueOnce(visit).mockResolvedValueOnce({ id: 'e1', pharmacyOrder: orderRow(), _count: { prescriptionItems: 2 } });
    db.encounter.findUnique.mockResolvedValue({ prescriptionRef: 'RX-ABCD-EFGH' });
    db.pharmacyOrder.create.mockResolvedValue({ id: 'po-1' });
    const v = await sendToPharmacy({ encounterId: 'e1', clinicId: 'c1', staffId: 's1' });
    expect(db.pharmacyOrder.create).toHaveBeenCalledWith({ data: { encounterId: 'e1', clinicId: 'c1', sentByStaffId: 's1' } });
    expect(v).toMatchObject({ pharmacyEnabled: true, hasPrescription: true, order: { status: 'SENT', sentByName: 'Front Desk' } });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'PRESCRIPTION_SENT_TO_PHARMACY', entityId: 'po-1', metadata: { encounterId: 'e1', patientId: 'p1', itemCount: 2 } }));
    expect(publishQueueChanged).toHaveBeenCalledWith({ checkInId: 'ci-1', clinicId: 'c1' });
  });
});

describe('pharmacist', () => {
  it('queue: own clinic only, waiting oldest first; name, ACISI ID, doctor, medicines; no phone or diagnosis', async () => {
    db.pharmacyOrder.findMany.mockResolvedValueOnce([orderRow()]).mockResolvedValueOnce([]);
    const q = await getPharmacyQueue('c1');
    expect(db.pharmacyOrder.findMany.mock.calls[0][0]).toMatchObject({ where: { clinicId: 'c1', status: 'SENT' }, orderBy: { sentAt: 'asc' } });
    // Deleted patients never appear, waiting or done.
    expect(db.pharmacyOrder.findMany.mock.calls[0][0].where.encounter).toEqual({ patient: { deletedAt: null } });
    expect(db.pharmacyOrder.findMany.mock.calls[1][0].where.encounter).toEqual({ patient: { deletedAt: null } });
    expect(q.waiting[0]).toEqual({
      orderId: 'po-1',
      status: 'SENT',
      sentAt: expect.any(Date),
      patientName: 'Wanjiru Kamau',
      patientCode: 'ACI-7F2K',
      doctorName: 'Dr Achieng',
      prescribedAt: new Date('2026-12-03T07:30:00Z'),
      drugNames: ['Amoxicillin 500 mg Oral Capsule', 'Paracetamol 500 mg Oral Tablet'],
      dispensedAt: null,
    });
    const select = JSON.stringify(db.pharmacyOrder.findMany.mock.calls[0][0].include);
    expect(select).not.toMatch(/phone|diagnos/i);
  });

  it('Mark as dispensed: every medicine given, by whom and when', async () => {
    db.pharmacyOrder.findFirst.mockResolvedValueOnce(orderRow()).mockResolvedValueOnce({ ...orderRow('DISPENSED'), dispensedByStaff: { name: 'Pharm One' }, dispensedAt: new Date() });
    db.pharmacyOrder.updateMany.mockResolvedValue({ count: 1 });
    const out = await completePharmacyOrder({ orderId: 'po-1', clinicId: 'c1', staffId: 'ph-1', outcome: 'DISPENSED' });
    expect(db.pharmacyOrder.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'po-1', status: 'SENT' },
      data: { status: 'DISPENSED', dispensedByStaffId: 'ph-1', dispensedAt: expect.any(Date), pharmacyNote: null },
    });
    expect(db.prescriptionItem.update.mock.calls.map((c) => [c[0].where.id, c[0].data.dispenseStatus, c[0].data.dispensedQuantity, c[0].data.dispensedByStaffId])).toEqual([
      ['rx-1', 'DISPENSED', 15, 'ph-1'],
      ['rx-2', 'DISPENSED', 30, 'ph-1'],
    ]);
    expect(out).toMatchObject({ status: 'DISPENSED', dispensedByName: 'Pharm One', drugs: [{ dose: '1 capsule', frequency: '3 times a day', duration: '5 days' }, {}] });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'PHARMACY_ORDER_DISPENSED', metadata: { patientId: 'p1', itemCount: 2, notGivenCount: 0 } }));
  });

  it('Partly dispensed needs the medicines not given and a note', async () => {
    db.pharmacyOrder.findFirst.mockResolvedValue(orderRow());
    await expect(completePharmacyOrder({ orderId: 'po-1', clinicId: 'c1', staffId: 'ph-1', outcome: 'PARTLY_DISPENSED', note: 'x' })).rejects.toThrow(/Tick/);
    await expect(completePharmacyOrder({ orderId: 'po-1', clinicId: 'c1', staffId: 'ph-1', outcome: 'PARTLY_DISPENSED', notGivenItemIds: ['rx-1'] })).rejects.toThrow(/note/);
    await expect(completePharmacyOrder({ orderId: 'po-1', clinicId: 'c1', staffId: 'ph-1', outcome: 'PARTLY_DISPENSED', notGivenItemIds: ['other'], note: 'x' })).rejects.toThrow(/not on this/);

    db.pharmacyOrder.updateMany.mockResolvedValue({ count: 1 });
    await completePharmacyOrder({ orderId: 'po-1', clinicId: 'c1', staffId: 'ph-1', outcome: 'PARTLY_DISPENSED', notGivenItemIds: ['rx-1'], note: ' Amoxicillin out of stock ' });
    expect(db.pharmacyOrder.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'PARTLY_DISPENSED', pharmacyNote: 'Amoxicillin out of stock' });
    expect(db.prescriptionItem.update.mock.calls.map((c) => [c[0].where.id, c[0].data.dispenseStatus, c[0].data.dispensedQuantity])).toEqual([
      ['rx-1', 'NOT_DISPENSED', null],
      ['rx-2', 'DISPENSED', 30],
    ]);
    // The note never goes into the audit log (ids and counts only).
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/out of stock/);
  });

  it('marked once only; another clinic’s order is not found', async () => {
    db.pharmacyOrder.findFirst.mockResolvedValueOnce(orderRow('DISPENSED'));
    await expect(completePharmacyOrder({ orderId: 'po-1', clinicId: 'c1', staffId: 'ph-1', outcome: 'DISPENSED' })).rejects.toMatchObject({ status: 409 });
    db.pharmacyOrder.findFirst.mockResolvedValueOnce(null);
    await expect(completePharmacyOrder({ orderId: 'po-1', clinicId: 'c2', staffId: 'ph-1', outcome: 'DISPENSED' })).rejects.toMatchObject({ status: 404 });
    expect(db.pharmacyOrder.findFirst.mock.calls[1][0].where).toEqual({ id: 'po-1', clinicId: 'c2', encounter: { patient: { deletedAt: null } } });
  });

  it('two pharmacists at once: the second is refused and nothing else changes', async () => {
    db.pharmacyOrder.findFirst.mockResolvedValue(orderRow());
    db.pharmacyOrder.updateMany.mockResolvedValue({ count: 0 });
    await expect(completePharmacyOrder({ orderId: 'po-1', clinicId: 'c1', staffId: 'ph-1', outcome: 'DISPENSED' })).rejects.toMatchObject({ status: 409 });
    expect(db.prescriptionItem.update).not.toHaveBeenCalled();
  });
});

describe('verify by reference', () => {
  it('the issuing clinic finds it; anyone else gets "not found"; both are logged', async () => {
    db.encounter.findFirst.mockResolvedValueOnce({
      id: 'e1',
      patientId: 'p1',
      prescriptionRef: 'RX-ABCD-EFGH',
      consultedAt: new Date('2026-12-03T07:30:00Z'),
      createdAt: new Date(),
      clinic: { name: 'Sunrise' },
      consultedByStaff: { name: 'Dr Achieng' },
      patient: { firstName: 'Wanjiru', lastName: 'Kamau', patientCode: 'ACI-7F2K' },
      prescriptionItems: [amox],
      pharmacyOrder: null,
    });
    const v = await verifyPrescription({ ref: 'rx abcd efgh', clinicId: 'c1', staffId: 's1' });
    expect(db.encounter.findFirst.mock.calls[0][0].where).toEqual({ prescriptionRef: 'RX-ABCD-EFGH', clinicId: 'c1' });
    expect(v).toMatchObject({ clinicName: 'Sunrise', patientCode: 'ACI-7F2K', doctorName: 'Dr Achieng', drugs: [{ drugName: 'Amoxicillin 500 mg Oral Capsule' }] });
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'PRESCRIPTION_VERIFIED', entityId: 'e1' }));

    db.encounter.findFirst.mockResolvedValueOnce(null);
    await expect(verifyPrescription({ ref: 'RX-ABCD-EFGH', clinicId: 'c2', staffId: 's9' })).rejects.toMatchObject({ status: 404 });
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'PRESCRIPTION_VERIFY_NOT_FOUND', clinicId: 'c2' }));
  });
});

it('patient status: Sent to pharmacy -> Dispensed / Partly dispensed', () => {
  expect(patientPrescriptionStatus(null)).toBeNull();
  expect(patientPrescriptionStatus({ status: 'SENT' })).toBe('SENT_TO_PHARMACY');
  expect(patientPrescriptionStatus({ status: 'DISPENSED' })).toBe('DISPENSED');
  expect(patientPrescriptionStatus({ status: 'PARTLY_DISPENSED' })).toBe('PARTLY_DISPENSED');
});
