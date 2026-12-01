import { prisma } from '../db/prisma';
import { recordAuditEvent } from './auditService';

/**
 * The patient's own "no SMS" switch (Account tab), the same flag front desk
 * sets at walk-in check-in. When on, service SMS (check-in confirmations,
 * visit summaries, receipts, reminders, invitations) stop; codes the patient
 * asks for (PIN reset, record-sharing code) are still sent. See
 * sendPatientSms in smsService.ts.
 */
export interface SmsPreference {
  smsOptOut: boolean;
  updatedAt: string | null;
}

export async function getSmsPreference(patientId: string): Promise<SmsPreference> {
  const p = await prisma.patient.findUniqueOrThrow({ where: { id: patientId }, select: { smsOptOut: true, smsOptOutUpdatedAt: true } });
  return { smsOptOut: p.smsOptOut, updatedAt: p.smsOptOutUpdatedAt?.toISOString() ?? null };
}

export async function setSmsPreference(patientId: string, smsOptOut: boolean): Promise<SmsPreference> {
  const current = await getSmsPreference(patientId);
  if (current.smsOptOut === smsOptOut) return current;
  const updated = await prisma.patient.update({
    where: { id: patientId },
    data: { smsOptOut, smsOptOutUpdatedAt: new Date() },
    select: { smsOptOut: true, smsOptOutUpdatedAt: true },
  });
  await recordAuditEvent({
    actorType: 'PATIENT',
    actorId: patientId,
    action: 'PATIENT_SMS_PREFERENCE_CHANGED',
    entityType: 'Patient',
    entityId: patientId,
    clinicId: null,
    metadata: { smsOptOut, source: 'PORTAL_ACCOUNT' },
  });
  return { smsOptOut: updated.smsOptOut, updatedAt: updated.smsOptOutUpdatedAt?.toISOString() ?? null };
}
