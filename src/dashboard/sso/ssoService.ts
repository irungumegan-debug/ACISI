import crypto from 'node:crypto';
import { Clinic, Staff } from '@prisma/client';
import { prisma } from '../../db/prisma';
import { redis } from '../../config/redis';
import { env } from '../../config/env';
import { recordAuditEvent } from '../../services/auditService';
import { discover, expectedIssuers, IdTokenError, newPkce, SsoProvider, subjectKey, verifiedEmail, verifyIdToken } from './oidc';

/**
 * Staff single sign-on with the hospital's own work accounts (Microsoft 365 /
 * Entra ID, or Google Workspace). The person types their work email; its
 * domain picks the clinic; the provider checks who they are; ACISI matches
 * the account to one of the clinic's active staff (by the account ID after
 * the first time, by work email the first time). The provider never decides
 * the role: the role stays the one the clinic admin gave in ACISI. Admins and
 * doctors are still asked for their ACISI authenticator code. The PIN login
 * always keeps working.
 */

export const SSO_PROVIDERS: SsoProvider[] = ['MICROSOFT', 'GOOGLE'];
const STATE_TTL_SECONDS = 600;
const stateKey = (state: string) => `sso:state:${state}`;
export const SSO_STATE_COOKIE = 'acisi_sso_state';

export class SsoError extends Error {
  /** A short code for the login page and the audit log; never personal data. */
  constructor(readonly code: string, message: string, readonly status = 400) {
    super(message);
    this.name = 'SsoError';
  }
}

export function redirectUri(): string {
  return `${env.SSO_REDIRECT_BASE.replace(/\/$/, '')}/api/staff/auth/sso/callback`;
}

/* ------------------------------------------------------------- settings */

export interface SsoSettingsView {
  available: boolean;
  redirectUri: string;
  settings: { provider: SsoProvider; tenantId: string | null; clientId: string; emailDomain: string; enabled: boolean; hasSecret: boolean; updatedAt: Date } | null;
}

export async function getSsoSettings(clinicId: string): Promise<SsoSettingsView> {
  const row = await prisma.clinicSso.findUnique({ where: { clinicId } });
  return {
    available: env.SSO_ENABLED,
    redirectUri: redirectUri(),
    settings: row ? { provider: row.provider as SsoProvider, tenantId: row.tenantId, clientId: row.clientId, emailDomain: row.emailDomain, enabled: row.enabled, hasSecret: Boolean(row.ssoClientSecret), updatedAt: row.updatedAt } : null,
  };
}

export interface SsoSettingsInput {
  provider: SsoProvider;
  tenantId?: string | null;
  clientId: string;
  /** Empty or missing: keep the saved one. */
  clientSecret?: string | null;
  emailDomain: string;
  enabled: boolean;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PUBLIC_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'acisi.co.ke']);

export async function saveSsoSettings(clinicId: string, staffId: string, input: SsoSettingsInput): Promise<SsoSettingsView> {
  if (!SSO_PROVIDERS.includes(input.provider)) throw new SsoError('provider', 'Choose Microsoft or Google.');
  const tenantId = input.provider === 'MICROSOFT' ? (input.tenantId ?? '').trim().toLowerCase() : null;
  if (input.provider === 'MICROSOFT' && !GUID.test(tenantId ?? '')) throw new SsoError('tenant', 'The tenant (directory) ID is a code like 1a2b3c4d-....: Microsoft Entra admin centre → Overview.');
  const clientId = input.clientId.trim();
  if (!clientId || clientId.length > 200) throw new SsoError('client', 'Enter the application (client) ID.');
  const emailDomain = input.emailDomain.trim().toLowerCase().replace(/^@/, '');
  if (!DOMAIN.test(emailDomain)) throw new SsoError('domain', 'Enter your work email domain, for example hospital.ac.ke.');
  if (PUBLIC_MAIL.has(emailDomain)) throw new SsoError('domain', 'Use your organisation’s own email domain, not a public email service.');
  const taken = await prisma.clinicSso.findUnique({ where: { emailDomain } });
  if (taken && taken.clinicId !== clinicId) throw new SsoError('domain', 'Another clinic already uses this email domain. Contact ACISI support.', 409);
  const existing = await prisma.clinicSso.findUnique({ where: { clinicId } });
  const secret = input.clientSecret?.trim();
  if (!secret && !existing) throw new SsoError('secret', 'Enter the client secret.');
  if (secret && secret.length > 500) throw new SsoError('secret', 'That client secret is too long.');
  const data = { provider: input.provider, tenantId, clientId, emailDomain, enabled: input.enabled, updatedByStaffId: staffId, ...(secret ? { ssoClientSecret: secret } : {}) };
  if (existing) await prisma.clinicSso.update({ where: { clinicId }, data });
  else await prisma.clinicSso.create({ data: { ...data, clinicId, ssoClientSecret: secret! } });
  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: staffId,
    staffId,
    clinicId,
    action: 'SSO_SETTINGS_CHANGED',
    entityType: 'ClinicSso',
    entityId: clinicId,
    metadata: { provider: input.provider, domain: emailDomain, enabled: input.enabled, secretChanged: Boolean(secret) },
  });
  return getSsoSettings(clinicId);
}

/* ------------------------------------------------------------- sign-in */

interface StoredState {
  clinicId: string;
  verifier: string;
  nonce: string;
  provider: SsoProvider;
}

type Fetch = typeof fetch;

