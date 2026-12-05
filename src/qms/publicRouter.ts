import { Request, Response, Router } from 'express';
import { z } from 'zod';
import { redis } from '../config/redis';
import { QMS_JOIN_LIMIT, QMS_JOIN_WINDOW_SECONDS } from './constants';
import { clinicForJoinCode, publicTicketView, submitFeedback } from './publicService';
import { createTicket, QmsError } from './ticketService';

/**
 * Public ACISI QMS API (no login): /api/qms. The patient's live ticket page
 * and feedback form (by the random code in their link), and taking a ticket
 * from the clinic's QR poster. Rate-limited per address.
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
