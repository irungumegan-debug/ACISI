import crypto from 'node:crypto';
import { queuePositionFor } from '../services/queueStatusService';
import { Router } from 'express';
import { getFeeStatus } from '../services/feeService';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { requirePatientSession, AuthenticatedPatientRequest } from './auth';
import { initiateCheckIn, PromptResendError, queryCheckInPayment, resendCheckInPrompt } from '../services/checkInService';
import { MAX_PROMPT_RESENDS_PER_CHECK_IN, PROMPT_RESEND_WAIT_SECONDS } from '../config/constants';
import { getOwnVisitHistory } from '../services/patientService';
import { recordAuditEvent } from '../services/auditService';
import { buildVisitRecordDataFromEncounter, renderVisitRecordPdf, renderVisitRecordsPdf, visitRecordLabInclude, visitRecordOrdersInclude, visitRecordVitalsInclude, visitRecordPatientInclude } from '../services/visitRecordDocument';
import { patientNeedsWebCheckInPrivacyAck, recordLegalAcceptances } from '../services/legalService';
import { PRIVACY_NOTICE_VERSION } from '../config/legal';
import {
  patientIdentityInputSchema,
  PatientIdentityError,
  preparePatientIdentity,
} from '../services/patientIdentity';
import { kenyaDayRange, kenyaToday } from '../utils/kenyaTime';
import { loadPrescriptionDocument, renderPrescriptionPdf } from '../services/prescriptionDocument';
import { errorSummary, logger } from '../utils/logger';

export const portalCheckinRouter = Router();
export const portalRecordsRouter = Router();

portalCheckinRouter.use(requirePatientSession);
portalRecordsRouter.use(requirePatientSession);

const checkinSchema = z.object({
  clinicId: z.string().min(1),
  departmentId: z.string().min(1),
  /** The Privacy Notice checkbox — required only when GET /privacy-notice says so. */
  privacyNoticeAcknowledged: z.boolean().optional(),
  /** Optional ID document and next of kin; empty fields leave what's on file alone. */
  identity: patientIdentityInputSchema.optional(),
});

/** While the portal polls, start asking Safaricom about a still-pending check-in this long after the STK push. */
const PORTAL_QUERY_AFTER_MS = 20 * 1000;

/**
 * The patient's live check-in at this clinic today, if any: PAID (or NO_FEE,
 * a free check-in) with the visit not yet finished, or still PENDING_PAYMENT. Checking in again while
 * one exists would only create a duplicate (and a second fee). A pending one
 * can't block the patient for long: the status query settles it, or after
 * an hour it becomes NEEDS_REVIEW, which doesn't block (front desk sorts it
 * out from the patient's M-Pesa SMS).
 */
async function findActiveCheckInToday(patientId: string, clinicId: string) {
  const { start } = kenyaDayRange(kenyaToday());
  return prisma.checkIn.findFirst({
    where: {
      patientId,
      clinicId,
      OR: [
        // A finished visit (DONE) doesn't block coming back later the same day.
        { status: { in: ['PAID', 'NO_FEE'] }, createdAt: { gte: start }, encounter: { status: { not: 'DONE' } } },
        { status: 'PENDING_PAYMENT', createdAt: { gte: start } },
      ],
    },
    orderBy: { createdAt: 'desc' },
  });
}


