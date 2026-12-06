import { PharmacyOrderStatus, Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { generatePrescriptionRef, normalisePrescriptionRef } from '../utils/idCodes';
import { recordAuditEvent } from './auditService';
import { PrescriptionDrugView, toPrescriptionDrugView } from './prescriptionService';
import { publishQueueChanged } from './realtimeEvents';
import { callVisitTicket, syncVisitTicket } from '../qms/visitTicket';

/**
 * The clinic's own pharmacy, built like the lab (labService):
 *
 * - A clinic admin switches the pharmacy on (Settings -> Pharmacy). Off, the
 *   default: checkout works exactly as before and "Send to pharmacy" is
 *   hidden (and refused on the server).
 * - The doctor's signed e-prescription shows at checkout; front desk clicks
 *   "Send to pharmacy", which puts it in the clinic's pharmacy queue. The
 *   visit's own status is not touched (checkout is never blocked).
 * - A pharmacist (PHARMACIST role, signs up with the clinic's invite code
 *   like a lab technician) opens it and marks it dispensed, or partly
 *   dispensed with a note (e.g. a medicine out of stock). Who and when is
 *   recorded on the order and on each medicine (the same fields checkout
 *   dispensing uses, so FHIR MedicationDispense keeps working).
 * - The patient sees "Sent to pharmacy" -> "Dispensed" / "Partly dispensed"
 *   on their own records.
 *
 * Who sees what:
 * - Pharmacist: only prescriptions sent to their own clinic's pharmacy, with
 *   the patient's name and ACISI ID, the prescribing doctor and date. Never
 *   the diagnosis, history, phone number or bill.
 * - Front desk: the order's status on the checkout page, and "Verify a
 *   prescription" by reference number (own clinic's prescriptions only).
 * Every send, open, dispense and verification is audit-logged with IDs only.
 */

export const PHARMACY_NOTE_MAX = 500;

export class PharmacyError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 404 | 409 = 400,
  ) {
    super(message);
    this.name = 'PharmacyError';
  }
}

const SENDABLE_VISIT_STATUSES = ['READY_FOR_CHECKOUT', 'DONE'] as const;

// --- Prescription reference --------------------------------------------------------

/**
 * The visit's prescription reference, creating one if the visit has none yet
 * (visits signed before references existed). A clash with another visit's
 * reference (practically impossible) just tries a new one.
 */
export async function ensurePrescriptionRef(encounterId: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await prisma.encounter.findUnique({ where: { id: encounterId }, select: { prescriptionRef: true } });
    if (!current) throw new PharmacyError('Visit not found', 404);
    if (current.prescriptionRef) return current.prescriptionRef;
    try {
      await prisma.encounter.updateMany({ where: { id: encounterId, prescriptionRef: null }, data: { prescriptionRef: generatePrescriptionRef() } });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
    }
  }
  throw new PharmacyError('Could not create a prescription reference. Try again.', 409);
}

// --- Clinic setting (admin) ----------------------------------------------------------

export async function isPharmacyEnabled(clinicId: string): Promise<boolean> {
  const clinic = await prisma.clinic.findUnique({ where: { id: clinicId }, select: { pharmacyEnabled: true } });
  return clinic?.pharmacyEnabled ?? false;
}

export interface PharmacySetting {
  enabled: boolean;
  /** Active pharmacist accounts at the clinic (they sign up with the invite code). */
  pharmacistCount: number;
}

export async function getPharmacySetting(clinicId: string): Promise<PharmacySetting> {
  const [enabled, pharmacistCount] = await Promise.all([
    isPharmacyEnabled(clinicId),
    prisma.staff.count({ where: { clinicId, role: 'PHARMACIST', isActive: true } }),
  ]);
  return { enabled, pharmacistCount };
}