/** Step 1: the work email picks the clinic; answers the provider's sign-in address. */
export async function startSso(email: string, fetchFn: Fetch = fetch): Promise<{ url: string; state: string }> {
  if (!env.SSO_ENABLED) throw new SsoError('off', 'Single sign-on is not switched on.', 404);
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  const config = domain ? await prisma.clinicSso.findUnique({ where: { emailDomain: domain } }) : null;
  if (!config || !config.enabled) throw new SsoError('no_clinic', 'Your organisation doesn’t sign in to ACISI with work accounts. Use your staff ID and PIN.', 404);
  const provider = config.provider as SsoProvider;
  const d = await discover(provider, config.tenantId, fetchFn);
  const state = crypto.randomBytes(24).toString('base64url');
  const nonce = crypto.randomBytes(24).toString('base64url');
  const pkce = newPkce();
  const stored: StoredState = { clinicId: config.clinicId, verifier: pkce.verifier, nonce, provider };
  await redis.set(stateKey(state), JSON.stringify(stored), 'EX', STATE_TTL_SECONDS);
  const url = new URL(d.authorization_endpoint);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: 'code',
    redirect_uri: redirectUri(),
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    login_hint: email.trim().toLowerCase(),
    prompt: 'select_account',
    ...(provider === 'GOOGLE' ? { hd: config.emailDomain } : {}),
  }).toString();
  return { url: url.toString(), state };
}

/** Step 2: the provider sent the person back. Answers the ACISI staff member, or throws SsoError. */
export async function finishSso(
  input: { code?: string; state?: string; error?: string; cookieState?: string },
  fetchFn: Fetch = fetch,
): Promise<Staff & { clinic: Clinic }> {
  if (!env.SSO_ENABLED) throw new SsoError('off', 'Single sign-on is not switched on.', 404);
  if (input.error) throw new SsoError('provider_refused', 'Sign-in was cancelled or refused by your organisation.');
  if (!input.state || !input.code) throw new SsoError('bad_request', 'Sign-in didn’t finish. Try again.');
  // The state must come back to the same browser that started (cookie), and only once.
  if (!input.cookieState || input.cookieState.length !== input.state.length || !crypto.timingSafeEqual(Buffer.from(input.cookieState), Buffer.from(input.state))) {
    throw new SsoError('state_mismatch', 'Sign-in didn’t finish in this browser. Try again.');
  }
  const raw = await redis.get(stateKey(input.state));
  await redis.del(stateKey(input.state));
  if (!raw) throw new SsoError('expired', 'Sign-in took too long. Try again.');
  const st = JSON.parse(raw) as StoredState;
  const config = await prisma.clinicSso.findUnique({ where: { clinicId: st.clinicId } });
  if (!config || !config.enabled) throw new SsoError('no_clinic', 'Single sign-on is switched off for your clinic.');
  const provider = config.provider as SsoProvider;
  const d = await discover(provider, config.tenantId, fetchFn);

  const tokenRes = await fetchFn(d.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: input.code, redirect_uri: redirectUri(), client_id: config.clientId, client_secret: config.ssoClientSecret, code_verifier: st.verifier }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  const tokens = (await tokenRes.json().catch(() => ({}))) as { id_token?: string };
  if (!tokenRes.ok || !tokens.id_token) throw new SsoError('token_refused', 'Your organisation didn’t confirm the sign-in. Ask your IT team to check the ACISI app registration.');

  let claims;
  try {
    claims = await verifyIdToken(tokens.id_token, { issuers: expectedIssuers(provider, config.tenantId), audience: config.clientId, nonce: st.nonce, jwksUri: d.jwks_uri }, fetchFn);
  } catch (err) {
    throw new SsoError(err instanceof IdTokenError ? `token_${err.reason.replace(/\W+/g, '_')}` : 'token_invalid', 'The sign-in could not be checked. Try again.');
  }
  const email = verifiedEmail(provider, claims);
  if (!email || email.split('@')[1] !== config.emailDomain) throw new SsoError('wrong_domain', `Sign in with your @${config.emailDomain} account.`);
  if (provider === 'GOOGLE' && claims.hd !== config.emailDomain) throw new SsoError('wrong_domain', `Sign in with your @${config.emailDomain} account.`);

  const subject = subjectKey(provider, claims);
  let staff = await prisma.staff.findUnique({ where: { ssoSubject: subject }, include: { clinic: true } });
  if (!staff) {
    const matches = await prisma.staff.findMany({ where: { clinicId: config.clinicId, isActive: true, ssoSubject: null, email: { equals: email, mode: 'insensitive' } }, include: { clinic: true } });
    if (matches.length !== 1) throw new SsoError(matches.length ? 'email_not_unique' : 'no_staff', 'No ACISI staff account has this work email. Ask your clinic admin to add it (Settings → Staff).', 403);
    staff = await prisma.staff.update({ where: { id: matches[0]!.id }, data: { ssoSubject: subject }, include: { clinic: true } });
    await recordAuditEvent({ actorType: 'STAFF', actorId: staff.id, staffId: staff.id, clinicId: staff.clinicId, action: 'STAFF_SSO_LINKED', entityType: 'Staff', entityId: staff.id, metadata: { provider } });
  }
  if (staff.clinicId !== config.clinicId || !staff.isActive || !staff.clinic.isActive) throw new SsoError('inactive', 'This ACISI account is switched off. Ask your clinic admin.', 403);
  return staff;
}

/** Records a refused sign-in (code only: no email, no token). */
export async function auditSsoRefused(code: string, clinicId?: string): Promise<void> {
  await recordAuditEvent({ actorType: 'SYSTEM', clinicId, action: 'STAFF_SSO_REFUSED', entityType: 'ClinicSso', entityId: clinicId, metadata: { code } });
}
