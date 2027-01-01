import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { clearLockout, isLockedOut, lockoutMessage, LockoutSubject, recordWrongPin } from '../services/pinLockout';
import {
  findActiveStaffWithClinicByCode,
  verifyStaffPin,
} from '../services/staffService';
import {
  createDashboardSession,
  dashboardSessionTtlSeconds,
  destroyDashboardSession,
  loadDashboardSession,
  DashboardSession,
  SESSION_COOKIE_NAME,
} from './session';
import { auditLogout } from '../services/securityAudit';
import { markSessionActive } from '../services/idleTimeout';
import { logger } from '../utils/logger';
import { Clinic, Staff } from '@prisma/client';
import { recordAuditEvent } from '../services/auditService';
import { prisma } from '../db/prisma';
import { redis } from '../config/redis';
import { env } from '../config/env';
import { auditSsoRefused, finishSso, SSO_STATE_COOKIE, SsoError, startSso } from './sso/ssoService';
import {
  isTrustedDevice,
  confirmAppSetup,
  MfaError,
  mfaRequiredFor,
  rememberDevice,
  startAppSetup,
  startLoginChallenge,
  TRUSTED_DEVICE_COOKIE,
  TRUSTED_DEVICE_DAYS,
  verifyLoginCode,
  mfaSetupDueAt,
  mfaSetupOverdue,
} from '../services/staffMfaService';

export interface AuthenticatedRequest extends Request {
  dashboardSession: DashboardSession;
}


const loginSchema = z.object({
  staffCode: z.string().min(1),
  pin: z.string().min(1),
});

export const authRouter = Router();

authRouter.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Staff ID and PIN are required' });
    return;
  }

  const staffCode = parsed.data.staffCode.trim().toUpperCase();
  const staff = await findActiveStaffWithClinicByCode(staffCode);
  // Counted per account (one staff ID is one account), so a lockout holds
  // however the request is made.
  const subject: LockoutSubject = staff ? `staff:${staff.id}` : `unknown:staff:${staffCode}`;

  if (await isLockedOut(subject)) {
    res.status(429).json({ error: lockoutMessage() });
    return;
  }

  const isValid = staff ? await verifyStaffPin(staff, parsed.data.pin) : false;

  if (!staff || !isValid) {
    const nowLocked = await recordWrongPin(subject);
    res.status(nowLocked ? 429 : 401).json({ error: nowLocked ? lockoutMessage() : 'Invalid staff ID or PIN' });
    return;
  }

  await clearLockout(subject);

  // Admins and doctors who set up an authenticator app (Settings → Multi-factor
  // login): the app code as well, unless this device was remembered.
  if (mfaRequiredFor(staff.role) && !(await isTrustedDevice(staff.id, req.cookies?.[TRUSTED_DEVICE_COOKIE] as string | undefined))) {
    try {
      const challenge = await startLoginChallenge(staff);
      if (challenge) {
        res.json(challenge);
        return;
      }
    } catch (err) {
      if (err instanceof MfaError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      throw err;
    }
  }

  await issueStaffSession(staff, req, res);
});

/** Creates the console session and its cookie, and answers the login request. */
async function issueStaffSession(staff: Staff & { clinic: Clinic }, req: Request, res: Response): Promise<void> {
  await setStaffSessionCookie(staff, req, res);
  res.json({ staffName: staff.name, clinicName: staff.clinic.name, role: staff.role });
}

/** Creates the console session and sets its cookie (the caller answers the request). */
async function setStaffSessionCookie(staff: Staff & { clinic: Clinic }, req: Request, res: Response): Promise<void> {
  const token = await createDashboardSession({
    staffId: staff.id,
    staffCode: staff.staffCode,
    staffName: staff.name,
    role: staff.role,
    clinicId: staff.clinicId,
    clinicName: staff.clinic.name,
    departmentId: staff.departmentId,
    qmsOnly: staff.clinic.qmsOnly,
    qmsEnabled: staff.clinic.qmsEnabled,
  });

  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    // req.secure (not env.NODE_ENV, which Railway never sets to
    // 'production') reflects whether this request actually arrived over
    // HTTPS, via the trust proxy setting in app.ts honoring
    // X-Forwarded-Proto from the platform's TLS-terminating edge proxy.
    secure: req.secure,
    sameSite: 'lax',
    maxAge: dashboardSessionTtlSeconds(staff.role) * 1000,
  });
}