export async function setPharmacyEnabled(input: { clinicId: string; staffId: string; enabled: boolean }): Promise<PharmacySetting> {
  await prisma.clinic.update({ where: { id: input.clinicId }, data: { pharmacyEnabled: input.enabled, pharmacyChangedAt: new Date() } });
  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: input.staffId,
    staffId: input.staffId,
    clinicId: input.clinicId,
    action: input.enabled ? 'PHARMACY_ENABLED' : 'PHARMACY_DISABLED',
    entityType: 'Clinic',
    entityId: input.clinicId,
  });
  return getPharmacySetting(input.clinicId);
}

// --- Views ----------------------------------------------------------------------------

export interface PharmacyOrderStatusView {
  id: string;
  status: PharmacyOrderStatus;
  sentAt: Date;
  sentByName: string;
  dispensedAt: Date | null;
  dispensedByName: string | null;
  note: string | null;
}

const orderStatusInclude = {
  sentByStaff: { select: { name: true } },
  dispensedByStaff: { select: { name: true } },
} satisfies Prisma.PharmacyOrderInclude;

type OrderForStatus = Prisma.PharmacyOrderGetPayload<{ include: typeof orderStatusInclude }>;

function toStatusView(o: OrderForStatus): PharmacyOrderStatusView {
  return {
    id: o.id,
    status: o.status,
    sentAt: o.sentAt,
    sentByName: o.sentByStaff.name,
    dispensedAt: o.dispensedAt,
    dispensedByName: o.dispensedByStaff?.name ?? null,
    note: o.pharmacyNote,
  };
}

export interface CheckoutPharmacyView {
  /** The clinic has a pharmacy: show "Send to pharmacy". */
  pharmacyEnabled: boolean;
  /** The visit has a signed structured prescription that can be sent. */
  hasPrescription: boolean;
  /** Already sent: its status. */
  order: PharmacyOrderStatusView | null;
}

/** Front desk's checkout page: can this prescription go to the pharmacy, and where is it now? */
export async function getCheckoutPharmacy(encounterId: string, clinicId: string): Promise<CheckoutPharmacyView> {
  const encounter = await prisma.encounter.findFirst({
    where: { id: encounterId, clinicId },
    select: { id: true, pharmacyOrder: { include: orderStatusInclude }, _count: { select: { prescriptionItems: true } } },
  });
  if (!encounter) throw new PharmacyError('Visit not found', 404);
  return {
    pharmacyEnabled: await isPharmacyEnabled(clinicId),
    hasPrescription: encounter._count.prescriptionItems > 0,
    order: encounter.pharmacyOrder ? toStatusView(encounter.pharmacyOrder) : null,
  };
}

// --- Front desk: send -----------------------------------------------------------------

export async function sendToPharmacy(input: { encounterId: string; clinicId: string; staffId: string }): Promise<CheckoutPharmacyView> {
  if (!(await isPharmacyEnabled(input.clinicId))) throw new PharmacyError('Your clinic has no pharmacy set up in ACISI', 409);
  const encounter = await prisma.encounter.findFirst({
    where: { id: input.encounterId, clinicId: input.clinicId, patient: { deletedAt: null } },
    select: { id: true, status: true, checkInId: true, patientId: true, pharmacyOrder: { select: { id: true } }, _count: { select: { prescriptionItems: true } } },
  });
  if (!encounter) throw new PharmacyError('Visit not found', 404);
  if (!(SENDABLE_VISIT_STATUSES as readonly string[]).includes(encounter.status)) {
    throw new PharmacyError('The prescription can be sent once the doctor has finished with this patient', 409);
  }
  if (encounter._count.prescriptionItems === 0) throw new PharmacyError('This visit has no prescribed medicines to send', 409);
  if (encounter.pharmacyOrder) throw new PharmacyError('This prescription is already with the pharmacy', 409);

  await ensurePrescriptionRef(encounter.id);
  let order;
  try {
    order = await prisma.pharmacyOrder.create({ data: { encounterId: encounter.id, clinicId: input.clinicId, sentByStaffId: input.staffId } });
  } catch (err) {
    // Two clicks (or two screens): the unique encounterId keeps it to one.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new PharmacyError('This prescription is already with the pharmacy', 409);
    throw err;
  }
  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: input.staffId,
    staffId: input.staffId,
    clinicId: input.clinicId,
    action: 'PRESCRIPTION_SENT_TO_PHARMACY',
    entityType: 'PharmacyOrder',
    entityId: order.id,
    metadata: { encounterId: encounter.id, patientId: encounter.patientId, itemCount: encounter._count.prescriptionItems },
  });
  publishQueueChanged({ checkInId: encounter.checkInId, clinicId: input.clinicId });
  await syncVisitTicket(encounter.id);
  return getCheckoutPharmacy(encounter.id, input.clinicId);
}

