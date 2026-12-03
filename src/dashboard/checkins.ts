import { Request, Response, Router } from 'express';
import { z } from 'zod';
import dayjs from 'dayjs';
import { prisma } from '../db/prisma';
import { requireStaffSession, AuthenticatedRequest, isFrontDeskRole } from './auth';
import {
  CheckInNotPendingError,
  confirmCheckInPaidManually,
  InvalidMpesaCodeError,
} from '../services/checkInService';
import {
  CheckoutDeliveryMethod,
  EncounterNotReadyForCheckoutError,
  checkoutEncounter,
} from '../services/encounterService';
import { emailConfigured } from '../config/email';
import { changeDoctor, listDoctorOptions, ReassignError } from '../services/doctorReassignmentService';

export const checkinsRouter = Router();

checkinsRouter.use(requireStaffSession);

/**
 * Initial snapshot of today's arrivals; live updates arrive via /events
 * (SSE) after this loads. Includes PENDING_PAYMENT, FAILED and NEEDS_REVIEW rows (not
 * just PAID) so front desk can manually confirm the ACISI check-in fee
 * whenever the automated M-Pesa flow hasn't gone through yet or didn't
 * succeed, for any patient — CANCELLED check-ins aren't actionable so those
 * are still left out, and so is a FAILED one once the same patient has
 * paid (or walked in) at this clinic today. The dashboard shows the
 * remaining FAILED rows, and NEEDS_REVIEW ones (always kept: the patient
 * may have paid), in a collapsed section, not the main queue.
 */
checkinsRouter.get('/today', async (req, res) => {
  const { clinicId, role } = (req as AuthenticatedRequest).dashboardSession;
  // The front-desk queue lists every patient in the department with phone
  // numbers. Doctors work from their own queue (GET /doctor/queue), so the
  // server refuses them here.
  if (!isFrontDeskRole(role)) {
    res.status(403).json({ error: 'Doctors use My queue' });
    return;
  }
  const startOfToday = dayjs().startOf('day').toDate();

  const checkIns = await prisma.checkIn.findMany({
    where: {
      clinicId,
      createdAt: { gte: startOfToday },
      status: { in: ['PENDING_PAYMENT', 'PAID', 'FAILED', 'NEEDS_REVIEW', 'NO_FEE'] },
      // A deleted patient's visits are kept (anonymised) but never queued.
      patient: { deletedAt: null },
    },
    orderBy: { createdAt: 'desc' },
    include: {
      patient: {
        select: { firstName: true, lastName: true, patientCode: true, phoneNumber: true, email: true },
      },
      department: { select: { id: true, name: true, code: true } },
      staff: { select: { name: true } },
      encounter: {
        select: {
          id: true,
          status: true,
          assignedDoctorId: true,
          assignedDoctor: { select: { name: true } },
          bill: { select: { status: true, totalKes: true, paidKes: true } },
          labOrders: { where: { status: 'RESULTS_READY' }, select: { id: true }, take: 1 },
        },
      },
    },
  });

  // A FAILED check-in is noise once the same patient has checked in again
  // and paid (or been added as a walk-in) at this clinic today. Looked up
  // clinic-wide, not just within a doctor's departments, so a retry in a
  // different department still counts.
  const failedPatientIds = [
    ...new Set(checkIns.filter((c) => c.status === 'FAILED').map((c) => c.patientId)),
  ];
  const patientsInQueue =
    failedPatientIds.length === 0
      ? new Set<string>()
      : new Set(
          (
            await prisma.checkIn.findMany({
              where: {
                clinicId,
                createdAt: { gte: startOfToday },
                status: { in: ['PAID', 'NO_FEE'] },
                patientId: { in: failedPatientIds },
              },
              select: { patientId: true },
            })
          ).map((c) => c.patientId),
        );
  const shown = checkIns.filter((c) => !(c.status === 'FAILED' && patientsInQueue.has(c.patientId)));

  res.json({
    // Whether checkout can even offer email delivery at all — separate
    // from whether any given patient has an email on file, checked
    // per-row below. The dashboard only shows the email option when both
    // are true.
    emailDeliveryAvailable: emailConfigured,
    checkIns: shown.map((c) => ({
      checkInId: c.id,
      encounterId: c.encounter?.id ?? null,
      patientId: c.patientId,
      patientName: `${c.patient.firstName} ${c.patient.lastName}`,
      patientCode: c.patient.patientCode,
      phoneNumber: c.patient.phoneNumber,
      patientEmail: c.patient.email,
      departmentId: c.department.id,
      departmentName: c.department.name,
      departmentCode: c.department.code,
      amountKes: Number(c.amountKes),
      checkInStatus: c.status,
      // Pay later (C20): in the queue already while ACISI's fee is confirmed
      // in the background. The clinic never collects it.
      queuedBeforePayment: c.queuedBeforePaymentAt !== null,
      source: c.source,
      checkedInByName: c.staff?.name ?? null,
      encounterStatus: c.encounter?.status ?? null,
      // Back with the doctor after the lab signed the results (shown as "Back from lab").
      backFromLab: (c.encounter?.labOrders?.length ?? 0) > 0,
      assignedDoctorId: c.encounter?.assignedDoctorId ?? null,
      assignedDoctorName: c.encounter?.assignedDoctor?.name ?? null,
      // Clinic checkout bill (separate from the ACISI check-in fee above).
      billStatus: c.encounter?.bill?.status ?? null,
      billBalanceKes: c.encounter?.bill ? c.encounter.bill.totalKes - c.encounter.bill.paidKes : null,
      paidAt: c.paidAt,
      createdAt: c.createdAt,
    })),
  });
});

