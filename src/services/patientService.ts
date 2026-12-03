import bcrypt from 'bcrypt';
import { clearLockout } from './pinLockout';
import type { PatientIdentityUpdate } from './patientIdentity';
import { crossClinicAccessBasis, CrossClinicBasis } from './recordSharingService';
import { revokeSessionsFor } from './sessionRevocation';
import { Patient, Sex } from '@prisma/client';
import { prisma } from '../db/prisma';
import { recordAuditEvent } from './auditService';
import { generatePatientCode } from '../utils/idCodes';
import { CONSENT_VERSION, HISTORY_ENCOUNTER_LIMIT } from '../config/constants';
import { buildVisitRecordDataFromEncounter, VisitLabResult, visitRecordLabInclude } from './visitRecordDocument';
import { Icd11Entry, parseDiagnosisCodes } from './icd11Service';
import { patientPrescriptionStatus, PatientPrescriptionStatus } from './pharmacyService';
import { PrescriptionDrugView, toPrescriptionDrugView } from './prescriptionService';

type LabOrdersForRecord = NonNullable<Parameters<typeof buildVisitRecordDataFromEncounter>[0]['labOrders']>;

/** Signed lab results of a visit, flattened (same shape as the visit record PDF). */
function labResultsOf(labOrders: LabOrdersForRecord | undefined): VisitLabResult[] {
  return (labOrders ?? []).flatMap((o) =>
    o.items.map((i) => ({
      testName: i.testName,
      value: i.resultValue,
      unit: i.resultUnit,
      flag: i.resultFlag,
      comment: i.resultComment,
      signedByName: o.completedByStaff?.name ?? null,
      signedAt: o.completedAt,
    })),
  );
}
import { env } from '../config/env';
import { InvalidPhoneNumberError, toE164 } from '../utils/phone';
import { recordLegalAcceptances } from './legalService';

const MAX_CODE_GENERATION_ATTEMPTS = 10;

// Every lookup below excludes deleted accounts (see patientDeletionService):
// a deleted patient can't log in, reset a PIN, or be found over USSD — their
// phone number was already freed at deletion, so dialing in again starts a
// brand-new registration.

export async function findPatientByPhone(phoneNumberE164: string): Promise<Patient | null> {
  return prisma.patient.findFirst({ where: { phoneNumber: phoneNumberE164, deletedAt: null } });
}

export async function findPatientByCode(patientCode: string): Promise<Patient | null> {
  return prisma.patient.findFirst({ where: { patientCode, deletedAt: null } });
}

/** Looks a patient up by phone number or patientCode, whichever the identifier looks like. */
export async function findPatientByPhoneOrCode(identifier: string): Promise<Patient | null> {
  const trimmed = identifier.trim();
  if (/^ACI-/i.test(trimmed)) {
    return findPatientByCode(trimmed.toUpperCase());
  }
  // Patients type their number however they're used to (0712…, 254712…,
  // +254 712…); stored numbers are E.164, so normalise before looking up.
  let phoneNumber: string;
  try {
    phoneNumber = toE164(trimmed);
  } catch (err) {
    if (err instanceof InvalidPhoneNumberError) return null;
    throw err;
  }
  return findPatientByPhone(phoneNumber).catch(() => null);
}

async function generateUniquePatientCode(): Promise<string> {
  for (let i = 0; i < MAX_CODE_GENERATION_ATTEMPTS; i++) {
    const code = generatePatientCode();
    const existing = await prisma.patient.findUnique({ where: { patientCode: code } });
    if (!existing) return code;
  }
  throw new Error('Could not generate a unique patient code after several attempts');
}

interface RegisterPatientInput {
  phoneNumberE164: string;
  firstName: string;
  lastName: string;
  dateOfBirth?: Date;
  sex: Sex;
  consentChannel: string;
  /** Whether this patient consents to cross-clinic record sharing. Defaults to false (not shared) unless explicitly granted. */
  crossClinicConsent: boolean;
  /**
   * A patient registered via USSD check-in hasn't chosen a PIN yet — they set
   * one later via the "forgot PIN" SMS flow. A patient registering through
   * the web portal sets one immediately.
   */
  pin?: string;
  /** Already-hashed PIN (a verified pending signup); used instead of `pin`. */
  pinHash?: string;
  /** Optional ID document and next of kin, already validated by patientIdentity.preparePatientIdentity. */
  identity?: PatientIdentityUpdate;
  /** Set when the phone was verified as part of registering (SMS code, or rung in person at the clinic). */
  phoneVerifiedVia?: 'SMS' | 'IN_PERSON';
  /**
   * Optional, web-portal-only (USSD has no practical way to collect one).
   * Used solely for the staff-initiated visit-summary email at checkout —
   * never for login, never for any other notification.
   */
  email?: string;
  /**
   * Portal signup only: the patient ticked "I accept the Terms of Service
   * and have read the Privacy Notice". Recorded in the same transaction as
   * the patient, so an account never exists without it.
   */
  acceptedTermsAndPrivacyNotice?: boolean;
}