// --- Pharmacist -----------------------------------------------------------------------

export interface PharmacyQueueItem {
  orderId: string;
  status: PharmacyOrderStatus;
  sentAt: Date;
  patientName: string;
  patientCode: string;
  doctorName: string | null;
  prescribedAt: Date;
  drugNames: string[];
  dispensedAt: Date | null;
}

const queueInclude = {
  encounter: {
    select: {
      consultedAt: true,
      createdAt: true,
      consultedByStaff: { select: { name: true } },
      patient: { select: { firstName: true, lastName: true, patientCode: true } },
      prescriptionItems: { orderBy: { position: 'asc' }, select: { drugName: true } },
    },
  },
} satisfies Prisma.PharmacyOrderInclude;

/**
 * The clinic's pharmacy queue: prescriptions waiting (oldest first), then
 * the ones finished in the last 24 hours (newest first). Only what the
 * pharmacy needs: no phone, no diagnosis.
 */
export async function getPharmacyQueue(clinicId: string, now: Date = new Date()): Promise<{ waiting: PharmacyQueueItem[]; done: PharmacyQueueItem[] }> {
  const [waiting, done] = await Promise.all([
    // A deleted patient's prescriptions stay on record but leave the queue.
    prisma.pharmacyOrder.findMany({ where: { clinicId, status: 'SENT', encounter: { patient: { deletedAt: null } } }, orderBy: { sentAt: 'asc' }, include: queueInclude }),
    prisma.pharmacyOrder.findMany({
      where: { clinicId, status: { not: 'SENT' }, encounter: { patient: { deletedAt: null } }, dispensedAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) } },
      orderBy: { dispensedAt: 'desc' },
      take: 50,
      include: queueInclude,
    }),
  ]);
  const view = (o: Prisma.PharmacyOrderGetPayload<{ include: typeof queueInclude }>): PharmacyQueueItem => ({
    orderId: o.id,
    status: o.status,
    sentAt: o.sentAt,
    patientName: `${o.encounter.patient.firstName} ${o.encounter.patient.lastName}`.trim(),
    patientCode: o.encounter.patient.patientCode,
    doctorName: o.encounter.consultedByStaff?.name ?? null,
    prescribedAt: o.encounter.consultedAt ?? o.encounter.createdAt,
    drugNames: o.encounter.prescriptionItems.map((i) => i.drugName),
    dispensedAt: o.dispensedAt,
  });
  return { waiting: waiting.map(view), done: done.map(view) };
}

export interface PharmacyOrderDetail extends PharmacyOrderStatusView {
  patientName: string;
  patientCode: string;
  doctorName: string | null;
  prescribedAt: Date;
  prescriptionRef: string | null;
  drugs: PrescriptionDrugView[];
}

const detailInclude = {
  ...orderStatusInclude,
  encounter: {
    select: {
      patientId: true,
      checkInId: true,
      consultedAt: true,
      createdAt: true,
      prescriptionRef: true,
      consultedByStaff: { select: { name: true } },
      patient: { select: { firstName: true, lastName: true, patientCode: true } },
      prescriptionItems: { orderBy: { position: 'asc' } },
    },
  },
} satisfies Prisma.PharmacyOrderInclude;

