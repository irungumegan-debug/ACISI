import express, { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma';
import { kenyaToday } from '../../utils/kenyaTime';
import { QMS_LINK_HOST } from '../constants';
import { closeCancelled, createTicket, estimateWaitMinutes, isOnTheWay, peopleAhead, QmsError } from '../ticketService';
import { ApiCaller, authenticateApiKey, underRateLimit } from './apiKeys';
import { ticketNumberLabel, ticketPayload } from './webhooks';

/**
 * ACISI QMS API for a hospital's own system (docs/QMS-API.md). Mounted at
 * /api/qms/v1 only when QMS_API_ENABLED=true. Every call needs
 * "Authorization: Bearer acisi_qms_..." (a key the clinic admin makes in
 * Queue setup); the key decides the clinic, so one hospital never sees
 * another's queue. Ticket numbers, lines and status only: the API never
 * returns a phone number.
 */
export const qmsApiRouter = express.Router();

type ApiRequest = Request & { qmsApi?: ApiCaller };
const caller = (req: Request) => (req as ApiRequest).qmsApi!;

qmsApiRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

qmsApiRouter.use(async (req: Request, res: Response, next: NextFunction) => {
  const who = await authenticateApiKey(req.headers.authorization);
  if (!who) return void res.status(401).json({ error: 'unauthorized', message: 'Send a valid ACISI QMS key: Authorization: Bearer acisi_qms_...' });
  if (!(await underRateLimit(who.keyId))) return void res.status(429).json({ error: 'rate_limited', message: 'Too many requests for this key: wait a minute.' });
  (req as ApiRequest).qmsApi = who;
  next();
});

function apiFail(res: Response, err: unknown): void {
  if (err instanceof QmsError) {
    res.status(err.status).json({ error: err.status === 404 ? 'not_found' : 'invalid', message: err.message });
    return;
  }
  throw err;
}

/** The hospital's lines (service points), in visit order. */
qmsApiRouter.get('/service-points', async (req, res) => {
  const points = await prisma.qmsServicePoint.findMany({ where: { clinicId: caller(req).clinicId }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
  res.json({ servicePoints: points.map((p) => ({ id: p.id, name: p.name, kind: p.kind, isActive: p.isActive, nextServicePointId: p.nextServicePointId })) });
});

const createSchema = z.object({
  servicePointId: z.string().max(40).optional(),
  priority: z.boolean().optional(),
  /** Optional, for the ticket SMS; never returned by the API. */
  phone: z.string().trim().max(20).optional().nullable(),
  /**
   * The hospital's own reference (for example its visit number). Letters,
   * digits and . _ : - only, so it can't hold a name; kept encrypted and
   * deleted at the end of the day.
   */
  externalRef: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._:-]{1,64}$/, 'externalRef: 1-64 letters, digits or . _ : -')
    .optional()
    .nullable(),
});

async function ticketResponse(ticketId: string) {
  const t = await ticketPayload(ticketId);
  if (!t) return null;
  const row = await prisma.qmsTicket.findUnique({ where: { id: ticketId } });
  const waiting = row && row.status === 'WAITING';
  return {
    ...t,
    link: row ? `${QMS_LINK_HOST}/q/${row.publicCode}` : null,
    onTheWay: row ? isOnTheWay(row) : false,
    peopleAhead: waiting ? await peopleAhead(row) : 0,
    estimatedWaitMinutes: waiting ? await estimateWaitMinutes(row) : 0,
  };
}

/** Takes a ticket, as the front desk would. Starts at the first line unless servicePointId says otherwise. */
qmsApiRouter.post('/tickets', async (req, res) => {
  const parsed = createSchema.safeParse(req.body ?? {});
  if (!parsed.success) return void res.status(400).json({ error: 'invalid', message: parsed.error.issues[0]?.message ?? 'Check the request body' });
  const { clinicId, keyId } = caller(req);
  try {
    const created = await createTicket({ clinicId, source: 'API', apiKeyId: keyId, servicePointId: parsed.data.servicePointId, priority: parsed.data.priority, phone: parsed.data.phone, externalRef: parsed.data.externalRef ?? null });
    res.status(201).json({ ticket: await ticketResponse(created.id), smsSent: created.smsSent });
  } catch (err) {
    apiFail(res, err);
  }
});

qmsApiRouter.get('/tickets/:id', async (req, res) => {
  const ticket = await prisma.qmsTicket.findFirst({ where: { id: req.params.id, clinicId: caller(req).clinicId }, select: { id: true } });
  if (!ticket) return void res.status(404).json({ error: 'not_found', message: 'Ticket not found.' });
  res.json({ ticket: await ticketResponse(ticket.id) });
});

/** Cancels a waiting or called ticket (for example the patient left). */
qmsApiRouter.post('/tickets/:id/cancel', async (req, res) => {
  const ticket = await prisma.qmsTicket.findFirst({ where: { id: req.params.id, clinicId: caller(req).clinicId } });
  if (!ticket) return void res.status(404).json({ error: 'not_found', message: 'Ticket not found.' });
  if (ticket.status !== 'WAITING' && ticket.status !== 'CALLED') return void res.status(409).json({ error: 'closed', message: 'This ticket is already closed.' });
  await closeCancelled(ticket);
  res.json({ ticket: await ticketResponse(ticket.id) });
});

/** Today's queue: per line, how many wait and which numbers are called where. */
qmsApiRouter.get('/queue', async (req, res) => {
  const { clinicId } = caller(req);
  const [points, open] = await Promise.all([
    prisma.qmsServicePoint.findMany({ where: { clinicId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
    prisma.qmsTicket.findMany({ where: { clinicId, day: kenyaToday(), status: { in: ['WAITING', 'CALLED'] } }, orderBy: [{ priority: 'desc' }, { joinedLineAt: 'asc' }] }),
  ]);
  res.json({
    day: kenyaToday(),
    lines: points.map((p) => {
      const here = open.filter((t) => t.servicePointId === p.id);
      return {
        servicePointId: p.id,
        name: p.name,
        waiting: here.filter((t) => t.status === 'WAITING' && !isOnTheWay(t)).length,
        onTheWay: here.filter((t) => t.status === 'WAITING' && isOnTheWay(t)).length,
        called: here.filter((t) => t.status === 'CALLED').map((t) => ({ id: t.id, number: ticketNumberLabel(t.number), calledTo: t.calledDeskLabel, calledAt: t.calledAt?.toISOString() ?? null })),
      };
    }),
  });
});

qmsApiRouter.use((_req, res) => {
  res.status(404).json({ error: 'not_found', message: 'No such ACISI QMS API endpoint (see docs/QMS-API.md).' });
});