/**
 * Creates a Patient, their patientCode, and their initial
 * CROSS_CLINIC_RECORD_SHARING consent grant in one transaction. Only call
 * this after consent has already been captured from the user — never create
 * a Patient row speculatively.
 */
export async function registerPatient(input: RegisterPatientInput): Promise<Patient> {
  const patientCode = await generateUniquePatientCode();
  const pinHash = input.pinHash ?? (input.pin ? await bcrypt.hash(input.pin, env.STAFF_PIN_SALT_ROUNDS) : null);

  const patient = await prisma.$transaction(async (tx) => {
    const created = await tx.patient.create({
      data: {
        patientCode,
        phoneNumber: input.phoneNumberE164,
        firstName: input.firstName,
        lastName: input.lastName,
        dateOfBirth: input.dateOfBirth,
        sex: input.sex,
        email: input.email,
        pinHash,
        ...(input.identity ?? {}),
        ...(input.phoneVerifiedVia ? { phoneVerifiedAt: new Date(), phoneVerifiedVia: input.phoneVerifiedVia } : {}),
      },
    });

    // Callers only reach registerPatient after the caller-side flow (USSD's
    // CHECKIN_CONSENT, the portal signup form) already gated on this — it's
    // required to have a record at all, so it's always granted by the time
    // we get here. Recorded anyway so there's a full consent audit trail,
    // not just an unlogged in-flow gate.
    await tx.consent.create({
      data: {
        patientId: created.id,
        type: 'PLATFORM_REGISTRATION',
        granted: true,
        channel: input.consentChannel,
        version: CONSENT_VERSION,
      },
    });

    await tx.consent.create({
      data: {
        patientId: created.id,
        type: 'CROSS_CLINIC_RECORD_SHARING',
        granted: input.crossClinicConsent,
        channel: input.consentChannel,
        version: CONSENT_VERSION,
      },
    });

    if (input.acceptedTermsAndPrivacyNotice) {
      await recordLegalAcceptances(['TERMS_OF_SERVICE', 'PRIVACY_NOTICE'], 'PATIENT_SIGNUP', { patientId: created.id }, tx);
    }

    return created;
  });

  await recordAuditEvent({
    actorType: 'PATIENT',
    actorId: patient.id,
    action: 'PATIENT_REGISTERED',
    entityType: 'Patient',
    entityId: patient.id,
  });

  return patient;
}

export async function verifyPatientPin(patient: Patient, pin: string): Promise<boolean> {
  if (!patient.pinHash) return false;
  const isValid = await bcrypt.compare(pin, patient.pinHash);
  await recordAuditEvent({
    actorType: 'PATIENT',
    actorId: patient.id,
    action: isValid ? 'PATIENT_LOGIN_SUCCESS' : 'PATIENT_LOGIN_FAILED',
    entityType: 'Patient',
    entityId: patient.id,
  });
  return isValid;
}

/**
 * Sets a patient's PIN after they proved who they are with a one-time code:
 * an SMS code (`SMS_CODE`) or a code front desk showed them after ringing
 * their phone in front of them (`IN_PERSON_CODE`). Either way the phone is
 * now verified. Also lifts any wrong-PIN lockout, logs out every existing
 * session (the old PIN may be what someone else was using) and writes the
 * audit row for the PIN change itself.
 */
/** bcrypt hash of a patient PIN (same cost as everywhere else). */
export async function hashPatientPin(pin: string): Promise<string> {
  return bcrypt.hash(pin, env.STAFF_PIN_SALT_ROUNDS);
}

export async function setPatientPin(patientId: string, pin: string, via: 'SMS_CODE' | 'IN_PERSON_CODE'): Promise<void> {
  const pinHash = await bcrypt.hash(pin, env.STAFF_PIN_SALT_ROUNDS);
  const patient = await prisma.patient.findUniqueOrThrow({ where: { id: patientId }, select: { phoneVerifiedAt: true } });
  await prisma.patient.update({
    where: { id: patientId },
    data: {
      pinHash,
      ...(patient.phoneVerifiedAt ? {} : { phoneVerifiedAt: new Date(), phoneVerifiedVia: via === 'SMS_CODE' ? 'SMS' : 'IN_PERSON' }),
    },
  });
  await clearLockout(`patient:${patientId}`);
  await revokeSessionsFor(`patient:${patientId}`);
  await recordAuditEvent({
    actorType: 'PATIENT',
    actorId: patientId,
    action: 'PATIENT_PIN_CHANGED',
    entityType: 'Patient',
    entityId: patientId,
    metadata: { via },
  });
}