type OrderDetail = Prisma.PharmacyOrderGetPayload<{ include: typeof detailInclude }>;

async function findOrder(orderId: string, clinicId: string): Promise<OrderDetail> {
  const order = await prisma.pharmacyOrder.findFirst({ where: { id: orderId, clinicId, encounter: { patient: { deletedAt: null } } }, include: detailInclude });
  if (!order) throw new PharmacyError('Prescription not found', 404);
  return order;
}

function toDetail(o: OrderDetail): PharmacyOrderDetail {
  return {
    ...toStatusView(o),
    patientName: `${o.encounter.patient.firstName} ${o.encounter.patient.lastName}`.trim(),
    patientCode: o.encounter.patient.patientCode,
    doctorName: o.encounter.consultedByStaff?.name ?? null,
    prescribedAt: o.encounter.consultedAt ?? o.encounter.createdAt,
    prescriptionRef: o.encounter.prescriptionRef,
    drugs: o.encounter.prescriptionItems.map(toPrescriptionDrugView),
  };
}

/** A pharmacist opening a prescription from the queue (own clinic only). Every opening is audit-logged. */
export async function openPharmacyOrder(orderId: string, clinicId: string, staffId: string): Promise<PharmacyOrderDetail> {
  const order = await findOrder(orderId, clinicId);
  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: staffId,
    staffId,
    clinicId,
    action: 'PHARMACY_ORDER_OPENED',
    entityType: 'PharmacyOrder',
    entityId: order.id,
    metadata: { patientId: order.encounter.patientId },
  });
  if (order.status === 'SENT') await callVisitTicket(order.encounterId, staffId, 'PHARMACY', 'the Pharmacy');
  return toDetail(order);
}

export interface CompletePharmacyOrderInput {
  orderId: string;
  clinicId: string;
  staffId: string;
  outcome: 'DISPENSED' | 'PARTLY_DISPENSED';
  /** Partly dispensed: the medicines NOT given (at least one). */
  notGivenItemIds?: string[];
  /** Required for partly dispensed (e.g. "Amoxicillin out of stock"); optional otherwise. */
  note?: string | null;
}

/**
 * "Mark as dispensed" / "Partly dispensed". Once only: a finished order
 * can't be changed (a mistake is noted in the patient's file instead, like
 * signed lab results). Each medicine records given / not given, by whom and
 * when.
 */
export async function completePharmacyOrder(input: CompletePharmacyOrderInput): Promise<PharmacyOrderDetail> {
  const order = await findOrder(input.orderId, input.clinicId);
  if (order.status !== 'SENT') throw new PharmacyError('This prescription has already been marked', 409);

  const note = input.note?.trim() || null;
  if (note && note.length > PHARMACY_NOTE_MAX) throw new PharmacyError(`Keep the note under ${PHARMACY_NOTE_MAX} characters`);
  const itemIds = new Set(order.encounter.prescriptionItems.map((i) => i.id));
  const notGiven = new Set(input.outcome === 'PARTLY_DISPENSED' ? (input.notGivenItemIds ?? []) : []);
  if (input.outcome === 'PARTLY_DISPENSED') {
    if (notGiven.size === 0) throw new PharmacyError('Tick the medicines that were not given');
    if (!note) throw new PharmacyError('Add a note saying what was not given and why (e.g. out of stock)');
    for (const id of notGiven) if (!itemIds.has(id)) throw new PharmacyError('That medicine is not on this prescription');
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    // Conditional: two pharmacists (or two clicks) can't both mark it.
    const done = await tx.pharmacyOrder.updateMany({
      where: { id: order.id, status: 'SENT' },
      data: { status: input.outcome, dispensedByStaffId: input.staffId, dispensedAt: now, pharmacyNote: note },
    });
    if (done.count === 0) throw new PharmacyError('This prescription has already been marked', 409);
    for (const item of order.encounter.prescriptionItems) {
      const given = !notGiven.has(item.id);
      await tx.prescriptionItem.update({
        where: { id: item.id },
        data: {
          dispenseStatus: given ? 'DISPENSED' : 'NOT_DISPENSED',
          dispensedQuantity: given ? item.quantity : null,
          dispensedAt: now,
          dispensedByStaffId: input.staffId,
        },
      });
    }
  });

  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: input.staffId,
    staffId: input.staffId,
    clinicId: input.clinicId,
    action: input.outcome === 'DISPENSED' ? 'PHARMACY_ORDER_DISPENSED' : 'PHARMACY_ORDER_PARTLY_DISPENSED',
    entityType: 'PharmacyOrder',
    entityId: order.id,
    metadata: { patientId: order.encounter.patientId, itemCount: itemIds.size, notGivenCount: notGiven.size },
  });
  publishQueueChanged({ checkInId: order.encounter.checkInId, clinicId: input.clinicId });
  // Queue ticket: done if the visit is checked out, else back to the cashier.
  await syncVisitTicket(order.encounterId);
  return toDetail(await findOrder(order.id, input.clinicId));
}

