import crypto from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { Queue } from 'bullmq';
import { prisma } from '../../db/prisma';
import { env } from '../../config/env';
import { redisQueueConnection } from '../../config/redis';
import { recordAuditEvent } from '../../services/auditService';
import { logger } from '../../utils/logger';

/**
 * Signed webhooks: when a ticket changes (taken, called, sent on, done, no
 * show, cancelled), the hospital's system gets a POST with the ticket's
 * number, line and status, never a phone number. Signature:
 *   X-ACISI-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">
 * with the webhook's signing secret. Deliveries are queued (BullMQ), tried
 * up to 6 times over about 8 minutes, and go only to public https addresses
 * (an address that resolves to a private, local or link-local IP is refused
 * at every attempt, so the API can't be used to reach ACISI's own network).
 *
 * This module must not import ticketService (ticketService imports it).
 */

export const QMS_WEBHOOK_MAX = 3;
export const QMS_WEBHOOK_TIMEOUT_MS = 10_000;
/** A webhook failing this many deliveries in a row is switched off (the admin sees why). */
export const QMS_WEBHOOK_DISABLE_AFTER = 100;
const SECRET_PREFIX = 'whsec_';

export const QMS_WEBHOOK_EVENTS = ['ticket.created', 'ticket.called', 'ticket.waiting', 'ticket.moved', 'ticket.done', 'ticket.no_show', 'ticket.cancelled'] as const;
export type QmsWebhookEvent = (typeof QMS_WEBHOOK_EVENTS)[number] | 'ping';

/** The audit action each ticket change already records, and the event it sends. */
const ACTION_EVENTS: Record<string, QmsWebhookEvent> = {
  QMS_TICKET_CREATED: 'ticket.created',
  QMS_TICKET_CALLED: 'ticket.called',
  QMS_TICKET_RECALLED: 'ticket.called',
  QMS_TICKET_PUT_BACK: 'ticket.waiting',
  QMS_TICKET_BROUGHT_BACK: 'ticket.waiting',
  QMS_TICKET_SENT_ON: 'ticket.moved',
  QMS_TICKET_DONE: 'ticket.done',
  QMS_TICKET_NO_SHOW: 'ticket.no_show',
  QMS_TICKET_CANCELLED: 'ticket.cancelled',
};

export function eventForAction(action: string): QmsWebhookEvent | null {
  return ACTION_EVENTS[action] ?? null;
}

/* ------------------------------------------------------- address checks */

function ipv4Public(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

/** True for an address on the public internet; false for private, local, link-local, multicast and reserved ones. */
export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return ipv4Public(ip);
  if (!net.isIPv6(ip)) return false;
  const lower = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return ipv4Public(mapped[1]!);
  if (lower === '::' || lower === '::1') return false;
  if (/^f[cd]/.test(lower)) return false; // unique local fc00::/7
  if (/^fe[89ab]/.test(lower)) return false; // link-local fe80::/10
  if (/^ff/.test(lower)) return false; // multicast
  return true;
}

/** Why a webhook address can't be used, or null when it can (checked again at every delivery). */
export function webhookUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'That is not a web address.';
  }
  if (raw.length > 500) return 'That address is too long.';
  if (url.protocol !== 'https:') return 'The address must start with https://';
  if (url.username || url.password) return 'The address must not contain a user name or password.';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return 'The address must be on the public internet.';
  if (net.isIP(host) && !isPublicAddress(host)) return 'The address must be on the public internet.';
  if (host === 'acisi.co.ke' || host.endsWith('.acisi.co.ke')) return 'The address must be your own system, not ACISI.';
  return null;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

/** dns.lookup that refuses names resolving to a non-public address (checked on the address actually used). */
function publicOnlyLookup(hostname: string, options: dns.LookupOptions, callback: LookupCallback): void {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '');
    const list = addresses as dns.LookupAddress[];
    const bad = list.find((a) => !isPublicAddress(a.address));
    if (!list.length || bad) {
      const e = new Error('refused: private address') as NodeJS.ErrnoException;
      e.code = 'EPRIVATEADDRESS';
      return callback(e, '');
    }
    if (options.all) return callback(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
}

/* ------------------------------------------------------------- signing */

export function signPayload(secret: string, body: string, timestamp: number): string {
  const mac = crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

/** For the hospital's side (and tests): true when the signature matches and is under 5 minutes old. */
export function verifySignature(secret: string, body: string, header: string, nowSeconds: number = Math.floor(Date.now() / 1000)): boolean {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header);
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(nowSeconds - t) > 300) return false;
  const expected = Buffer.from(signPayload(secret, body, t).split('v1=')[1]!, 'hex');
  const given = Buffer.from(m[2]!, 'hex');
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/* ------------------------------------------------------------- delivery */

export interface DeliveryResult {
  ok: boolean;
  /** "200", "timeout", "refused: private address", "error"... safe to show and store. */
  result: string;
}

