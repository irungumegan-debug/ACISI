/** Staff single sign-on (Microsoft / Google, OpenID Connect) against a fake identity provider. */
import crypto from 'node:crypto';

const prismaMock = {
  clinicSso: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  staff: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
};
jest.mock('../../../src/db/prisma', () => ({ prisma: prismaMock }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
jest.mock('../../../src/config/redis', () => require('../../helpers/fakeRedis').fakeRedisModule());
const recordAuditEvent = jest.fn();
jest.mock('../../../src/services/auditService', () => ({ recordAuditEvent: (...a: unknown[]) => recordAuditEvent(...a) }));
const envOverride = { SSO_ENABLED: true, SSO_REDIRECT_BASE: 'https://acisi.co.ke' };
jest.mock('../../../src/config/env', () => {
  const actual = jest.requireActual('../../../src/config/env');
  return { ...actual, env: new Proxy(actual.env, { get: (t, k) => (k in envOverride ? envOverride[k as keyof typeof envOverride] : t[k as keyof typeof t]) }) };
});

import { clearOidcCache, verifyIdToken, verifiedEmail, subjectKey, IdTokenError } from '../../../src/dashboard/sso/oidc';
import { finishSso, saveSsoSettings, startSso, SsoError } from '../../../src/dashboard/sso/ssoService';

const TENANT = '11111111-2222-3333-4444-555555555555';
const ISS = `https://login.microsoftonline.com/${TENANT}/v2.0`;
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: 'jwk' }) as object), kid: 'k1', use: 'sig', alg: 'RS256' };
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

function sign(claims: Record<string, unknown>, opts: { kid?: string; key?: crypto.KeyObject; alg?: string } = {}): string {
  const header = Buffer.from(JSON.stringify({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${body}`), opts.key ?? privateKey).toString('base64url');
  return `${header}.${body}.${sig}`;
}

const now = () => Math.floor(Date.now() / 1000);
let tokenClaims: Record<string, unknown> = {};
let tokenStatus = 200;
let lastTokenBody: URLSearchParams | null = null;

const fakeFetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'Content-Type': 'application/json' } });
  if (url.endsWith('/.well-known/openid-configuration')) {
    return json({
      issuer: ISS,
      authorization_endpoint: `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`,
      token_endpoint: `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`,
      jwks_uri: `https://login.microsoftonline.com/${TENANT}/discovery/v2.0/keys`,
    });
  }
  if (url.endsWith('/discovery/v2.0/keys')) return json({ keys: [jwk] });
  if (url.endsWith('/oauth2/v2.0/token')) {
    lastTokenBody = new URLSearchParams(String(init?.body));
    return json(tokenStatus === 200 ? { id_token: sign(tokenClaims), access_token: 'x' } : { error: 'invalid_grant' }, tokenStatus);
  }
  return json({}, 404);
}) as unknown as typeof fetch;

const config = {
  id: 'sso-1',
  clinicId: 'clinic-a',
  provider: 'MICROSOFT',
  tenantId: TENANT,
  clientId: 'client-123',
  ssoClientSecret: 'secret-xyz',
  emailDomain: 'hospital.ac.ke',
  enabled: true,
  updatedByStaffId: 'admin-1',
  createdAt: new Date(),
  updatedAt: new Date(),
};
const activeClinic = { id: 'clinic-a', isActive: true, name: 'SUMC' };
const nurse = { id: 'staff-1', clinicId: 'clinic-a', isActive: true, role: 'FRONT_DESK', email: 'jane@hospital.ac.ke', ssoSubject: null, clinic: activeClinic };

beforeEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../../helpers/fakeRedis').resetFakeRedis();
  jest.clearAllMocks();
  clearOidcCache();
  envOverride.SSO_ENABLED = true;
  tokenStatus = 200;
  lastTokenBody = null;
  prismaMock.clinicSso.findUnique.mockImplementation(async ({ where }: { where: { emailDomain?: string; clinicId?: string } }) =>
    where.emailDomain === 'hospital.ac.ke' || where.clinicId === 'clinic-a' ? config : null,
  );
  prismaMock.staff.findUnique.mockResolvedValue(null);
  prismaMock.staff.findMany.mockResolvedValue([nurse]);
  prismaMock.staff.update.mockImplementation(async ({ data }: { data: object }) => ({ ...nurse, ...data }));
});

/** Runs step 1 and makes the token the provider will hand back for that sign-in. */
async function begin(claims: Record<string, unknown> = {}) {
  const { url, state } = await startSso('Jane@Hospital.ac.ke', fakeFetch);
  const nonce = new URL(url).searchParams.get('nonce')!;
  tokenClaims = { iss: ISS, aud: 'client-123', sub: 'sub-1', oid: 'oid-1', tid: TENANT, iat: now(), exp: now() + 3600, nonce, preferred_username: 'jane@hospital.ac.ke', ...claims };
  return { url: new URL(url), state };
}

