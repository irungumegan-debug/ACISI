import crypto from 'node:crypto';
import { Request, Response } from 'express';
import { redis } from '../config/redis';
import { QMS_JOIN_WINDOW_SECONDS, QMS_NETWORK_LIMIT } from './constants';

/**
 * Limits for the public queue pages (QR poster, check-in from home, arrival,
 * feedback). Counted per PHONE, not per internet address: phones on one
 * Wi-Fi network (a campus, a hospital) usually share one address, so a limit
 * per address refused most of a rush of students (bug B7, load test 1 Jan
 * 2027). Each phone gets a random device cookie; the limit is counted on it.
 * A much higher limit per address stays as a backstop for someone who clears
 * cookies to take many tickets.
 *
 * The cookie holds only a random value (no name, number or visit), lasts one
 * day, and is sent only to /api/qms. Redis keeps a hash of it for the window.
 */
export const QMS_DEVICE_COOKIE = 'acisi_qd';
const DEVICE_COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

interface Counter {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/** The phone's device id: the existing cookie, or a new random one set on the response. */
export function deviceId(req: Request, res: Response): string {
  const existing = (req.cookies as Record<string, string> | undefined)?.[QMS_DEVICE_COOKIE];
  if (existing && /^[a-f0-9]{32}$/.test(existing)) return existing;
  const id = crypto.randomBytes(16).toString('hex');
  res.cookie(QMS_DEVICE_COOKIE, id, { httpOnly: true, secure: req.secure, sameSite: 'lax', path: '/api/qms', maxAge: DEVICE_COOKIE_MAX_AGE_MS });
  return id;
}

async function count(counter: Counter, key: string): Promise<number> {
  const n = await counter.incr(key);
  if (n === 1) await counter.expire(key, QMS_JOIN_WINDOW_SECONDS);
  return n;
}

/**
 * True when this phone has used up `perPhone` tries of `kind` in the window,
 * or its internet address has used up `perNetwork` (the backstop).
 */
export async function overQmsLimit(
  kind: string,
  req: Request,
  res: Response,
  perPhone: number,
  perNetwork: number = QMS_NETWORK_LIMIT,
  counter: Counter = redis,
): Promise<boolean> {
  const device = crypto.createHash('sha256').update(deviceId(req, res)).digest('hex').slice(0, 32);
  const phoneCount = await count(counter, `qms:${kind}:d:${device}`);
  const networkCount = await count(counter, `qms:${kind}:ip:${req.ip ?? 'unknown'}`);
  return phoneCount > perPhone || networkCount > perNetwork;
}