/** One POST. No redirects followed, no response body kept. */
export function postSigned(urlText: string, secret: string, event: QmsWebhookEvent, deliveryId: string, body: string): Promise<DeliveryResult> {
  const problem = webhookUrlProblem(urlText);
  if (problem) return Promise.resolve({ ok: false, result: 'refused: address not allowed' });
  const url = new URL(urlText);
  const timestamp = Math.floor(Date.now() / 1000);
  return new Promise((resolve) => {
    const req = https.request(
      {
        method: 'POST',
        hostname: url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        lookup: publicOnlyLookup as unknown as typeof dns.lookup,
        timeout: QMS_WEBHOOK_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'ACISI-QMS-Webhook/1',
          'X-ACISI-Event': event,
          'X-ACISI-Delivery': deliveryId,
          'X-ACISI-Signature': signPayload(secret, body, timestamp),
        },
      },
      (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        resolve({ ok: status >= 200 && status < 300, result: String(status) });
      },
    );
    req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
    req.on('error', (err: NodeJS.ErrnoException) => {
      const result = err.code === 'EPRIVATEADDRESS' ? 'refused: private address' : err.code === 'ETIMEDOUT' ? 'timeout' : err.code === 'ENOTFOUND' ? 'address not found' : 'could not connect';
      resolve({ ok: false, result });
    });
    req.end(body);
  });
}

/* ---------------------------------------------------------- the queue */

export interface QmsWebhookJobData {
  webhookId: string;
  event: QmsWebhookEvent;
  deliveryId: string;
  /** The JSON body, made when the change happened (ticket number, line, status: no phone). */
  body: string;
}

/** Jobs are deleted once delivered, and a day after a final failure: the body doesn't stay in Redis. */
export const QMS_WEBHOOK_QUEUE = 'qms-webhooks';
let queue: Queue<QmsWebhookJobData> | null = null;
/** Made on first use, so importing this module (ticketService does) never opens a Redis connection. */
function webhookQueue(): Queue<QmsWebhookJobData> {
  queue ??= new Queue<QmsWebhookJobData>(QMS_WEBHOOK_QUEUE, {
    connection: redisQueueConnection,
    defaultJobOptions: { removeOnComplete: true, removeOnFail: { age: 24 * 3600, count: 500 }, attempts: 6, backoff: { type: 'exponential', delay: 15_000 } },
  });
  return queue;
}

const activeCache = new Map<string, { at: number; ids: string[] }>();
const CACHE_MS = 30_000;

export function forgetWebhookCache(clinicId: string): void {
  activeCache.delete(clinicId);
}

async function activeWebhookIds(clinicId: string): Promise<string[]> {
  const hit = activeCache.get(clinicId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.ids;
  const rows = await prisma.qmsWebhook.findMany({ where: { clinicId, isActive: true }, select: { id: true } });
  const ids = rows.map((r) => r.id);
  activeCache.set(clinicId, { at: Date.now(), ids });
  return ids;
}

export function ticketNumberLabel(n: number): string {
  return String(n).padStart(3, '0');
}

/** The ticket as the hospital's system sees it. */
export async function ticketPayload(ticketId: string) {
  const t = await prisma.qmsTicket.findUnique({ where: { id: ticketId } });
  if (!t) return null;
  const point = await prisma.qmsServicePoint.findUnique({ where: { id: t.servicePointId }, select: { name: true } });
  return {
    id: t.id,
    number: ticketNumberLabel(t.number),
    day: t.day,
    status: t.status,
    servicePointId: t.servicePointId,
    servicePoint: point?.name ?? null,
    calledTo: t.status === 'CALLED' ? t.calledDeskLabel : null,
    priority: t.priority,
    source: t.source,
    externalRef: t.qmsExternalRef ?? null,
    joinedLineAt: t.joinedLineAt.toISOString(),
    calledAt: t.calledAt ? t.calledAt.toISOString() : null,
    closedAt: t.closedAt ? t.closedAt.toISOString() : null,
  };
}

/**
 * Called after a ticket change is recorded (ticketService's audit). Never
 * throws and never delays the change: it queues the deliveries in the
 * background. Does nothing while QMS_API_ENABLED is off or the clinic has
 * no active webhook.
 */
export function emitTicketEvent(action: string, ticketId: string, clinicId: string): void {
  const event = eventForAction(action);
  if (!event || !env.QMS_API_ENABLED) return;
  void (async () => {
    const ids = await activeWebhookIds(clinicId);
    if (!ids.length) return;
    const ticket = await ticketPayload(ticketId);
    if (!ticket) return;
    for (const webhookId of ids) {
      const deliveryId = crypto.randomUUID();
      const body = JSON.stringify({ id: deliveryId, event, createdAt: new Date().toISOString(), ticket });
      await webhookQueue().add('deliver', { webhookId, event, deliveryId, body });
    }
  })().catch((err) => logger.error({ err, action }, 'Could not queue a QMS webhook'));
}

/** The worker's job: one attempt; throws so BullMQ tries again later. */
export async function deliverQueued(data: QmsWebhookJobData, finalAttempt: boolean): Promise<void> {
  const hook = await prisma.qmsWebhook.findUnique({ where: { id: data.webhookId } });
  if (!hook || !hook.isActive || !env.QMS_API_ENABLED) return;
  const outcome = await postSigned(hook.url, hook.signingSecret, data.event, data.deliveryId, data.body);
  const failures = outcome.ok ? 0 : hook.failuresInRow + 1;
  const disable = !outcome.ok && failures >= QMS_WEBHOOK_DISABLE_AFTER;
  await prisma.qmsWebhook.update({ where: { id: hook.id }, data: { lastAttemptAt: new Date(), lastResult: outcome.result, failuresInRow: failures, ...(disable ? { isActive: false } : {}) } });
  if (disable) {
    forgetWebhookCache(hook.clinicId);
    await recordAuditEvent({ actorType: 'SYSTEM', clinicId: hook.clinicId, action: 'QMS_WEBHOOK_DISABLED', entityType: 'QmsWebhook', entityId: hook.id, metadata: { failuresInRow: failures, lastResult: outcome.result } });
    return;
  }
  if (!outcome.ok && !finalAttempt) throw new Error(`webhook delivery failed: ${outcome.result}`);
}

/* --------------------------------------------------- admin management */

export interface WebhookView {
  id: string;
  url: string;
  isActive: boolean;
  createdAt: Date;
  lastAttemptAt: Date | null;
  lastResult: string | null;
  failuresInRow: number;
}

const view = (h: WebhookView): WebhookView => ({ id: h.id, url: h.url, isActive: h.isActive, createdAt: h.createdAt, lastAttemptAt: h.lastAttemptAt, lastResult: h.lastResult, failuresInRow: h.failuresInRow });

export class WebhookError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = 'WebhookError';
  }
}

