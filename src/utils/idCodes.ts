import crypto from 'node:crypto';
import { pinPolicyError } from './pinPolicy';

/**
 * Excludes visually-ambiguous characters (0/O, 1/I/L) so codes are easy to
 * read back over a phone call or copy from a screen without transcription
 * errors.
 */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function randomCode(length: number): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[(bytes[i] as number) % CODE_ALPHABET.length];
  }
  return out;
}

/** e.g. "ACI-7F2K" */
export function generatePatientCode(): string {
  return `ACI-${randomCode(4)}`;
}

/** e.g. "ACI-STF-7F2K" */
/** Short bill number for receipts and paybill references, e.g. "B-7F2K9Q". */
export function generateBillNumber(): string {
  return `B-${randomCode(6)}`;
}

export function generateStaffCode(): string {
  return `ACI-STF-${randomCode(4)}`;
}

/** e.g. "SUNRISE-7F2K", derived from the clinic name with a random suffix for uniqueness. */
export function generateClinicInviteCode(clinicName: string): string {
  const slug =
    clinicName
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '')
      .slice(0, 12) || 'CLINIC';
  return `${slug}-${randomCode(4)}`;
}

/** Six-digit numeric OTP, sent by SMS. */
export function generateOtpCode(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Six-digit numeric temporary PIN — for an admin-initiated PIN reset, not an OTP (this one becomes the new login credential, not a single-use code). */
/** A random 6-digit PIN that itself passes the PIN rules (no dates, repeats or sequences). */
export function generateTemporaryPin(): string {
  for (;;) {
    const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    if (!pinPolicyError(pin)) return pin;
  }
}

/** Three-digit USSD clinic-selection code, e.g. "482". */
export function generateUssdCode(): string {
  return String(crypto.randomInt(100, 1000));
}

/** Prescription reference printed on the patient's prescription PDF, e.g. "RX-7F2K-9QMH" (31^8 ≈ 850 billion). */
export function generatePrescriptionRef(): string {
  return `RX-${randomCode(4)}-${randomCode(4)}`;
}

/** "rx 7f2k9qmh", "RX-7F2K-9QMH " -> "RX-7F2K-9QMH"; null if it can't be one. */
export function normalisePrescriptionRef(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^RX/, '');
  if (!/^[A-Z0-9]{8}$/.test(s)) return null;
  return `RX-${s.slice(0, 4)}-${s.slice(4)}`;
}
