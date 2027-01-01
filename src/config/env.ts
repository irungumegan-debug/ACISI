import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.string().default('info'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),

  AT_USERNAME: z.string().min(1, 'AT_USERNAME is required'),
  AT_API_KEY: z.string().min(1, 'AT_API_KEY is required'),
  AT_USSD_SERVICE_CODE: z.string().optional(),

  /**
   * Mobile Sasa (live SMS, sender ID "ACISI"). When the token is set, every
   * SMS goes through Mobile Sasa instead of Africa's Talking (still used for
   * USSD). The token is a secret: only in /etc/acisi/acisi.env, never logged.
   */
  MOBILESASA_API_TOKEN: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().optional()),
  MOBILESASA_SENDER_ID: z.string().trim().min(1).default('ACISI'),
  /**
   * The ACISI sender ID is approved on Safaricom only, so codes are not even
   * tried on other networks (the screen explains instead). Set to "false"
   * once Airtel/Telkom approve the sender ID too.
   */
  MOBILESASA_SAFARICOM_ONLY: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  // USSD is not in use yet: /api/ussd answers 404 unless this is exactly
  // "true". The USSD code itself stays in src/ussd/, untouched, ready to be
  // switched back on.
  USSD_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // ACISI QMS integration API for a hospital's own system (src/qms/integration/):
  // /api/qms/v1 answers 404, and no webhook is sent, unless this is exactly "true".
  // Each hospital also needs a key its admin makes in Queue setup.
  QMS_API_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // Single sign-on for staff with a hospital's Microsoft 365 or Google Workspace
  // accounts (src/dashboard/sso/): off unless exactly "true"; each clinic's
  // admin then fills in Settings → Single sign-on. The PIN login always stays.
  SSO_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Where the providers send people back; the app registration must list <this>/api/staff/auth/sso/callback. */
  SSO_REDIRECT_BASE: z.string().url().default('https://acisi.co.ke'),

  MPESA_ENV: z.enum(['sandbox', 'production']).default('sandbox'),
  MPESA_CONSUMER_KEY: z.string().min(1, 'MPESA_CONSUMER_KEY is required'),
  MPESA_CONSUMER_SECRET: z.string().min(1, 'MPESA_CONSUMER_SECRET is required'),
  /**
   * Paybill: the paybill number. Buy Goods: the STORE (head-office) number,
   * which Daraja wants in BusinessShortCode, the password and the status
   * query; the till itself goes in MPESA_TILL_NUMBER.
   */
  MPESA_SHORTCODE: z.string().min(1, 'MPESA_SHORTCODE is required'),
  /**
   * Set for a Buy Goods till: prompts are sent as CustomerBuyGoodsOnline with
   * this till as PartyB. Leave unset for a Paybill. Never shown to patients.
   */
  MPESA_TILL_NUMBER: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().regex(/^\d+$/, 'MPESA_TILL_NUMBER must be digits only').optional(),
  ),
  MPESA_PASSKEY: z.string().min(1, 'MPESA_PASSKEY is required'),
  MPESA_CALLBACK_URL: z.string().url('MPESA_CALLBACK_URL must be a valid URL'),

  // ACISI's remote check-in fee. OFF unless this is exactly "true" (owner,
  // 1 Dec 2026: check-in is free for now while patients get used to ACISI;
  // the fee comes back later). Off: a remote check-in (web, USSD, or staff
  // checking in a booking) is saved as NO_FEE, KES 0, with no M-Pesa prompt,
  // nothing is shown as owed and nobody is restricted. The M-Pesa code all
  // stays, so switching it back on is this one setting.
  CHECKIN_FEE_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  CHECKIN_FEE_AMOUNT_KES: z.coerce.number().positive().default(100),
  // Restricting accounts over an unpaid check-in fee (C20). Off unless this
  // is exactly "true": switch it on only once the Terms of Service say so.
  // The profile notices and the "old fee + new fee" prompt work either way.
  FEE_RESTRICTION_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // --- Email (visit-summary delivery, opt-in at checkout) ---
  // Both optional, unlike the AT/Daraja vars above: email is a genuinely
  // optional delivery channel (many patients have none on file, and staff
  // must actively choose it), so the app must keep working fully — SMS
  // included — before either of these is ever configured.
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM_ADDRESS: z.string().optional(),

  // --- Clinic checkout payments via M-Pesa (optional; SANDBOX ONLY for now) ---
  // A separate Daraja app from ACISI's own (MPESA_* above, which only ever
  // collects the patient check-in fee). Used to send STK push prompts that
  // pay the CLINIC — ACISI never holds clinic money. Credentials live only
  // here, never in the database or code. If any are missing, "Request
  // payment" is unavailable and staff use the manual M-Pesa code instead.
  // Only 'sandbox' is accepted until per-clinic live credentials exist (see
  // "Planned features" in CLAUDE.md).
  CLINIC_MPESA_ENV: z.literal('sandbox').default('sandbox'),
  CLINIC_DARAJA_CONSUMER_KEY: z.string().optional(),
  CLINIC_DARAJA_CONSUMER_SECRET: z.string().optional(),
  /** Daraja sandbox shortcode — Safaricom's test paybill is 174379. */
  CLINIC_DARAJA_SHORTCODE: z.string().default('174379'),
  CLINIC_DARAJA_PASSKEY: z.string().optional(),
  /** Public HTTPS URL of /api/mpesa/clinic-callback. */
  CLINIC_MPESA_CALLBACK_URL: z.string().url().optional(),

  // --- Owner account bootstrap (optional) ---
  // Lets the owner account for the /owner site be created from the host's
  // environment settings (e.g. Railway variables) instead of a shell. Read
  // once at startup by ownerService.ensureOwnerFromEnv: if all three are set
  // and no owner exists for OWNER_EMAIL, one is created with a bcrypt hash of
  // OWNER_PASSWORD. Never overwrites an existing owner, so OWNER_PASSWORD
  // can (and should) be deleted once the account exists.
  OWNER_EMAIL: z.string().optional(),
  OWNER_NAME: z.string().optional(),
  OWNER_PASSWORD: z.string().optional(),

  // --- Uploaded patient files ---
  // A private directory on this server's own disk (never under the web
  // root, never a cloud bucket). Created on first upload, mode 0700. On the
  // server systemd creates /var/lib/acisi for the app (StateDirectory).
  FILE_STORAGE_DIR: z.string().default('/var/lib/acisi/uploads'),
  /** Uploads are refused when the disk has less free space than this (MB), so files can never fill it. */
  FILE_UPLOAD_MIN_FREE_MB: z.coerce.number().int().min(0).default(2048),

  /**
   * Multi-factor login for clinic admins and doctors: after the PIN, a
   * 6-digit code from an authenticator app (set up at their first login).
   * Needs no SMS, so it works while SMS is still in sandbox.
   */
  STAFF_MFA_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  /**
   * With STAFF_MFA_ENABLED: also allow the login code by SMS, for staff who
   * haven't set up an authenticator app. Off until real SMS delivery is
   * confirmed (with Africa's Talking in sandbox, codes never reach a phone).
   */
  STAFF_MFA_SMS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  /**
   * AES-256 key for health data and ID documents at rest (32 bytes, base64:
   * `openssl rand -base64 32`). Required on a live server. Keep a copy
   * offline with the backup key: without it encrypted data can't be read.
   */
  DATA_ENCRYPTION_KEY: z
    .string()
    .trim()
    .optional()
    .refine((v) => !v || Buffer.from(v, 'base64').length === 32, 'DATA_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)'),

  /**
   * DHA Health Information Exchange (HIE). Off until DHA issues ACISI's
   * client credentials (afyaconnect.dha@gmail.com). HIE_BASE_URL defaults to
   * DHA's development middleware; set the production URL only after DHA
   * certification. See docs/compliance/HIE-integration-plan.md.
   */
  HIE_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * SHA claims add-on (Social Health Authority: cover check, start visit,
   * claims). An optional add-on, not part of ACISI's core: off unless this
   * is exactly "true". With it off, every /api/staff/sha route answers 404
   * and the console shows no SHA panels. The code stays in src/hie/sha*.ts,
   * ready to switch on. Also needs HIE_ENABLED with DHA's credentials, since
   * SHA claims go through DHA's AfyaConnect API.
   */
  SHA_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  HIE_BASE_URL: z.string().url().default('https://ilm-dev.dha.go.ke/uat-middleware/api/v1'),
  HIE_CLIENT_ID: z.string().trim().optional(),
  HIE_CLIENT_SECRET: z.string().trim().optional(),

  STAFF_PIN_SALT_ROUNDS: z.coerce.number().int().min(4).max(15).default(10),

  USSD_SESSION_TTL_SECONDS: z.coerce.number().int().positive().default(170),
});

