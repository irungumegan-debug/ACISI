/**
 * Bump CONSENT_VERSION whenever CONSENT_PROMPT_TEXT or
 * CROSS_CLINIC_CONSENT_PROMPT_TEXT changes meaningfully. Consent rows store
 * the version that was shown, so we can always reproduce exactly what a
 * patient agreed to — required for Data Protection Act accountability, not
 * just nice-to-have.
 */
export const CONSENT_VERSION = 'v2';

/** Required to register at all — creating a basic record at this clinic. */
export const CONSENT_PROMPT_TEXT =
  'ACISI will create a basic health record for you (name, visits) so this clinic can serve you now and on ' +
  'future visits. Agree?';

/** Optional, defaults to declined — separate from CONSENT_PROMPT_TEXT above. */
export const CROSS_CLINIC_CONSENT_PROMPT_TEXT =
  'Should other ACISI-connected clinics be able to see this record too, so any clinic you visit has your ' +
  'history? You can still check in elsewhere either way.';

export const MAX_STAFF_PIN_ATTEMPTS = 3;

export const HISTORY_ENCOUNTER_LIMIT = 5;

/** Clinics shown per page in the USSD check-in clinic-selection menu. */
export const CLINICS_PER_PAGE = 5;

/** Staff dashboard web session lifetime — roughly a shift. Also the patient portal's. */
export const DASHBOARD_SESSION_TTL_SECONDS = 8 * 60 * 60;

/** Clinic admins (role ADMIN) see payments, staff and settings, so their sessions are shorter. */
export const CLINIC_ADMIN_SESSION_TTL_SECONDS = 6 * 60 * 60;

/** Staff and patients are logged off after this long with no activity (see services/idleTimeout.ts). */
export const IDLE_LOGOFF_SECONDS = 15 * 60;

/**
 * Owner site session lifetime — deliberately much shorter than a staff
 * shift, since an owner session can read and delete every record on the
 * platform.
 */
export const OWNER_SESSION_TTL_SECONDS = 2 * 60 * 60;

/**
 * Minimum length for the owner's password (set via scripts/createOwner.ts): 12, the owner's choice
 * (29 Nov 2026, penetration test finding PT-01; was 6). Applies when a password is set or reset;
 * an existing password keeps working. Wrong tries are locked out (pinLockout).
 */
export const OWNER_PASSWORD_MIN_LENGTH = 12;

/**
 * The one setting for wrong-PIN lockout (and the owner's wrong passwords):
 * after `maxAttempts` wrong tries within `windowMinutes`, the ACCOUNT is
 * locked for `lockMinutes`, however the phone number or ID was typed. Used
 * by web login (patients, staff, owner), the doctor's signing PIN and the
 * delete-account PIN — see services/pinLockout.ts. Change it here only.
 */
export const PIN_LOCKOUT = { maxAttempts: 5, windowMinutes: 5, lockMinutes: 5 } as const;

/** Older names, kept in step with PIN_LOCKOUT. */
export const LOGIN_RATE_LIMIT_MAX_ATTEMPTS = PIN_LOCKOUT.maxAttempts;
export const LOGIN_RATE_LIMIT_WINDOW_SECONDS = PIN_LOCKOUT.windowMinutes * 60;

/** Patient PIN-reset OTP: how long a code is valid, and how many guesses it tolerates. */
export const OTP_TTL_SECONDS = 10 * 60;
export const OTP_MAX_VERIFY_ATTEMPTS = 5;

/** Guards against SMS-bombing a phone number with repeated OTP requests. */
export const OTP_REQUEST_RATE_LIMIT_MAX_ATTEMPTS = 3;
export const OTP_REQUEST_RATE_LIMIT_WINDOW_SECONDS = PIN_LOCKOUT.windowMinutes * 60;

/** After this many SMS failures in a row, the owner page warns that Africa's Talking may be down. */
export const SMS_FAILURE_WARNING_THRESHOLD = 3;

/** After this many M-Pesa check-in prompts in a row fail or time out, the owner page warns to check Daraja/Safaricom. */
export const MPESA_FAILURE_WARNING_THRESHOLD = 3;