/** What the portal shows for one of the patient's own check-ins; null if it isn't theirs. */
async function describeOwnCheckIn(checkInId: string, patientId: string) {
  const checkIn = await prisma.checkIn.findFirst({
    where: { id: checkInId, patientId },
    include: {
      clinic: { select: { name: true } },
      department: { select: { name: true } },
      encounter: {
        select: { id: true, clinicId: true, status: true, assignedDoctorId: true, createdAt: true },
      },
    },
  });
  if (!checkIn) return null;
  const promptSentAt = checkIn.paymentRequestedAt ?? checkIn.createdAt;
  const awaitingFee =
    Boolean(checkIn.queuedBeforePaymentAt) && ['PENDING_PAYMENT', 'FAILED', 'NEEDS_REVIEW'].includes(checkIn.status) && !checkIn.feeSettledAt;
  return {
    checkInId: checkIn.id,
    status: checkIn.status,
    /** Pay later (C20): already in the queue while the fee is still being confirmed. */
    inQueue: checkIn.encounter !== null,
    amountKes: Number(checkIn.amountKes),
    clinicName: checkIn.clinic.name,
    departmentName: checkIn.department.name,
    queuePosition: checkIn.encounter ? await queuePositionFor(checkIn.encounter, checkIn.departmentId) : null,
    /**
     * "Resend prompt" (C20): how many are left for this check-in, and from
     * when the button works. Never anything about ACISI's till.
     */
    promptResend: awaitingFee
      ? {
          resendsLeft: Math.max(0, MAX_PROMPT_RESENDS_PER_CHECK_IN - checkIn.paymentPromptResends),
          availableAt:
            checkIn.status === 'PENDING_PAYMENT' ? new Date(promptSentAt.getTime() + PROMPT_RESEND_WAIT_SECONDS * 1000).toISOString() : null,
        }
      : null,
  };
}

/**
 * Whether checking in at this clinic needs the Privacy Notice checkbox:
 * once per patient per clinic, and again whenever the notice's version
 * changes. Returns the clinic's name for the checkbox wording.
 */
portalCheckinRouter.get('/privacy-notice', async (req, res) => {
  const clinicId = typeof req.query.clinicId === 'string' ? req.query.clinicId : '';
  const clinic = clinicId ? await prisma.clinic.findUnique({ where: { id: clinicId } }) : null;
  if (!clinic || !clinic.isActive) {
    res.status(404).json({ error: 'Clinic not found' });
    return;
  }
  const { patientId } = (req as AuthenticatedPatientRequest).patientSession;
  res.json({
    acknowledgmentRequired: await patientNeedsWebCheckInPrivacyAck(patientId, clinic.id),
    clinicName: clinic.name,
    version: PRIVACY_NOTICE_VERSION,
  });
});

/**
 * Web equivalent of the USSD check-in flow — calls the exact same
 * checkInService.initiateCheckIn used there, so payment/idempotency/SMS
 * behavior is identical regardless of channel.
 */
portalCheckinRouter.post('/', async (req, res) => {
  const parsed = checkinSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'clinicId is required' });
    return;
  }

  const { patientId } = (req as AuthenticatedPatientRequest).patientSession;

  const [patient, clinic, department] = await Promise.all([
    prisma.patient.findUnique({ where: { id: patientId } }),
    prisma.clinic.findUnique({ where: { id: parsed.data.clinicId } }),
    prisma.department.findFirst({
      where: { id: parsed.data.departmentId, clinicId: parsed.data.clinicId, isActive: true },
    }),
  ]);

  if (!patient) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  if (!clinic || !clinic.isActive) {
    res.status(404).json({ error: 'Clinic not found' });
    return;
  }
  if (!department) {
    res.status(400).json({ error: 'Please choose a valid department' });
    return;
  }

  // Tapping "Confirm check-in" again (or after a page reload) must never
  // create a second check-in and STK push: hand back the one in progress.
  const active = await findActiveCheckInToday(patient.id, clinic.id);
  if (active) {
    res.status(200).json({ ...(await describeOwnCheckIn(active.id, patient.id)), existing: true });
    return;
  }

  // C20: remote check-in is blocked while the account is restricted over an
  // unpaid ACISI fee. Being seen as a walk-in at the desk is never affected.
  const fees = await getFeeStatus(patient.id);
  if (fees.restricted) {
    res.status(403).json({ error: fees.restrictionMessage, code: 'FEE_RESTRICTED' });
    return;
  }

  const acknowledgmentRequired = await patientNeedsWebCheckInPrivacyAck(patient.id, clinic.id);
  if (acknowledgmentRequired && parsed.data.privacyNoticeAcknowledged !== true) {
    res.status(400).json({
      error: `Please confirm you have read the ACISI Privacy Notice before checking in at ${clinic.name}`,
      code: 'PRIVACY_NOTICE_ACK_REQUIRED',
    });
    return;
  }

  let identityUpdate: ReturnType<typeof preparePatientIdentity> = {};
  try {
    identityUpdate = parsed.data.identity ? preparePatientIdentity(parsed.data.identity, 'fillIn') : {};
  } catch (err) {
    if (err instanceof PatientIdentityError) {
      res.status(400).json({ error: err.message });
      return;
    }
    throw err;
  }
  if (Object.keys(identityUpdate).length > 0) {
    await prisma.patient.update({ where: { id: patient.id }, data: identityUpdate });
    await recordAuditEvent({
      actorType: 'PATIENT',
      actorId: patient.id,
      action: 'PATIENT_DETAILS_UPDATED',
      entityType: 'Patient',
      entityId: patient.id,
      metadata: { fields: Object.keys(identityUpdate), channel: 'PORTAL_CHECKIN' },
    });
  }

  const { checkIn } = await initiateCheckIn({
    ussdSessionId: `WEB-${crypto.randomUUID()}`,
    patientId: patient.id,
    clinicId: clinic.id,
    clinicName: clinic.name,
    departmentId: department.id,
    phoneNumberE164: patient.phoneNumber,
  });

  if (acknowledgmentRequired) {
    await recordLegalAcceptances(['PRIVACY_NOTICE'], 'PATIENT_WEB_CHECKIN', {
      patientId: patient.id,
      clinicId: clinic.id,
      checkInId: checkIn.id,
    });
  }

  if (checkIn.status === 'FAILED') {
    res.status(502).json({ error: 'Could not start the payment request. Please try again shortly.' });
    return;
  }

  res.status(201).json({ ...(await describeOwnCheckIn(checkIn.id, patient.id)), existing: false });
});