export type Env = z.infer<typeof envSchema>;

/** Safaricom's public sandbox shortcode: never valid on a live server. */
const DARAJA_SANDBOX_SHORTCODE = '174379';
/** The lowest check-in fee a live server will start with (catches a leftover test value such as 1). */
export const MIN_LIVE_CHECKIN_FEE_KES = 50;

/**
 * Extra rules for a live server (MPESA_ENV=production). ACISI's check-in
 * fee is taken by Buy Goods only, so a live server must have a till and can
 * never fall back to Paybill. Returns one message per problem; the app
 * refuses to start if there are any. Messages name settings, never values.
 */
export function productionMpesaProblems(e: Env): string[] {
  if (e.MPESA_ENV !== 'production') return [];
  const problems: string[] = [];
  if (!e.MPESA_TILL_NUMBER) {
    problems.push('MPESA_TILL_NUMBER: required when MPESA_ENV=production (check-in fees are paid by Buy Goods to the till)');
  } else if (e.MPESA_TILL_NUMBER === e.MPESA_SHORTCODE.trim()) {
    problems.push(
      'MPESA_TILL_NUMBER: must not be the same as MPESA_SHORTCODE (MPESA_SHORTCODE is the shortcode the passkey was issued for; the till goes in MPESA_TILL_NUMBER)',
    );
  }
  if (e.MPESA_SHORTCODE.trim() === DARAJA_SANDBOX_SHORTCODE) {
    problems.push("MPESA_SHORTCODE: is Safaricom's sandbox test shortcode; set the live shortcode the production passkey was issued for");
  }
  if (!e.MPESA_CALLBACK_URL.startsWith('https://')) {
    problems.push('MPESA_CALLBACK_URL: must start with https:// when MPESA_ENV=production');
  }
  if (e.CHECKIN_FEE_ENABLED && e.CHECKIN_FEE_AMOUNT_KES < MIN_LIVE_CHECKIN_FEE_KES) {
    problems.push(`CHECKIN_FEE_AMOUNT_KES: must be at least ${MIN_LIVE_CHECKIN_FEE_KES} when MPESA_ENV=production (is a test value still set?)`);
  }
  return problems;
}

/** A live server never stores health data unencrypted. */
export function productionEncryptionProblems(e: Env): string[] {
  if (e.NODE_ENV !== 'production' || e.DATA_ENCRYPTION_KEY) return [];
  return ['DATA_ENCRYPTION_KEY: required when NODE_ENV=production (create one with: openssl rand -base64 32)'];
}

/** HIE switched on without the credentials DHA issued. */
export function hieProblems(e: Env): string[] {
  if (!e.HIE_ENABLED || (e.HIE_CLIENT_ID && e.HIE_CLIENT_SECRET)) return [];
  return ['HIE_CLIENT_ID and HIE_CLIENT_SECRET: required when HIE_ENABLED=true (credentials from DHA)'];
}

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const parsed = envSchema.safeParse(source);
  const issues = parsed.success
    ? [...productionMpesaProblems(parsed.data), ...productionEncryptionProblems(parsed.data), ...hieProblems(parsed.data)]
    : parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  if (issues.length > 0) {
    throw new Error(`Invalid environment configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
  }
  return (parsed as { data: Env }).data;
}

function loadEnv(): Env {
  return parseEnv(process.env);
}

export const env = loadEnv();

export const mpesaBaseUrl =
  env.MPESA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