export async function hasActiveDataSharingConsent(patientId: string): Promise<boolean> {
  const latest = await prisma.consent.findFirst({
    where: { patientId, type: 'CROSS_CLINIC_RECORD_SHARING' },
    orderBy: { createdAt: 'desc' },
  });
  return latest?.granted ?? false;
}

interface PortableHistoryEntry {
  clinicName: string;
  visitedAt: Date;
}

/**
 * Returns the patient's recent cross-clinic visit history — the "instant
 * context on a new patient" feature. Callers must have already confirmed
 * hasActiveDataSharingConsent() and must record their own audit event for
 * *why* they're viewing it (who's asking), since that's caller-specific.
 * Deliberately lightweight (clinic + date only, no clinical content) since
 * this is the shape shown to a *third party* (staff at another clinic) —
 * see getOwnVisitHistory for the patient's own full-detail portal view.
 */
export async function getPortableHistory(patientId: string): Promise<PortableHistoryEntry[]> {
  const encounters = await prisma.encounter.findMany({
    where: { patientId },
    orderBy: { createdAt: 'desc' },
    take: HISTORY_ENCOUNTER_LIMIT,
    include: { clinic: { select: { name: true } } },
  });

  return encounters.map((e) => ({ clinicName: e.clinic.name, visitedAt: e.createdAt }));
}

export interface OwnVisitHistoryEntry {
  encounterId: string;
  clinicName: string;
  departmentName: string;
  visitedAt: Date;
  diagnosis: string | null;
  /** ICD-11 coded diagnoses (empty for visits before ICD-11 coding). */
  diagnosisCodes: Icd11Entry[];
  prescription: string | null;
  /** Signed lab results, shown to the patient once the visit is checked out. */
  labResults: VisitLabResult[];
  /** COMPLETE once front desk has checked the visit out; IN_PROGRESS until then. */
  visitStatus: 'IN_PROGRESS' | 'COMPLETE';
  checkedOutAt: Date | null;
  /** The doctor who signed the consultation. */
  doctorName: string | null;
  /** Each medicine with dose, frequency and duration (visits since structured prescribing). */
  prescriptionItems: PrescriptionDrugView[];
  /** The doctor has signed a prescription: "Download prescription (PDF)" is offered. */
  prescriptionDownloadable: boolean;
  prescriptionRef: string | null;
  /** The clinic's pharmacy: Sent to pharmacy -> Dispensed / Partly dispensed. Null if not sent. */
  pharmacy: { status: PatientPrescriptionStatus; sentAt: Date; dispensedAt: Date | null; note: string | null } | null;
}

/**
 * Full visit history for the patient portal's own "My records" page —
 * every clinic they've visited, with the full diagnosis/prescription text
 * from each visit. This is the patient looking at their own data, so unlike
 * getPortableHistory (shared with a *third party's* consent-gated,
 * clinic-name-only view), there's no consent check and no reason to
 * withhold clinical content: a patient always sees everything about their
 * own visits, in full.
 */
export async function getOwnVisitHistory(patientId: string): Promise<OwnVisitHistoryEntry[]> {
  // Every visit, not just the most recent few: the patient's own full record (C16).
  const encounters = await prisma.encounter.findMany({
    where: { patientId },
    orderBy: { createdAt: 'desc' },
    include: {
      clinic: { select: { name: true } },
      checkIn: { include: { department: { select: { name: true } } } },
      labOrders: visitRecordLabInclude({ patientView: true }),
      consultedByStaff: { select: { name: true } },
      prescriptionItems: { orderBy: { position: 'asc' } },
      pharmacyOrder: { select: { status: true, sentAt: true, dispensedAt: true, pharmacyNote: true } },
    },
  });

  return encounters.map((e) => {
    const pharmacyStatus = patientPrescriptionStatus(e.pharmacyOrder);
    return {
      encounterId: e.id,
      clinicName: e.clinic.name,
      departmentName: e.checkIn.department.name,
      visitedAt: e.createdAt,
      diagnosis: e.diagnosis,
      diagnosisCodes: parseDiagnosisCodes(e.diagnosisCodes),
      prescription: e.prescription,
      labResults: labResultsOf(e.labOrders),
      visitStatus: e.status === 'DONE' ? ('COMPLETE' as const) : ('IN_PROGRESS' as const),
      checkedOutAt: e.checkedOutAt ?? null,
      doctorName: e.consultedByStaff?.name ?? null,
      prescriptionItems: (e.prescriptionItems ?? []).map(toPrescriptionDrugView),
      prescriptionDownloadable: Boolean(e.consultedAt) && ((e.prescriptionItems?.length ?? 0) > 0 || Boolean(e.prescription?.trim())),
      prescriptionRef: e.prescriptionRef ?? null,
      pharmacy:
        e.pharmacyOrder && pharmacyStatus
          ? { status: pharmacyStatus, sentAt: e.pharmacyOrder.sentAt, dispensedAt: e.pharmacyOrder.dispensedAt, note: e.pharmacyOrder.pharmacyNote }
          : null,
    };
  });
}

