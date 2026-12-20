import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { redis } from '../config/redis';
import { QMS_JOIN_LIMIT, QMS_JOIN_WINDOW_SECONDS, QMS_MORE_FEEDBACK_MAX, QMS_REMOTE_JOIN_LIMIT } from './constants';
import { arriveAtClinic, clinicForRemoteCode, remoteJoin, remoteStatus } from './remoteService';
import { addMoreFeedback, clinicForJoinCode, publicTicketView, submitFeedback } from './publicService';
import { createTicket, QmsError } from './ticketService';
import { screenView } from './screenService';

/**
 * Public ACISI QMS API (no login): /api/qms. The patient's live ticket page
 * and feedback form (by the random code in their link), and taking a ticket
 * from the clinic's QR poster, checking in from home (/remote/<code>) and
 * arriving with a ticket from home (poster scan). Rate-limited per address.
 */
export const qmsPublicRouter = Router();

function fail(res: Response, err: unknown): void {
  if (err instanceof QmsError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  throw err;
}

async function overLimit(kind: string, req: Request, max: number): Promise<boolean> {
  const key = `qms:${kind}:${req.ip ?? 'unknown'}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, QMS_JOIN_WINDOW_SECONDS);
  return count > max;
}

qmsPublicRouter.get('/t/:code', async (req, res) => {
  const view = await publicTicketView(req.params.code!);
  if (!view) return void res.status(404).json({ error: 'This ticket link is not valid.' });
  res.set('Cache-Control', 'no-store');
  res.json(view);
});

const aspectList = z.array(z.string().max(40)).max(10).default([]);
const feedbackSchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(1000).optional().nullable(),
  gotHelp: z.string().max(10).optional().nullable(),
  recommend: z.number().int().min(0).max(10).optional().nullable(),
  rooms: z
    .array(z.object({ servicePointId: z.string().max(40), rating: z.number().int().min(1).max(5), praise: aspectList, issues: aspectList }))
    .max(10)
    .default([]),
});

qmsPublicRouter.post('/t/:code/feedback', async (req, res) => {
  if (await overLimit('feedback', req, 20)) return void res.status(429).json({ error: 'Too many tries, please wait a few minutes.' });
  const parsed = feedbackSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Choose a rating from 1 to 5.' });
  try {
    await submitFeedback(req.params.code!, parsed.data);
    res.status(201).json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

qmsPublicRouter.get('/join/:joinCode', async (req, res) => {
  const clinic = await clinicForJoinCode(req.params.joinCode!);
  if (!clinic) return void res.status(404).json({ error: 'This queue link is not valid or the queue is closed.' });
  res.json({ clinicName: clinic.name });
});

const joinSchema = z.object({ phone: z.string().trim().max(20).optional().nullable() });

qmsPublicRouter.post('/join/:joinCode', async (req, res) => {
  const clinic = await clinicForJoinCode(req.params.joinCode!);
  if (!clinic) return void res.status(404).json({ error: 'This queue link is not valid or the queue is closed.' });
  if (await overLimit('join', req, QMS_JOIN_LIMIT)) return void res.status(429).json({ error: 'Too many tickets from this phone. Please ask at the front desk.' });
  const parsed = joinSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Check the phone number' });
  try {
    const ticket = await createTicket({ clinicId: clinic.id, source: 'QR', phone: parsed.data.phone });
    res.status(201).json({ code: ticket.publicCode, ticket: ticket.label, servicePoint: ticket.servicePointName, peopleAhead: ticket.peopleAhead, smsSent: ticket.smsSent });
  } catch (err) {
    fail(res, err);
  }
});

/* A patient with a ticket from home scanned the poster: they are at the clinic. */
const arriveSchema = z.object({ code: z.string().max(20).optional().nullable(), phone: z.string().trim().max(20).optional().nullable() });

qmsPublicRouter.post('/join/:joinCode/arrive', async (req, res) => {
  const clinic = await clinicForJoinCode(req.params.joinCode!);
  if (!clinic) return void res.status(404).json({ error: 'This queue link is not valid or the queue is closed.' });
  if (await overLimit('arrive', req, 10)) return void res.status(429).json({ error: 'Too many tries. Please ask at the front desk.' });
  const parsed = arriveSchema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.code && !parsed.data.phone)) return void res.status(400).json({ error: 'Enter the phone number you checked in with.' });
  try {
    res.json(await arriveAtClinic(clinic.id, parsed.data));
  } catch (err) {
    fail(res, err);
  }
});

/* Check in from home. */
qmsPublicRouter.get('/remote/:code', async (req, res) => {
  const clinic = await clinicForRemoteCode(req.params.code!);
  if (!clinic) return void res.status(404).json({ error: 'Checking in from home is not open for this clinic.' });
  res.set('Cache-Control', 'no-store');
  res.json(await remoteStatus(clinic));
});

const remoteSchema = z.object({ phone: z.string().trim().min(1).max(20), travelMinutes: z.number().int().min(1).max(240) });

qmsPublicRouter.post('/remote/:code', async (req, res) => {
  const clinic = await clinicForRemoteCode(req.params.code!);
  if (!clinic) return void res.status(404).json({ error: 'Checking in from home is not open for this clinic.' });
  if (await overLimit('remote', req, QMS_REMOTE_JOIN_LIMIT)) return void res.status(429).json({ error: 'Too many check-ins from this phone. Please try again later.' });
  const parsed = remoteSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Enter your phone number and how long it takes you to get here.' });
  try {
    res.status(201).json(await remoteJoin(clinic, parsed.data));
  } catch (err) {
    fail(res, err);
  }
});

const moreSchema = z.object({ text: z.string().max(QMS_MORE_FEEDBACK_MAX) });

/* "Add more" after sending feedback (once). */
qmsPublicRouter.post('/t/:code/feedback/more', async (req, res) => {
  if (await overLimit('feedback', req, 20)) return void res.status(429).json({ error: 'Too many tries, please wait a few minutes.' });
  const parsed = moreSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: `Write up to ${QMS_MORE_FEEDBACK_MAX} characters.` });
  try {
    await addMoreFeedback(req.params.code!, parsed.data.text);
    res.status(201).json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

/* The waiting-room screen (a TV at the clinic polls this every few seconds). */
qmsPublicRouter.get('/screen/:code', async (req, res) => {
  const view = await screenView(req.params.code!);
  if (!view) {
    // Only wrong links count (a working TV asks every few seconds), so guessing codes is slow.
    if (await overLimit('screen-miss', req, 30)) return void res.status(429).json({ error: 'Too many tries, please wait a while.' });
    return void res.status(404).json({ error: 'This screen link is not valid or the queue is off.' });
  }
  res.set('Cache-Control', 'no-store');
  res.json(view);
});
