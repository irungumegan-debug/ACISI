import crypto from 'node:crypto';

/**
 * The small part of OpenID Connect ACISI needs for staff single sign-on
 * (authorization code flow with PKCE, a confidential client): provider
 * discovery, the provider's signing keys, and a strict check of the ID token.
 * Uses Node's own crypto; RS256 only (what Microsoft and Google sign with).
 */

export type SsoProvider = 'MICROSOFT' | 'GOOGLE';

export interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

const TIMEOUT_MS = 10_000;
const CACHE_MS = 60 * 60_000;

export function discoveryUrl(provider: SsoProvider, tenantId?: string | null): string {
  if (provider === 'GOOGLE') return 'https://accounts.google.com/.well-known/openid-configuration';
  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) throw new Error('A Microsoft tenant ID is a GUID');
  return `https://login.microsoftonline.com/${tenantId.toLowerCase()}/v2.0/.well-known/openid-configuration`;
}

/** The issuer an ID token must carry: exact, so another tenant's tokens are refused. */
export function expectedIssuers(provider: SsoProvider, tenantId?: string | null): string[] {
  if (provider === 'GOOGLE') return ['https://accounts.google.com', 'accounts.google.com'];
  return [`https://login.microsoftonline.com/${String(tenantId).toLowerCase()}/v2.0`];
}

const ALLOWED_ENDPOINT_HOSTS = new Set(['login.microsoftonline.com', 'accounts.google.com', 'oauth2.googleapis.com', 'www.googleapis.com']);

function checkEndpoint(u: string): string {
  const url = new URL(u);
  if (url.protocol !== 'https:' || !ALLOWED_ENDPOINT_HOSTS.has(url.hostname)) throw new Error(`Unexpected OpenID endpoint host: ${url.hostname}`);
  return u;
}

type Fetch = typeof fetch;
const cache = new Map<string, { at: number; value: unknown }>();

export function clearOidcCache(): void {
  cache.clear();
}

async function getJson<T>(url: string, fetchFn: Fetch, fresh = false): Promise<T> {
  const hit = cache.get(url);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value as T;
  const res = await fetchFn(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`OpenID request failed: HTTP ${res.status}`);
  const value = (await res.json()) as T;
  cache.set(url, { at: Date.now(), value });
  return value;
}

export async function discover(provider: SsoProvider, tenantId: string | null | undefined, fetchFn: Fetch = fetch): Promise<Discovery> {
  const d = await getJson<Discovery>(discoveryUrl(provider, tenantId), fetchFn);
  checkEndpoint(d.authorization_endpoint);
  checkEndpoint(d.token_endpoint);
  checkEndpoint(d.jwks_uri);
  return d;
}

/* ------------------------------------------------------------------ PKCE */

export function base64url(buf: Buffer): string {
  return buf.toString('base64url');
}

export function newPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(crypto.randomBytes(32));
  return { verifier, challenge: base64url(crypto.createHash('sha256').update(verifier).digest()) };
}

/* ------------------------------------------------------------- ID token */

export interface IdTokenClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  preferred_username?: string;
  name?: string;
  /** Microsoft: tenant. */
  tid?: string;
  /** Microsoft: the account's object ID (stable). */
  oid?: string;
  /** Google Workspace: the account's domain. */
  hd?: string;
}

export class IdTokenError extends Error {
  constructor(readonly reason: string) {
    super(`ID token refused: ${reason}`);
    this.name = 'IdTokenError';
  }
}

interface Jwk {
  kid?: string;
  kty: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
}

function decodePart<T>(part: string): T {
  try {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as T;
  } catch {
    throw new IdTokenError('not a token');
  }
}

/**
 * Checks signature (RS256 with the provider's published key), issuer,
 * audience, expiry (2 minutes' clock allowance), issue time and nonce.
 */
export async function verifyIdToken(
  token: string,
  expected: { issuers: string[]; audience: string; nonce: string; jwksUri: string; now?: number },
  fetchFn: Fetch = fetch,
): Promise<IdTokenClaims> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new IdTokenError('not a token');
  const header = decodePart<{ alg?: string; kid?: string; typ?: string }>(parts[0]!);
  if (header.alg !== 'RS256') throw new IdTokenError('unexpected algorithm');
  const claims = decodePart<IdTokenClaims>(parts[1]!);

  const findKey = async (fresh: boolean) => (await getJson<{ keys: Jwk[] }>(expected.jwksUri, fetchFn, fresh)).keys.find((k) => k.kty === 'RSA' && (!header.kid || k.kid === header.kid));
  // Providers rotate keys: an unknown key ID means fetching the key list again, once.
  const jwk = (await findKey(false)) ?? (await findKey(true));
  if (!jwk) throw new IdTokenError('unknown signing key');
  const key = crypto.createPublicKey({ key: { kty: 'RSA', n: jwk.n!, e: jwk.e! }, format: 'jwk' });
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, 'base64url'));
  if (!ok) throw new IdTokenError('bad signature');

  const now = Math.floor((expected.now ?? Date.now()) / 1000);
  if (!expected.issuers.includes(claims.iss)) throw new IdTokenError('wrong issuer');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(expected.audience)) throw new IdTokenError('wrong audience');
  if (typeof claims.exp !== 'number' || claims.exp + 120 < now) throw new IdTokenError('expired');
  if (typeof claims.iat !== 'number' || claims.iat - 120 > now) throw new IdTokenError('issued in the future');
  if (!claims.nonce || claims.nonce !== expected.nonce) throw new IdTokenError('wrong nonce');
  if (!claims.sub) throw new IdTokenError('no subject');
  return claims;
}

/** The work email the provider vouches for, lower-case, or null. */
export function verifiedEmail(provider: SsoProvider, claims: IdTokenClaims): string | null {
  if (provider === 'GOOGLE') {
    return claims.email && claims.email_verified === true ? claims.email.toLowerCase() : null;
  }
  // Microsoft work accounts: the tenant's own sign-in name (the issuer check already pins the tenant).
  const name = claims.email ?? claims.preferred_username;
  return name && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(name) ? name.toLowerCase() : null;
}

/** The account's unchanging ID: Microsoft's object ID, else the subject. */
export function subjectKey(provider: SsoProvider, claims: IdTokenClaims): string {
  return provider === 'MICROSOFT' && claims.oid ? `${claims.iss}|oid:${claims.oid}` : `${claims.iss}|${claims.sub}`;
}