export interface ScopedHistoryEntry {
  encounterId: string;
  clinicName: string;
  visitedAt: Date;
  /** Always null for front desk (receptionists, clinicians, admins): only doctors see diagnoses. */
  diagnosis: string | null;
  /** ICD-11 coded diagnoses: doctors only, like `diagnosis`. */
  diagnosisCodes: Icd11Entry[];
  prescription: string | null;
  /** Signed lab results: doctors only (like diagnoses). Always empty for front desk. */
  labResults: VisitLabResult[];
  /** Who handled the visit (the signing doctor, else the assigned one), so it can be traced later. */
  doctorName: string | null;
  isOwnClinic: boolean;
}

export interface ScopedHistoryOptions {
  /** Doctors only. Front desk never receives a diagnosis from the server. */
  includeDiagnosis: boolean;
  /** Who is looking, for the audit row written whenever other clinics' records are shown. */
  viewer?: { staffId: string; channel: string };
}

export interface ScopedHistory {
  history: ScopedHistoryEntry[];
  /**
   * How this clinic may see records from other clinics right now: the
   * patient's standing consent, a "Request records" code used today, or
   * null (not authorised: own-clinic visits only).
   */
  crossClinicBasis: CrossClinicBasis | null;
  /** True when the patient has encounters at other clinics that exist but aren't shown, because they haven't consented to cross-clinic sharing. */
  hasHiddenHistoryElsewhere: boolean;
}

/**
 * The one place that decides what visit history a *third party* (staff at a
 * clinic, a doctor) gets to see for a given patient: this clinic's own
 * encounters are always visible (it's the clinic's own data about its own
 * patient, not cross-clinic sharing), other clinics' encounters only if the
 * patient has an active CROSS_CLINIC_RECORD_SHARING consent — otherwise the
 * caller just learns that hidden history exists, never its contents.
 * Excludes `excludeEncounterId` so a caller can pass "the encounter I'm
 * already looking at" and get the *other* history around it.
 */
export async function getScopedHistory(
  patientId: string,
  viewingClinicId: string,
  options: ScopedHistoryOptions,
  excludeEncounterId?: string,
): Promise<ScopedHistory> {
  const encounters = await prisma.encounter.findMany({
    where: { patientId, id: excludeEncounterId ? { not: excludeEncounterId } : undefined },
    orderBy: { createdAt: 'desc' },
    take: HISTORY_ENCOUNTER_LIMIT,
    include: {
      clinic: { select: { name: true } },
      consultedByStaff: { select: { name: true } },
      assignedDoctor: { select: { name: true } },
      labOrders: visitRecordLabInclude(),
    },
  });

  const ownClinicEntries = encounters.filter((e) => e.clinicId === viewingClinicId);
  const otherClinicEntries = encounters.filter((e) => e.clinicId !== viewingClinicId);
  const crossClinicBasis = await crossClinicAccessBasis(patientId, viewingClinicId);

  const visible = crossClinicBasis ? [...ownClinicEntries, ...otherClinicEntries] : ownClinicEntries;
  visible.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  // Every time other clinics' records are actually shown: which clinic,
  // which staff member, and whether by standing consent or by code.
  if (crossClinicBasis && otherClinicEntries.length > 0 && options.viewer) {
    await recordAuditEvent({
      actorType: 'STAFF',
      actorId: options.viewer.staffId,
      staffId: options.viewer.staffId,
      clinicId: viewingClinicId,
      action: 'CROSS_CLINIC_RECORDS_VIEWED',
      entityType: 'Patient',
      entityId: patientId,
      metadata: { basis: crossClinicBasis, encounterCount: otherClinicEntries.length, channel: options.viewer.channel },
    });
  }

  return {
    history: visible.map((e) => ({
      encounterId: e.id,
      clinicName: e.clinic.name,
      visitedAt: e.createdAt,
      diagnosis: options.includeDiagnosis ? e.diagnosis : null,
      diagnosisCodes: options.includeDiagnosis ? parseDiagnosisCodes(e.diagnosisCodes) : [],
      prescription: e.prescription,
      labResults: options.includeDiagnosis ? labResultsOf(e.labOrders) : [],
      doctorName: e.consultedByStaff?.name ?? e.assignedDoctor?.name ?? null,
      isOwnClinic: e.clinicId === viewingClinicId,
    })),
    crossClinicBasis,
    // Not authorised -> always true, whether or not other records exist, so
    // the screen never reveals that a patient has been to another clinic.
    hasHiddenHistoryElsewhere: crossClinicBasis === null,
  };
}