const verifyCodeSchema = z.object({
  challengeId: z.string().min(1).max(100),
  code: z.string().trim().regex(/^\d{6}$/, 'The code is 6 digits'),
  rememberDevice: z.boolean().optional(),
});

/** Second step of an admin's or doctor's login: the 6-digit code from the authenticator app (or SMS). */
authRouter.post('/login/verify', async (req, res) => {
  const parsed = verifyCodeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Enter the 6-digit code' });
    return;
  }
  let who: { staffId: string; staffCode: string; method: string };
  try {
    who = await verifyLoginCode(parsed.data.challengeId, parsed.data.code);
  } catch (err) {
    if (err instanceof MfaError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
  const staff = await findActiveStaffWithClinicByCode(who.staffCode);
  if (!staff || staff.id !== who.staffId) {
    res.status(401).json({ error: 'Log in again' });
    return;
  }
  if (await isLockedOut(`staff:${staff.id}`)) {
    res.status(429).json({ error: lockoutMessage() });
    return;
  }
  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: staff.id,
    staffId: staff.id,
    clinicId: staff.clinicId,
    action: 'STAFF_LOGIN_CODE_VERIFIED',
    entityType: 'Staff',
    entityId: staff.id,
    metadata: { rememberDevice: parsed.data.rememberDevice === true, method: who.method },
  });
  if (parsed.data.rememberDevice) {
    res.cookie(TRUSTED_DEVICE_COOKIE, await rememberDevice(staff.id), {
      httpOnly: true,
      secure: req.secure,
      sameSite: 'lax',
      maxAge: TRUSTED_DEVICE_DAYS * 24 * 60 * 60 * 1000,
    });
  }
  await issueStaffSession(staff, req, res);
});

/* -------------------------------------------- single sign-on (src/dashboard/sso/) */

const ssoStartSchema = z.object({ email: z.string().trim().email('Enter your work email').max(254) });
const SSO_START_LIMIT = 20;

/** Whether the login page offers "Sign in with your work account" (the server switch only; no clinic list). */
authRouter.get('/sso/available', (_req, res) => {
  res.json({ available: env.SSO_ENABLED });
});

/** Step 1: the work email picks the clinic; answers where to send the browser. */
authRouter.post('/sso/start', async (req, res) => {
  const parsed = ssoStartSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Enter your work email' });
  const bucket = `sso:start:${req.ip}`;
  const tries = await redis.incr(bucket);
  if (tries === 1) await redis.expire(bucket, 600);
  if (tries > SSO_START_LIMIT) return void res.status(429).json({ error: 'Too many tries. Wait a few minutes.' });
  try {
    const { url, state } = await startSso(parsed.data.email);
    res.cookie(SSO_STATE_COOKIE, state, { httpOnly: true, secure: req.secure, sameSite: 'lax', maxAge: 10 * 60 * 1000, path: '/api/staff/auth/sso' });
    res.json({ url });
  } catch (err) {
    if (err instanceof SsoError) return void res.status(err.status).json({ error: err.message, code: err.code });
    logger.error({ err }, 'Single sign-on could not start');
    res.status(502).json({ error: 'Your organisation’s sign-in could not be reached. Try again, or use your staff ID and PIN.' });
  }
});