export async function listWebhooks(clinicId: string): Promise<WebhookView[]> {
  return (await prisma.qmsWebhook.findMany({ where: { clinicId }, orderBy: { createdAt: 'desc' } })).map(view);
}

/** Adds an address; the returned signing secret is shown once. */
export async function createWebhook(input: { clinicId: string; staffId: string; url: string }): Promise<WebhookView & { signingSecret: string }> {
  const problem = webhookUrlProblem(input.url);
  if (problem) throw new WebhookError(problem);
  if ((await prisma.qmsWebhook.count({ where: { clinicId: input.clinicId } })) >= QMS_WEBHOOK_MAX) throw new WebhookError(`At most ${QMS_WEBHOOK_MAX} addresses: remove one first.`);
  const signingSecret = `${SECRET_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
  const hook = await prisma.qmsWebhook.create({ data: { clinicId: input.clinicId, url: input.url, signingSecret, createdByStaffId: input.staffId } });
  forgetWebhookCache(input.clinicId);
  await recordAuditEvent({ actorType: 'STAFF', actorId: input.staffId, staffId: input.staffId, clinicId: input.clinicId, action: 'QMS_WEBHOOK_CREATED', entityType: 'QmsWebhook', entityId: hook.id, metadata: { host: new URL(input.url).hostname } });
  return { ...view(hook), signingSecret };
}

export async function deleteWebhook(input: { clinicId: string; staffId: string; webhookId: string }): Promise<void> {
  const hook = await prisma.qmsWebhook.findFirst({ where: { id: input.webhookId, clinicId: input.clinicId } });
  if (!hook) throw new WebhookError('Address not found.', 404);
  await prisma.qmsWebhook.delete({ where: { id: hook.id } });
  forgetWebhookCache(input.clinicId);
  await recordAuditEvent({ actorType: 'STAFF', actorId: input.staffId, staffId: input.staffId, clinicId: input.clinicId, action: 'QMS_WEBHOOK_DELETED', entityType: 'QmsWebhook', entityId: hook.id, metadata: { host: new URL(hook.url).hostname } });
}

/** Sends a "ping" now and switches the address back on when it answers. */
export async function testWebhook(input: { clinicId: string; webhookId: string }): Promise<DeliveryResult> {
  const hook = await prisma.qmsWebhook.findFirst({ where: { id: input.webhookId, clinicId: input.clinicId } });
  if (!hook) throw new WebhookError('Address not found.', 404);
  const deliveryId = crypto.randomUUID();
  const body = JSON.stringify({ id: deliveryId, event: 'ping', createdAt: new Date().toISOString() });
  const outcome = await postSigned(hook.url, hook.signingSecret, 'ping', deliveryId, body);
  await prisma.qmsWebhook.update({ where: { id: hook.id }, data: { lastAttemptAt: new Date(), lastResult: outcome.result, ...(outcome.ok ? { failuresInRow: 0, isActive: true } : {}) } });
  forgetWebhookCache(input.clinicId);
  return outcome;
}