// --- Verification by reference (issuing clinic only) ------------------------------------

export interface VerifiedPrescription {
  prescriptionRef: string;
  clinicName: string;
  patientName: string;
  patientCode: string;
  doctorName: string | null;
  prescribedAt: Date;
  drugs: PrescriptionDrugView[];
  pharmacy: PharmacyOrderStatusView | null;
}

/**
 * Staff at the issuing clinic checking a prescription someone shows them (or
 * an outside pharmacy reads out over the phone). Another clinic's reference
 * answers "not found", exactly like one that doesn't exist. Audit-logged
 * either way.
 */
export async function verifyPrescription(input: { ref: string; clinicId: string; staffId: string }): Promise<VerifiedPrescription> {
  const ref = normalisePrescriptionRef(input.ref);
  const encounter = ref
    ? await prisma.encounter.findFirst({
        where: { prescriptionRef: ref, clinicId: input.clinicId },
        include: {
          clinic: { select: { name: true } },
          consultedByStaff: { select: { name: true } },
          patient: { select: { firstName: true, lastName: true, patientCode: true } },
          prescriptionItems: { orderBy: { position: 'asc' } },
          pharmacyOrder: { include: orderStatusInclude },
        },
      })
    : null;
  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: input.staffId,
    staffId: input.staffId,
    clinicId: input.clinicId,
    action: encounter ? 'PRESCRIPTION_VERIFIED' : 'PRESCRIPTION_VERIFY_NOT_FOUND',
    entityType: 'Encounter',
    entityId: encounter?.id,
    metadata: encounter ? { patientId: encounter.patientId } : undefined,
  });
  if (!encounter || !encounter.prescriptionRef) throw new PharmacyError('No prescription with that reference was issued by your clinic', 404);
  return {
    prescriptionRef: encounter.prescriptionRef,
    clinicName: encounter.clinic.name,
    patientName: `${encounter.patient.firstName} ${encounter.patient.lastName}`.trim(),
    patientCode: encounter.patient.patientCode,
    doctorName: encounter.consultedByStaff?.name ?? null,
    prescribedAt: encounter.consultedAt ?? encounter.createdAt,
    drugs: encounter.prescriptionItems.map(toPrescriptionDrugView),
    pharmacy: encounter.pharmacyOrder ? toStatusView(encounter.pharmacyOrder) : null,
  };
}

// --- Patient's own view ---------------------------------------------------------------------

export type PatientPrescriptionStatus = 'SENT_TO_PHARMACY' | 'DISPENSED' | 'PARTLY_DISPENSED';

export function patientPrescriptionStatus(order: { status: PharmacyOrderStatus } | null | undefined): PatientPrescriptionStatus | null {
  if (!order) return null;
  return order.status === 'SENT' ? 'SENT_TO_PHARMACY' : order.status;
}
