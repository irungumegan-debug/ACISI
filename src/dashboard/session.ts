import crypto from 'node:crypto';
import { redis } from '../config/redis';
import { CLINIC_ADMIN_SESSION_TTL_SECONDS, DASHBOARD_SESSION_TTL_SECONDS } from '../config/constants';
import { logger } from '../utils/logger';
import { isSessionRevoked } from '../services/sessionRevocation';
import { clearSessionActivity, isSessionIdle, markSessionActive } from '../services/idleTimeout';
import { auditSessionEnded } from '../services/securityAudit';

const SESSION_KEY_PREFIX = 'dashboard:session:';

/** Name of the httpOnly cookie carrying the opaque session token. */
export const SESSION_COOKIE_NAME = 'acisi_staff_session';

export interface DashboardSession {
  staffId: string;
  staffCode: string;
  staffName: string;
  role: string;
  clinicId: string;
  clinicName: string;
  /** Set only for department-scoped roles (doctors). Null for front desk/admin. */
  departmentId: string | null;
  /**
   * The clinic is a queue-only client (ACISI QMS, Clinic.qmsOnly): its staff
   * reach only login, legal, staff settings and the queue. Set at login; the
   * owner changing it ends the clinic's sessions.
   */
  qmsOnly?: boolean;
  /** The clinic's queue management (ACISI QMS) is on: the console shows the queue pages. */
  qmsEnabled?: boolean;
  /**
   * Epoch ms the session was created — compared against revocation markers
   * (see services/sessionRevocation.ts) so deactivating a staff member or
   * their clinic logs them out immediately. Set by createDashboardSession.
   */
  issuedAt?: number;
}

function key(token: string): string {
  return `${SESSION_KEY_PREFIX}${token}`;
}

/**
 * Opaque token, not a JWT — same "server holds the truth, client just holds
 * a lookup key" pattern as the USSD session store (src/ussd/session.ts).
 * No signing/verification complexity needed, and revocation is a single
 * Redis delete.
 */
/** 8 hours (a shift) for staff and doctors; 6 hours for clinic admins. */
export function dashboardSessionTtlSeconds(role: string): number {
  return role === 'ADMIN' ? CLINIC_ADMIN_SESSION_TTL_SECONDS : DASHBOARD_SESSION_TTL_SECONDS;
}

export async function createDashboardSession(session: DashboardSession): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  await redis.set(key(token), JSON.stringify({ ...session, issuedAt: Date.now() }), 'EX', dashboardSessionTtlSeconds(session.role));
  await markSessionActive('staff', token);
  return token;
}

export async function loadDashboardSession(token: string): Promise<DashboardSession | null> {
  const raw = await redis.get(key(token));
  if (!raw) return null;
  let session: DashboardSession;
  try {
    session = JSON.parse(raw) as DashboardSession;
  } catch (err) {
    logger.warn({ err }, 'Failed to parse cached dashboard session; treating as invalid');
    return null;
  }
  if (await isSessionRevoked([`staff:${session.staffId}`, `clinic:${session.clinicId}`], session.issuedAt)) {
    await redis.del(key(token));
    await auditSessionEnded('staff', session, 'revoked');
    return null;
  }
  // Logged off after IDLE_LOGOFF_SECONDS without activity.
  if (await isSessionIdle('staff', token)) {
    await redis.del(key(token));
    await auditSessionEnded('staff', session, 'idle');
    return null;
  }
  return session;
}

export async function destroyDashboardSession(token: string): Promise<void> {
  await redis.del(key(token));
  await clearSessionActivity('staff', token);
}