describe('start', () => {
  it('sends the person to their own tenant with PKCE, state and nonce', async () => {
    const { url, state } = await begin();
    expect(url.origin + url.pathname).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`);
    expect(url.searchParams.get('client_id')).toBe('client-123');
    expect(url.searchParams.get('redirect_uri')).toBe('https://acisi.co.ke/api/staff/auth/sso/callback');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe(state);
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.toString()).not.toContain('secret');
  });

  it('refuses an email domain no clinic uses, and does nothing while the switch is off', async () => {
    await expect(startSso('x@gmail.com', fakeFetch)).rejects.toMatchObject({ code: 'no_clinic' });
    envOverride.SSO_ENABLED = false;
    await expect(startSso('jane@hospital.ac.ke', fakeFetch)).rejects.toMatchObject({ code: 'off' });
  });

  it('refuses a clinic whose admin has single sign-on switched off', async () => {
    prismaMock.clinicSso.findUnique.mockResolvedValue({ ...config, enabled: false });
    await expect(startSso('jane@hospital.ac.ke', fakeFetch)).rejects.toMatchObject({ code: 'no_clinic' });
  });
});

describe('finish', () => {
  it('signs in the staff member with this work email the first time, and links the account', async () => {
    const { state } = await begin();
    const staff = await finishSso({ code: 'c', state, cookieState: state }, fakeFetch);
    expect(staff.id).toBe('staff-1');
    expect(prismaMock.staff.update).toHaveBeenCalledWith(expect.objectContaining({ data: { ssoSubject: `${ISS}|oid:oid-1` } }));
    expect(lastTokenBody?.get('client_secret')).toBe('secret-xyz');
    expect(lastTokenBody?.get('code_verifier')).toBeTruthy();
    expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'STAFF_SSO_LINKED' }));
  });

  it('after the first time, finds the person by account ID (an email change at the provider does not matter)', async () => {
    prismaMock.staff.findUnique.mockResolvedValue({ ...nurse, ssoSubject: `${ISS}|oid:oid-1` });
    const { state } = await begin({ preferred_username: 'jane.w@hospital.ac.ke' });
    const staff = await finishSso({ code: 'c', state, cookieState: state }, fakeFetch);
    expect(staff.id).toBe('staff-1');
    expect(prismaMock.staff.findMany).not.toHaveBeenCalled();
  });

  it('uses each state once', async () => {
    const { state } = await begin();
    await finishSso({ code: 'c', state, cookieState: state }, fakeFetch);
    await expect(finishSso({ code: 'c', state, cookieState: state }, fakeFetch)).rejects.toMatchObject({ code: 'expired' });
  });

  it('refuses a sign-in that came back to a different browser', async () => {
    const { state } = await begin();
    await expect(finishSso({ code: 'c', state, cookieState: undefined }, fakeFetch)).rejects.toMatchObject({ code: 'state_mismatch' });
    await expect(finishSso({ code: 'c', state, cookieState: 'x'.repeat(state.length) }, fakeFetch)).rejects.toMatchObject({ code: 'state_mismatch' });
  });

  it.each([
    ['another tenant', { iss: 'https://login.microsoftonline.com/99999999-2222-3333-4444-555555555555/v2.0' }, 'token_wrong_issuer'],
    ['another app', { aud: 'someone-else' }, 'token_wrong_audience'],
    ['expired', { exp: now() - 600 }, 'token_expired'],
    ['a replayed nonce', { nonce: 'old' }, 'token_wrong_nonce'],
  ])('refuses a token from %s', async (_label, claims, code) => {
    const { state } = await begin(claims);
    await expect(finishSso({ code: 'c', state, cookieState: state }, fakeFetch)).rejects.toMatchObject({ code });
  });

  it('refuses an account outside the clinic’s email domain', async () => {
    const { state } = await begin({ preferred_username: 'jane@elsewhere.com' });
    await expect(finishSso({ code: 'c', state, cookieState: state }, fakeFetch)).rejects.toMatchObject({ code: 'wrong_domain' });
  });

  it('refuses when no staff member has that work email, or two do', async () => {
    prismaMock.staff.findMany.mockResolvedValue([]);
    let { state } = await begin();
    await expect(finishSso({ code: 'c', state, cookieState: state }, fakeFetch)).rejects.toMatchObject({ code: 'no_staff', status: 403 });
    prismaMock.staff.findMany.mockResolvedValue([nurse, { ...nurse, id: 'staff-2' }]);
    ({ state } = await begin());
    await expect(finishSso({ code: 'c', state, cookieState: state }, fakeFetch)).rejects.toMatchObject({ code: 'email_not_unique' });
  });

  it('only looks for staff in the clinic the domain belongs to, active and not yet linked', async () => {
    const { state } = await begin();
    await finishSso({ code: 'c', state, cookieState: state }, fakeFetch);
    expect(prismaMock.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ clinicId: 'clinic-a', isActive: true, ssoSubject: null }) }),
    );
  });

  it('refuses a linked account that was switched off in ACISI', async () => {
    prismaMock.staff.findUnique.mockResolvedValue({ ...nurse, isActive: false, ssoSubject: `${ISS}|oid:oid-1` });
    const { state } = await begin();
    await expect(finishSso({ code: 'c', state, cookieState: state }, fakeFetch)).rejects.toMatchObject({ code: 'inactive' });
  });

  it('refuses when the provider will not exchange the code, or the person cancelled', async () => {
    tokenStatus = 400;
    const { state } = await begin();
    await expect(finishSso({ code: 'c', state, cookieState: state }, fakeFetch)).rejects.toMatchObject({ code: 'token_refused' });
    await expect(finishSso({ error: 'access_denied', state, cookieState: state }, fakeFetch)).rejects.toMatchObject({ code: 'provider_refused' });
  });
});

describe('ID token check', () => {
  const base = () => ({ iss: ISS, aud: 'client-123', sub: 's', iat: now(), exp: now() + 60, nonce: 'n' });
  const expected = { issuers: [ISS], audience: 'client-123', nonce: 'n', jwksUri: `https://login.microsoftonline.com/${TENANT}/discovery/v2.0/keys` };

  it('accepts a good token and refuses one signed with another key or algorithm', async () => {
    await expect(verifyIdToken(sign(base()), expected, fakeFetch)).resolves.toMatchObject({ sub: 's' });
    await expect(verifyIdToken(sign(base(), { key: other.privateKey }), expected, fakeFetch)).rejects.toThrow(IdTokenError);
    await expect(verifyIdToken(sign(base(), { alg: 'none' }), expected, fakeFetch)).rejects.toThrow('unexpected algorithm');
    await expect(verifyIdToken(sign(base(), { kid: 'unknown' }), expected, fakeFetch)).rejects.toThrow('unknown signing key');
  });

  it('Google: counts only a verified email; Microsoft: keys on the object ID', () => {
    expect(verifiedEmail('GOOGLE', { ...base(), email: 'A@x.org', email_verified: false })).toBeNull();
    expect(verifiedEmail('GOOGLE', { ...base(), email: 'A@x.org', email_verified: true })).toBe('a@x.org');
    expect(subjectKey('MICROSOFT', { ...base(), oid: 'o' })).toBe(`${ISS}|oid:o`);
    expect(subjectKey('GOOGLE', { ...base(), iss: 'https://accounts.google.com' })).toBe('https://accounts.google.com|s');
  });
});

describe('settings', () => {
  const input = { provider: 'MICROSOFT' as const, tenantId: TENANT, clientId: 'client-123', clientSecret: 'new', emailDomain: 'Hospital.ac.ke', enabled: true };

  it('saves the settings, audits without the secret, and keeps the saved secret when left blank', async () => {
    prismaMock.clinicSso.findUnique.mockResolvedValue(null);
    await saveSsoSettings('clinic-a', 'admin-1', input);
    expect(prismaMock.clinicSso.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ emailDomain: 'hospital.ac.ke', ssoClientSecret: 'new' }) }));
    expect(JSON.stringify(recordAuditEvent.mock.calls)).not.toContain('new"');
    prismaMock.clinicSso.findUnique.mockResolvedValue(config);
    await saveSsoSettings('clinic-a', 'admin-1', { ...input, clientSecret: '' });
    expect(prismaMock.clinicSso.update.mock.calls[0][0].data).not.toHaveProperty('ssoClientSecret');
  });

  it('refuses a bad tenant ID, a public email domain, and a domain another clinic uses', async () => {
    await expect(saveSsoSettings('clinic-a', 'admin-1', { ...input, tenantId: 'contoso' })).rejects.toBeInstanceOf(SsoError);
    await expect(saveSsoSettings('clinic-a', 'admin-1', { ...input, emailDomain: 'gmail.com' })).rejects.toMatchObject({ code: 'domain' });
    prismaMock.clinicSso.findUnique.mockImplementation(async ({ where }: { where: { emailDomain?: string } }) => (where.emailDomain ? { ...config, clinicId: 'clinic-b' } : null));
    await expect(saveSsoSettings('clinic-a', 'admin-1', input)).rejects.toMatchObject({ status: 409 });
  });
});
