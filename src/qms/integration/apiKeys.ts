import crypto from 'node:crypto';
import { prisma } from '../../db/prisma';
import { redis } from '../../config/redis';
import { recordAuditEvent } from '../../services/auditService';
import { QmsError } from '../ticketService';

/**
 * Keys for a hospital's own system to call the ACISI QMS API. A key is
 * "acisi_qms_" + 40 random characters (about 238 bits), shown once; only its
 * SHA-256 hash is stored, so a copy of the database can't be used to call
 * the API. Each clinic has at most QMS_API_MAX_KEYS keys in use.
 */
export const QMS_API_KEY_PREFIX = 'acisi_qms_';
export const QMS_API_MAX_KEYS = 5;
/** Requests one key may make per minute (all endpoints together). */
export const QMS_API_RATE_PER_MINUTE = 600;
const ALPHABET = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function hashKey(key: string): string {
  return crypto.createHash('sha256').update(key, 'utf8').digest('hex');
}

function newSecret(): string {
  let out = '';
  // Rejection sampling: every character equally likely.
  while (out.length < 40) {
    for (const b of crypto.randomBytes(64)) {
      if (b < 256 - (256 % ALPHABET.length) && out.length < 40) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return `${QMS_API_KEY_PREFIX}${out}`;
}

export interface ApiKeyView {
  id: string;
  name: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

const view = (k: ApiKeyView): ApiKeyView => ({ id: k.id, name: k.name, prefix: k.prefix, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, revokedAt: k.revokedAt });

export async function listApiKeys(clinicId: string): Promise<ApiKeyView[]> {
  const keys = await prisma.qmsApiKey.findMany({ where: { clinicId }, orderBy: { createdAt: 'desc' } });
  return keys.map(view);
}

/** Makes a key; the returned `key` is the only time the full secret exists outside the caller. */
export async function createApiKey(input: { clinicId: string; staffId: string; name: string }): Promise<ApiKeyView & { key: string }> {
  const inUse = await prisma.qmsApiKey.count({ where: { clinicId: input.clinicId, revokedAt: null } });
  if (inUse >= QMS_API_MAX_KEYS) throw new QmsError(`At most ${QMS_API_MAX_KEYS} keys at a time: remove one you no longer use first.`);
  const key = newSecret();
  const created = await prisma.qmsApiKey.create({
    data: { clinicId: input.clinicId, name: input.name, prefix: key.slice(0, QMS_API_KEY_PREFIX.length + 6), keyHash: hashKey(key), createdByStaffId: input.staffId },
  });
  await recordAuditEvent({ actorType: 'STAFF', actorId: input.staffId, staffId: input.staffId, clinicId: input.clinicId, action: 'QMS_API_KEY_CREATED', entityType: 'QmsApiKey', entityId: created.id, metadata: { name: input.name, prefix: created.prefix } });
  return { ...view(created), key };
}

export async function revokeApiKey(input: { clinicId: string; staffId: string; keyId: string }): Promise<void> {
  const key = await prisma.qmsApiKey.findFirst({ where: { id: input.keyId, clinicId: input.clinicId } });
  if (!key) throw new QmsError('Key not found.', 404);
  if (key.revokedAt) return;
  await prisma.qmsApiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
  await recordAuditEvent({ actorType: 'STAFF', actorId: input.staffId, staffId: input.staffId, clinicId: input.clinicId, action: 'QMS_API_KEY_REVOKED', entityType: 'QmsApiKey', entityId: key.id, metadata: { prefix: key.prefix } });
}

export interface ApiCaller {
  keyId: string;
  clinicId: string;
}

/** The clinic a key belongs to, or null: unknown, removed, or its clinic's queue is switched off. */
export async function authenticateApiKey(header: string | undefined): Promise<ApiCaller | null> {
  const m = /^Bearer\s+(acisi_qms_[A-Za-z0-9]{40})\s*$/.exec(header ?? '');
  if (!m) return null;
  const key = await prisma.qmsApiKey.findUnique({ where: { keyHash: hashKey(m[1]!) } });
  if (!key || key.revokedAt) return null;
  const clinic = await prisma.clinic.findUnique({ where: { id: key.clinicId }, select: { isActive: true, qmsEnabled: true } });
  if (!clinic?.isActive || !clinic.qmsEnabled) return null;
  // At most one write a minute for "last used".
  if (!key.lastUsedAt || Date.now() - key.lastUsedAt.getTime() > 60_000) {
    await prisma.qmsApiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
  }
  return { keyId: key.id, clinicId: key.clinicId };
}

/** True while the key is under QMS_API_RATE_PER_MINUTE requests this minute. */
export async function underRateLimit(keyId: string, now: number = Date.now()): Promise<boolean> {
  const bucket = `qms-api:rate:${keyId}:${Math.floor(now / 60_000)}`;
  const count = await redis.incr(bucket);
  if (count === 1) await redis.expire(bucket, 120);
  return count <= QMS_API_RATE_PER_MINUTE;
}