/**
 * Polled by the portal every few seconds after the STK push, until the
 * M-Pesa callback (or the status worker) moves the check-in to PAID or
 * FAILED. Scoped to the logged-in patient's own check-ins: anything else is
 * a 404.
 */
portalCheckinRouter.get('/:checkInId', async (req, res) => {
  const { patientId } = (req as unknown as AuthenticatedPatientRequest).patientSession;
  const checkInId = req.params.checkInId as string;
  const own = await prisma.checkIn.findFirst({
    where: { id: checkInId, patientId },
    select: { status: true, createdAt: true, paymentRequestedAt: true },
  });
  if (!own) {
    res.status(404).json({ error: 'Check-in not found' });
    return;
  }

  // Don't rely on the callback alone: from ~20s after the STK push, ask
  // Safaricom directly while the patient waits (throttled per check-in, and
  // a no-op if the callback has already settled it).
  // Timed from the latest prompt, so a resent one gets its own ~20s first.
  if (own.status === 'PENDING_PAYMENT' && Date.now() - (own.paymentRequestedAt ?? own.createdAt).getTime() >= PORTAL_QUERY_AFTER_MS) {
    try {
      await queryCheckInPayment(checkInId);
    } catch (err) {
      // The patient's page just keeps polling; the sweep tries again too.
      logger.warn({ err: errorSummary(err), checkInId }, 'Check-in payment query from portal failed');
    }
  }

  res.json(await describeOwnCheckIn(checkInId, patientId));
});

/**
 * "Resend prompt" (C20): the M-Pesa prompt for this check-in's fee didn't
 * arrive or was missed. Up to 3 per check-in; the patient stays in the queue
 * whatever happens.
 */