/** "Resend prompt" on the patient's check-in screen: at most this many per check-in. */
export const MAX_PROMPT_RESENDS_PER_CHECK_IN = 3;

/**
 * …and not until the previous prompt has had this long. An STK prompt
 * stays on the phone for about a minute; resending sooner could leave two
 * live prompts for the same fee.
 */
export const PROMPT_RESEND_WAIT_SECONDS = 60;

/** A "Request records" or phone-verification code is valid this long after it is shown or sent. */
export const ONE_TIME_CODE_TTL_SECONDS = 10 * 60;
/** Wrong tries allowed on one such code before it stops working. */
export const ONE_TIME_CODE_MAX_ATTEMPTS = 5;

/** Appointment reminder SMS go out the day before, from this hour (Kenya time). */
export const APPOINTMENT_REMINDER_HOUR = 9;

/** A portal signup waiting for phone verification is kept this long, then deleted automatically. */
export const PENDING_SIGNUP_KEEP_DAYS = 14;

/**
 * Signup is "verify the phone first, then choose the PIN": after the SMS
 * code is confirmed, the patient has this long to choose their PIN (a
 * one-time token links the two steps). If it runs out, they ask for a new
 * code and verify again.
 */
export const PIN_SETUP_TOKEN_TTL_SECONDS = 30 * 60;

/** Shown when a signup or first-PIN code could not be sent (wording agreed with the owner). */
export const CODE_NOT_SENT_MESSAGE =
  "We couldn't send your code. You can still visit your clinic as normal – the front desk will verify your phone and finish setting up your account.";

/** Unpaid ACISI check-in fee (C20): from this many days the profile shows a reminder (no SMS). */
export const FEE_REMINDER_DAY = 7;
/** …and from this many days remote check-in and booking are restricted (only when FEE_RESTRICTION_ENABLED=true). */
export const FEE_RESTRICTION_DAY = 14;

/** ACISI plans and the SMS each includes per month (C24). The owner can override a clinic's allowance. */
export const CLINIC_PLANS = {
  STARTER: { label: 'Starter', smsAllowance: 500 },
  CLINIC: { label: 'Clinic', smsAllowance: 1500 },
  CLINIC_PLUS: { label: 'Clinic Plus', smsAllowance: 4000 },
} as const;

/** Charge per SMS above a clinic's monthly allowance, in KES. */
export const SMS_OVERAGE_KES = 2;

/**
 * The SMS sent to patients on a clinic's behalf, counted against its
 * allowance. Anything else (PIN, phone-verification and sharing codes, the
 * ACISI check-in fee SMS, the account-deleted notice) is never counted.
 */
export const CLINIC_COUNTED_SMS_PURPOSES: readonly string[] = ['PAYMENT_RECEIPT', 'CHECKOUT_SUMMARY', 'APPOINTMENT_REMINDER', 'WALK_IN_INVITE', 'LAB_RESULTS_READY', 'QUEUE_NEARLY_NEXT', 'QMS_TICKET', 'QMS_NEARLY_NEXT', 'QMS_CALL', 'QMS_FEEDBACK'];

/**
 * Every clinic should keep at least this many active admins (owner, 23 Nov
 * 2026), so one can reset the other's PIN. Below it the console shows a
 * reminder. Deactivating an admin is still allowed down to 1 (someone fired
 * must lose access at once).
 */
export const MIN_CLINIC_ADMINS = 2;

/**
 * Multi-factor login deadline (owner, 29 Nov 2026; penetration test PT-03):
 * admins and doctors have MFA_SETUP_GRACE_DAYS to set up their authenticator
 * app, counted from sign-up, or from MFA_DEADLINE_FROM for accounts that
 * existed before. After that they can still log in with their PIN, but the
 * console only lets them reach Settings → Multi-factor login until it is set
 * up (enforced on the server in requireStaffSession).
 */
export const MFA_SETUP_GRACE_DAYS = 14;
export const MFA_DEADLINE_FROM = new Date('2026-12-01T00:00:00+03:00');