/**
 * Real, permanent, audited manual confirmation of ACISI's own check-in fee
 * — rescues a check-in for any patient at any clinic when the automated
 * M-Pesa STK flow didn't go through. Staff must enter the M-Pesa
 * transaction code from the patient's SMS; it's stored with who confirmed
 * and when. Never touches or replaces the STK push flow itself.
 */
const confirmPaymentSchema = z.object({ mpesaCode: z.string().trim().min(1).max(32) });

checkinsRouter.post('/:id/confirm-payment', async (req, res) => {
  if (!isFrontDeskRole((req as unknown as AuthenticatedRequest).dashboardSession.role)) {
    res.status(403).json({ error: 'Only front-desk staff can confirm check-in fees' });
    return;
  }
  const parsed = confirmPaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter the M-Pesa code from the patient's SMS" });
    return;
  }
  const { clinicId, staffId } = (req as unknown as AuthenticatedRequest).dashboardSession;

  try {
    const checkIn = await confirmCheckInPaidManually(
      req.params.id as string,
      clinicId,
      staffId,
      parsed.data.mpesaCode,
    );
    res.json({ checkInId: checkIn.id, status: checkIn.status });
  } catch (err) {
    if (err instanceof InvalidMpesaCodeError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof CheckInNotPendingError) {
      res.status(409).json({ error: err.message });
      return;
    }
    if (err instanceof Error && err.message === 'Check-in not found') {
      res.status(404).json({ error: err.message });
      return;
    }
    throw err;
  }
});

const checkoutSchema = z.object({ deliveryMethod: z.enum(['sms', 'sms_and_email']).optional() });

/**
 * Completes the visit — only once the doctor's consultation has moved the
 * encounter to READY_FOR_CHECKOUT. Keyed by checkInId (front desk's natural
 * unit) even though the state lives on Encounter, since CheckIn:Encounter
 * is 1:1. Sends the patient one SMS (receipt + visit summary, see
 * checkoutSmsService); deliveryMethod only controls whether the visit PDF is
 * also emailed — see encounterService.checkoutEncounter.
 */
checkinsRouter.post('/:id/checkout', async (req, res) => {
  if (!isFrontDeskRole((req as unknown as AuthenticatedRequest).dashboardSession.role)) {
    res.status(403).json({ error: 'Checkout is done at the front desk' });
    return;
  }
  const parsed = checkoutSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request' });
    return;
  }

  const { clinicId, staffId } = (req as unknown as AuthenticatedRequest).dashboardSession;

  const encounter = await prisma.encounter.findFirst({
    where: { checkInId: req.params.id as string, clinicId },
  });
  if (!encounter) {
    res.status(404).json({ error: 'Visit not found' });
    return;
  }

  try {
    const deliveryMethod: CheckoutDeliveryMethod = parsed.data.deliveryMethod ?? 'sms';
    const updated = await checkoutEncounter(encounter.id, clinicId, staffId, deliveryMethod);
    res.json({ encounterId: updated.id, status: updated.status });
  } catch (err) {
    if (err instanceof EncounterNotReadyForCheckoutError) {
      res.status(409).json({ error: err.message });
      return;
    }
    throw err;
  }
});

/** Moving patients between doctors is front-desk work; every other role is refused on the server. */
function refuseDoctors(req: Request, res: Response): boolean {
  if (!isFrontDeskRole((req as unknown as AuthenticatedRequest).dashboardSession.role)) {
    res.status(403).json({ error: 'Only front-desk staff can change a patient’s doctor' });
    return true;
  }
  return false;
}

/** Doctors a waiting patient can be moved to: same department, in today, with their current load. */
checkinsRouter.get('/:id/doctor-options', async (req, res) => {
  if (refuseDoctors(req, res)) return;
  const { clinicId } = (req as unknown as AuthenticatedRequest).dashboardSession;
  try {
    res.json(await listDoctorOptions(req.params.id as string, clinicId));
  } catch (err) {
    if (err instanceof ReassignError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

const changeDoctorSchema = z.object({ doctorId: z.string().trim().min(1).max(64) });

/** "Change doctor" on the front-desk queue — only while the patient is still waiting. Audited. */
checkinsRouter.post('/:id/doctor', async (req, res) => {
  if (refuseDoctors(req, res)) return;
  const parsed = changeDoctorSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose a doctor' });
    return;
  }
  const { clinicId, staffId } = (req as unknown as AuthenticatedRequest).dashboardSession;
  try {
    res.json(
      await changeDoctor({
        checkInId: req.params.id as string,
        clinicId,
        doctorId: parsed.data.doctorId,
        staffId,
      }),
    );
  } catch (err) {
    if (err instanceof ReassignError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});