portalCheckinRouter.post('/:checkInId/resend-prompt', async (req, res) => {
  const { patientId } = (req as unknown as AuthenticatedPatientRequest).patientSession;
  const checkInId = req.params.checkInId as string;
  try {
    const result = await resendCheckInPrompt(checkInId, patientId);
    res.json({ ...(await describeOwnCheckIn(checkInId, patientId)), resendStatus: result.status });
  } catch (err) {
    if (err instanceof PromptResendError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
});

portalRecordsRouter.get('/', async (req, res) => {
  const { patientId } = (req as AuthenticatedPatientRequest).patientSession;

  const history = await getOwnVisitHistory(patientId);

  await recordAuditEvent({
    actorType: 'PATIENT',
    actorId: patientId,
    action: 'PATIENT_SELF_VIEWED_HISTORY',
    entityType: 'Patient',
    entityId: patientId,
  });

  res.json({ history });
});

/**
 * Downloads a single past visit as a PDF — patient name/ID, clinic,
 * department, visit date, diagnosis, and prescription, for the patient to
 * show a pharmacist or keep for their own records. Scoped to the logged-in
 * patient's own encounters only: a 404 (never a 403, so a mismatched ID
 * can't be distinguished from one that doesn't exist) covers both a bad ID
 * and an attempt to reach another patient's visit.
 */
/**
 * Every visit in one PDF, one page each (C16). Only the logged-in
 * patient's own visits; audit-logged like a single download.
 */
portalRecordsRouter.get('/download-all', async (req, res) => {
  const { patientId } = (req as unknown as AuthenticatedPatientRequest).patientSession;
  const encounters = await prisma.encounter.findMany({
    where: { patientId },
    orderBy: { createdAt: 'desc' },
    include: { patient: visitRecordPatientInclude, clinic: true, checkIn: { include: { department: true } }, consultedByStaff: true, labOrders: visitRecordLabInclude({ patientView: true }), serviceOrders: visitRecordOrdersInclude, vitalSigns: visitRecordVitalsInclude },
  });
  if (encounters.length === 0) {
    res.status(404).json({ error: 'You have no visits on record yet' });
    return;
  }

  const pdf = await renderVisitRecordsPdf(encounters.map(buildVisitRecordDataFromEncounter));

  await recordAuditEvent({
    actorType: 'PATIENT',
    actorId: patientId,
    action: 'PATIENT_SELF_DOWNLOADED_ALL_RECORDS',
    entityType: 'Patient',
    entityId: patientId,
    metadata: { visitCount: encounters.length },
  });

  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="ACISI-all-visits-${new Date().toISOString().slice(0, 10)}.pdf"`,
    'Cache-Control': 'no-store',
  });
  res.send(pdf);
});

/**
 * "Download prescription (PDF)": the visit's prescription with its
 * reference number, to show at any pharmacy. Only the logged-in patient's
 * own visits: the visit is looked up together with their patient ID, so
 * another patient's visit ID answers 404, the same as one that doesn't
 * exist. Audit-logged like the visit record download.
 */
portalRecordsRouter.get('/:encounterId/prescription.pdf', async (req, res) => {
  const { patientId } = (req as unknown as AuthenticatedPatientRequest).patientSession;
  const data = await loadPrescriptionDocument({ encounterId: req.params.encounterId as string, patientId });
  if (!data) {
    res.status(404).json({ error: 'Prescription not found' });
    return;
  }
  const pdf = await renderPrescriptionPdf(data);
  await recordAuditEvent({
    actorType: 'PATIENT',
    actorId: patientId,
    action: 'PATIENT_SELF_DOWNLOADED_PRESCRIPTION',
    entityType: 'Encounter',
    entityId: req.params.encounterId as string,
  });
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="ACISI-prescription-${data.prescriptionRef}.pdf"`,
    'Cache-Control': 'no-store',
  });
  res.send(pdf);
});

portalRecordsRouter.get('/:encounterId/download', async (req, res) => {
  const { patientId } = (req as unknown as AuthenticatedPatientRequest).patientSession;

  const encounter = await prisma.encounter.findFirst({
    where: { id: req.params.encounterId, patientId },
    include: {
      patient: visitRecordPatientInclude,
      clinic: true,
      checkIn: { include: { department: true } },
      consultedByStaff: true,
      labOrders: visitRecordLabInclude({ patientView: true }),
      serviceOrders: visitRecordOrdersInclude, vitalSigns: visitRecordVitalsInclude,
    },
  });

  if (!encounter) {
    res.status(404).json({ error: 'Visit record not found' });
    return;
  }

  const pdf = await renderVisitRecordPdf(buildVisitRecordDataFromEncounter(encounter));

  await recordAuditEvent({
    actorType: 'PATIENT',
    actorId: patientId,
    action: 'PATIENT_SELF_DOWNLOADED_RECORD',
    entityType: 'Encounter',
    entityId: encounter.id,
  });

  const dateStamp = encounter.createdAt.toISOString().slice(0, 10);
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="ACISI-visit-${dateStamp}.pdf"`,
  });
  res.send(pdf);
});