/** Step 2: the provider sends the browser back here; ends on the console. */
authRouter.get('/sso/callback', async (req, res) => {
  const q = req.query as Record<string, string | undefined>;
  const cookieState = req.cookies?.[SSO_STATE_COOKIE] as string | undefined;
  res.clearCookie(SSO_STATE_COOKIE, { path: '/api/staff/auth/sso' });
  const back = (fragment: string) => res.redirect(303, `/console/login#${fragment}`);
  let staff: Staff & { clinic: Clinic };
  try {
    staff = await finishSso({ code: q.code, state: q.state, error: q.error, cookieState });
  } catch (err) {
    const code = err instanceof SsoError ? err.code : 'error';
    if (!(err instanceof SsoError)) logger.error({ err }, 'Single sign-on could not finish');
    await auditSsoRefused(code).catch(() => undefined);
    return back(`sso_error=${encodeURIComponent(code)}`);
  }
  if (await isLockedOut(`staff:${staff.id}`)) return back('sso_error=locked');
  await recordAuditEvent({ actorType: 'STAFF', actorId: staff.id, staffId: staff.id, clinicId: staff.clinicId, action: 'STAFF_SSO_LOGIN', entityType: 'Staff', entityId: staff.id });
  // Admins and doctors: ACISI's own authenticator code as well, as with the PIN.
  if (mfaRequiredFor(staff.role) && !(await isTrustedDevice(staff.id, req.cookies?.[TRUSTED_DEVICE_COOKIE] as string | undefined))) {
    try {
      const challenge = await startLoginChallenge(staff);
      if (challenge) return back(`sso_challenge=${challenge.challengeId}&method=${challenge.method}${'phoneHint' in challenge && challenge.phoneHint ? `&hint=${encodeURIComponent(challenge.phoneHint)}` : ''}`);
    } catch (err) {
      if (err instanceof MfaError) return back('sso_error=locked');
      throw err;
    }
  }
  await setStaffSessionCookie(staff, req, res);
  res.redirect(303, '/console/');
});

authRouter.post('/logout', async (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  if (token) {
    const session = await loadDashboardSession(token);
    await destroyDashboardSession(token);
    if (session) await auditLogout('staff', session);
  }
  res.clearCookie(SESSION_COOKIE_NAME);
  res.status(204).send();
});

/**
 * The console pings this when someone actually types, clicks or scrolls
 * (at most once a minute), keeping the session from the inactivity logoff.
 */
authRouter.post('/activity', requireStaffSession, (_req, res) => {
  res.status(204).send();
});

authRouter.get('/me', requireStaffSession, (req, res) => {
  res.json((req as AuthenticatedRequest).dashboardSession);
});

/**
 * Settings → Multi-factor login, for the logged-in person themselves
 * (admins and doctors). `available` is false until STAFF_MFA_ENABLED=true
 * on the server, and for other roles.
 */
authRouter.get('/mfa', requireStaffSession, async (req, res) => {
  const { staffId, role } = (req as AuthenticatedRequest).dashboardSession;
  const staff = await prisma.staff.findUnique({ where: { id: staffId }, select: { totpEnabledAt: true, createdAt: true } });
  const available = mfaRequiredFor(role);
  const setUp = Boolean(staff?.totpEnabledAt);
  res.json({
    available,
    setUp,
    setUpAt: staff?.totpEnabledAt?.toISOString() ?? null,
    requiredBy: available && !setUp && staff ? mfaSetupDueAt(staff.createdAt).toISOString() : null,
    overdue: available && !setUp ? await mfaSetupOverdue(staffId, role) : false,
  });
});

authRouter.post('/mfa/setup', requireStaffSession, async (req, res) => {
  const { staffId, staffCode, clinicId, role } = (req as AuthenticatedRequest).dashboardSession;
  if (!mfaRequiredFor(role)) {
    res.status(403).json({ error: 'Multi-factor login is not switched on for your role' });
    return;
  }
  res.json(await startAppSetup({ id: staffId, staffCode, clinicId }));
});

const confirmSetupSchema = z.object({
  setupId: z.string().min(1).max(100),
  code: z.string().trim().regex(/^\d{6}$/, 'The code is 6 digits'),
});

authRouter.post('/mfa/setup/confirm', requireStaffSession, async (req, res) => {
  const { staffId, role } = (req as AuthenticatedRequest).dashboardSession;
  if (!mfaRequiredFor(role)) {
    res.status(403).json({ error: 'Multi-factor login is not switched on for your role' });
    return;
  }
  const parsed = confirmSetupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Enter the 6-digit code' });
    return;
  }
  try {
    await confirmAppSetup(staffId, parsed.data.setupId, parsed.data.code);
  } catch (err) {
    if (err instanceof MfaError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    throw err;
  }
  res.json({ setUp: true });
});

/**
 * Staff and doctors don't reset their own PIN (owner's decision, 23 Nov
 * 2026): their clinic admin does it in Settings → Staff → Reset PIN, and
 * another admin at the clinic (or ACISI, with the reset-staff-pin server
 * script) resets an admin's. These two endpoints stay only to tell older
 * pages where to go; no code is sent or accepted.
 */
export const STAFF_PIN_RESET_BY_ADMIN_MESSAGE =
  'Staff PINs are reset by your clinic admin: ask them to open Settings → Staff and tap "Reset PIN" next to your name. ' +
  'If you are the clinic admin, ask another admin at your clinic, or contact ACISI support.';

authRouter.post('/forgot-pin', (_req, res) => {
  res.json({ message: STAFF_PIN_RESET_BY_ADMIN_MESSAGE });
});

authRouter.post('/reset-pin', (_req, res) => {
  res.status(410).json({ error: STAFF_PIN_RESET_BY_ADMIN_MESSAGE });
});

/** What an admin or doctor past the multi-factor deadline can still reach. */
const MFA_SETUP_ALLOWED_PATHS = /^\/api\/staff\/(auth|legal)(\/|$)/;
/** All a queue-only (ACISI QMS) clinic's staff can reach: never patient records. */
const QMS_ONLY_ALLOWED_PATHS = /^\/api\/staff\/(auth|legal|qms|clinic)(\/|$)/;
export const QMS_ONLY_REFUSED_MESSAGE = 'This account uses ACISI QMS (queue management) only.';
export const MFA_SETUP_REQUIRED_MESSAGE =
  'Set up multi-factor login to continue: open Settings → Multi-factor login. The deadline for your account has passed.';

export async function requireStaffSession(req: Request, res: Response, next: NextFunction): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  if (!token) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }

  try {
    const session = await loadDashboardSession(token);
    if (!session) {
      res.status(401).json({ error: 'Session expired' });
      return;
    }
    (req as AuthenticatedRequest).dashboardSession = session;
    const path = `${req.baseUrl}${req.path}`;
    if (session.qmsOnly && !QMS_ONLY_ALLOWED_PATHS.test(path)) {
      res.status(403).json({ error: QMS_ONLY_REFUSED_MESSAGE, code: 'QMS_ONLY' });
      return;
    }
    // Past the multi-factor deadline without an authenticator app: only
    // login/Settings → Multi-factor login (and legal acceptance) until set up.
    if (!MFA_SETUP_ALLOWED_PATHS.test(path) && (await mfaSetupOverdue(session.staffId, session.role))) {
      res.status(403).json({ error: MFA_SETUP_REQUIRED_MESSAGE, code: 'MFA_SETUP_REQUIRED' });
      return;
    }
    // A change made by the person counts as activity; background reads don't.
    if (req.method !== 'GET') await markSessionActive('staff', token);
    next();
  } catch (err) {
    logger.error({ err }, 'Failed to validate dashboard session');
    res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Front-desk work (queue, walk-ins, billing, checkout, patient details,
 * appointments, phone verification): receptionists, clinicians and clinic
 * admins only. Written as an allow-list so any other role (doctors, lab
 * technicians, and any role added later) is refused by default.
 */
export const FRONT_DESK_ROLES: readonly string[] = ['RECEPTIONIST', 'CLINICIAN', 'ADMIN'];

export function isFrontDeskRole(role: string): boolean {
  return FRONT_DESK_ROLES.includes(role);
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const { role } = (req as AuthenticatedRequest).dashboardSession;
  if (role !== 'ADMIN') {
    res.status(403).json({ error: 'Admin access required' });
    return;
  }
  next();
}
