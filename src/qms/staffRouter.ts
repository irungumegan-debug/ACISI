import { NextFunction, Request, Response, Router } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { AuthenticatedRequest, requireAdmin, requireStaffSession } from '../dashboard/auth';
import { recordAuditEvent } from '../services/auditService';
import { isIsoDate, kenyaToday } from '../utils/kenyaTime';
import { guessRoomType, QMS_ASPECTS, QMS_FEEDBACK_TAGS, QMS_LINK_HOST, QMS_ROOM_TYPE_KEYS, QMS_ROOM_TYPES, QmsAspect, QmsFeedbackTag, QmsRoomType, roomType } from './constants';
import { ticketLabel } from './smsText';
import {
  bringBack,
  callNext,
  cancelTicket,
  createTicket,
  currentTicketFor,
  DESK_STATUSES,
  finishTicket,
  getDesk,
  isOnTheWay,
  markArrived,
  moveLine,
  noShow,
  peopleAhead,
  putBack,
  QmsError,
  recall,
  setDesk,
} from './ticketService';
import { addDays, buildReport, mondayOf, weeklySummary } from './reportService';
import { analysisEmailAvailable, QMS_ANALYSIS_REQUESTS_PER_DAY, QMS_SUMMARY_EVERY, QMS_SUMMARY_EVERY_LABEL, sendAnalysisTo, summaryEvery } from './analysisService';
import { redis } from '../config/redis';
import { newJoinCode } from './joinCode';
import { newScreenCode, QMS_SCREEN_VOICE, QMS_SCREEN_VOICE_LABEL, screenVoice } from './screenService';
import { HHMM, kenyaClock, newRemoteCode } from './remoteService';
import { QMS_REMOTE_GRACE_MINUTES } from './constants';
import { env } from '../config/env';
import { createApiKey, listApiKeys, QMS_API_MAX_KEYS, revokeApiKey } from './integration/apiKeys';
import { createWebhook, deleteWebhook, listWebhooks, QMS_WEBHOOK_EVENTS, QMS_WEBHOOK_MAX, testWebhook, WebhookError } from './integration/webhooks';

/**
 * Console API for ACISI QMS: /api/staff/qms. Only for clinics whose queue
 * the ACISI owner switched on (Clinic.qmsEnabled). Any active staff member
 * can take tickets and work a desk; service points, reports, feedback and
 * alerts are for the clinic admin (alerts also for front desk).
 */
export const qmsStaffRouter = Router();
qmsStaffRouter.use(requireStaffSession);

const session = (req: Request) => (req as AuthenticatedRequest).dashboardSession;

async function requireQms(req: Request, res: Response, next: NextFunction): Promise<void> {
  const clinic = await prisma.clinic.findUnique({ where: { id: session(req).clinicId }, select: { qmsEnabled: true, isActive: true } });
  if (!clinic?.qmsEnabled || !clinic.isActive) {
    res.status(404).json({ error: 'Queue management is not switched on for this clinic.' });
    return;
  }
  next();
}
qmsStaffRouter.use(requireQms);

function fail(res: Response, err: unknown): void {
  if (err instanceof QmsError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  throw err;
}

const minutesAgo = (d: Date) => Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
/** Waiting in the clinic since: joining the line, or arriving for a patient from home. */
const waitStart = (t: { joinedLineAt: Date; arrivedAt: Date | null }) => (t.arrivedAt && t.arrivedAt > t.joinedLineAt ? t.arrivedAt : t.joinedLineAt);

/* --------------------------------------------------------- service points */

qmsStaffRouter.get('/service-points', async (req, res) => {
  const points = await prisma.qmsServicePoint.findMany({ where: { clinicId: session(req).clinicId }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] });
  res.json({
    servicePoints: points.map((p) => ({ id: p.id, name: p.name, kind: roomType(p.kind), sortOrder: p.sortOrder, nextServicePointId: p.nextServicePointId, isActive: p.isActive })),
    roomTypes: QMS_ROOM_TYPE_KEYS.map((key) => ({ key, label: QMS_ROOM_TYPES[key].label, asks: QMS_ROOM_TYPES[key].aspects.map((a) => QMS_ASPECTS[a].label) })),
  });
});

const pointSchema = z.object({
  name: z.string().trim().min(1, 'Give the service point a name').max(40),
  sortOrder: z.number().int().min(0).max(999).optional(),
  nextServicePointId: z.string().max(40).nullable().optional(),
  kind: z.enum(QMS_ROOM_TYPE_KEYS as [QmsRoomType, ...QmsRoomType[]]).optional(),
  isActive: z.boolean().optional(),
});

async function checkNext(clinicId: string, nextId: string | null | undefined, selfId?: string): Promise<string | null> {
  if (!nextId) return null;
  if (nextId === selfId) throw new QmsError('A service point cannot send patients to itself.');
  const next = await prisma.qmsServicePoint.findFirst({ where: { id: nextId, clinicId } });
  if (!next) throw new QmsError('The "next" service point was not found.');
  return next.id;
}

qmsStaffRouter.post('/service-points', requireAdmin, async (req, res) => {
  const parsed = pointSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the service point' });
  const { clinicId, staffId } = session(req);
  try {
    const count = await prisma.qmsServicePoint.count({ where: { clinicId } });
    const point = await prisma.qmsServicePoint.create({
      data: {
        clinicId,
        name: parsed.data.name,
        kind: parsed.data.kind ?? guessRoomType(parsed.data.name),
        sortOrder: parsed.data.sortOrder ?? count * 10,
        nextServicePointId: await checkNext(clinicId, parsed.data.nextServicePointId),
      },
    });
    await recordAuditEvent({ actorType: 'STAFF', actorId: staffId, staffId, clinicId, action: 'QMS_SERVICE_POINT_CREATED', entityType: 'QmsServicePoint', entityId: point.id });
    res.status(201).json({ id: point.id });
  } catch (err) {
    fail(res, err);
  }
});

qmsStaffRouter.patch('/service-points/:id', requireAdmin, async (req, res) => {
  const parsed = pointSchema.partial().safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the service point' });
  const { clinicId, staffId } = session(req);
  try {
    const point = await prisma.qmsServicePoint.findFirst({ where: { id: req.params.id, clinicId } });
    if (!point) throw new QmsError('Service point not found.', 404);
    if (parsed.data.isActive === false) {
      const open = await prisma.qmsTicket.count({ where: { clinicId, servicePointId: point.id, status: { in: ['WAITING', 'CALLED'] } } });
      if (open) throw new QmsError(`${open} patient(s) are still in this line. Move them first (Move line), then switch it off.`, 409);
    }
    await prisma.qmsServicePoint.update({
      where: { id: point.id },
      data: {
        name: parsed.data.name,
        kind: parsed.data.kind,
        sortOrder: parsed.data.sortOrder,
        isActive: parsed.data.isActive,
        ...(parsed.data.nextServicePointId !== undefined ? { nextServicePointId: await checkNext(clinicId, parsed.data.nextServicePointId, point.id) } : {}),
      },
    });
    await recordAuditEvent({ actorType: 'STAFF', actorId: staffId, staffId, clinicId, action: 'QMS_SERVICE_POINT_UPDATED', entityType: 'QmsServicePoint', entityId: point.id, metadata: { fields: Object.keys(parsed.data) } });
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

/* ------------------------------------------------------------- QR poster */

qmsStaffRouter.get('/join-poster', requireAdmin, async (req, res) => {
  const clinic = await prisma.clinic.findUnique({ where: { id: session(req).clinicId }, select: { name: true, qmsJoinCode: true } });
  let code = clinic?.qmsJoinCode;
  if (!code) {
    code = await newJoinCode();
    await prisma.clinic.update({ where: { id: session(req).clinicId }, data: { qmsJoinCode: code } });
  }
  const url = `https://${QMS_LINK_HOST}/join/${code}`;
  res.json({ clinicName: clinic?.name, url, qrDataUrl: await QRCode.toDataURL(url, { margin: 1, width: 480 }) });
});

qmsStaffRouter.post('/join-poster/regenerate', requireAdmin, async (req, res) => {
  const { clinicId, staffId } = session(req);
  await prisma.clinic.update({ where: { id: clinicId }, data: { qmsJoinCode: await newJoinCode() } });
  await recordAuditEvent({ actorType: 'STAFF', actorId: staffId, staffId, clinicId, action: 'QMS_JOIN_CODE_REGENERATED', entityType: 'Clinic', entityId: clinicId });
  res.json({ ok: true });
});

/* ------------------------------------------------ waiting-room screen */

async function screenLink(clinicId: string) {
  const clinic = await prisma.clinic.findUnique({ where: { id: clinicId }, select: { qmsScreenCode: true, qmsScreenVoice: true } });
  let code = clinic?.qmsScreenCode;
  if (!code) {
    code = await newScreenCode();
    await prisma.clinic.update({ where: { id: clinicId }, data: { qmsScreenCode: code } });
  }
  return {
    url: `https://${QMS_LINK_HOST}/tv/${code}`,
    voice: screenVoice(clinic?.qmsScreenVoice),
    voiceOptions: QMS_SCREEN_VOICE.map((key) => ({ key, label: QMS_SCREEN_VOICE_LABEL[key] })),
  };
}

qmsStaffRouter.get('/screen', requireAdmin, async (req, res) => {
  res.json(await screenLink(session(req).clinicId));
});

qmsStaffRouter.post('/screen/regenerate', requireAdmin, async (req, res) => {
  const { clinicId, staffId } = session(req);
  await prisma.clinic.update({ where: { id: clinicId }, data: { qmsScreenCode: await newScreenCode() } });
  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: staffId,
    staffId,
    clinicId,
    action: 'QMS_SCREEN_CODE_REGENERATED',
    entityType: 'Clinic',
    entityId: clinicId,
  });
  res.json(await screenLink(clinicId));
});

const screenVoiceSchema = z.object({ voice: z.enum(QMS_SCREEN_VOICE) });

/* Spoken calls: open screens pick the change up at their next refresh (a few seconds). */
qmsStaffRouter.put('/screen/voice', requireAdmin, async (req, res) => {
  const parsed = screenVoiceSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Choose how the screen should call patients.' });
  const { clinicId, staffId } = session(req);
  await prisma.clinic.update({ where: { id: clinicId }, data: { qmsScreenVoice: parsed.data.voice } });
  await recordAuditEvent({
    actorType: 'STAFF',
    actorId: staffId,
    staffId,
    clinicId,
    action: 'QMS_SCREEN_VOICE_CHANGED',
    entityType: 'Clinic',
    entityId: clinicId,
    metadata: { voice: parsed.data.voice },
  });
  res.json(await screenLink(clinicId));
});

/* ------------------------------------------------- check in from home */

async function remoteSettings(clinicId: string) {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { qmsRemoteEnabled: true, qmsRemoteCode: true, qmsRemoteOpens: true, qmsRemoteCloses: true, qmsRemoteDailyLimit: true },
  });
  let code = clinic?.qmsRemoteCode;
  if (!code) {
    code = await newRemoteCode();
    await prisma.clinic.update({ where: { id: clinicId }, data: { qmsRemoteCode: code } });
  }
  const url = `https://${QMS_LINK_HOST}/r/${code}`;
  const today = kenyaToday();
  const [joinedToday, onTheWay] = await Promise.all([
    prisma.qmsTicket.count({ where: { clinicId, day: today, source: 'REMOTE' } }),
    prisma.qmsTicket.count({ where: { clinicId, day: today, source: 'REMOTE', status: 'WAITING', arrivedAt: null } }),
  ]);
  return {
    enabled: Boolean(clinic?.qmsRemoteEnabled),
    opens: clinic?.qmsRemoteOpens ?? '07:00',
    closes: clinic?.qmsRemoteCloses ?? '17:00',
    dailyLimit: clinic?.qmsRemoteDailyLimit ?? 40,
    url,
    qrDataUrl: await QRCode.toDataURL(url, { margin: 1, width: 480 }),
    joinedToday,
    onTheWay,
    graceMinutes: QMS_REMOTE_GRACE_MINUTES,
    nowKenya: kenyaClock(),
  };
}

qmsStaffRouter.get('/remote', requireAdmin, async (req, res) => {
  res.json(await remoteSettings(session(req).clinicId));
});

const remoteSchema = z
  .object({
    enabled: z.boolean(),
    opens: z.string().regex(HHMM, 'Use a time like 07:00'),
    closes: z.string().regex(HHMM, 'Use a time like 17:00'),
    dailyLimit: z.number().int().min(1, 'At least 1 a day').max(1000),
  })
  .refine((v) => v.opens < v.closes, { message: 'The closing time must be after the opening time' });

qmsStaffRouter.put('/remote', requireAdmin, async (req, res) => {
  const parsed = remoteSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the settings' });
  const { clinicId, staffId } = session(req);
  const v = parsed.data;
  await prisma.clinic.update({ where: { id: clinicId }, data: { qmsRemoteEnabled: v.enabled, qmsRemoteOpens: v.opens, qmsRemoteCloses: v.closes, qmsRemoteDailyLimit: v.dailyLimit } });
  await recordAuditEvent({ actorType: 'STAFF', actorId: staffId, staffId, clinicId, action: 'QMS_REMOTE_SETTINGS_CHANGED', entityType: 'Clinic', entityId: clinicId, metadata: { ...v } });
  res.json(await remoteSettings(clinicId));
});

qmsStaffRouter.post('/remote/regenerate', requireAdmin, async (req, res) => {
  const { clinicId, staffId } = session(req);
  await prisma.clinic.update({ where: { id: clinicId }, data: { qmsRemoteCode: await newRemoteCode() } });
  await recordAuditEvent({ actorType: 'STAFF', actorId: staffId, staffId, clinicId, action: 'QMS_REMOTE_CODE_REGENERATED', entityType: 'Clinic', entityId: clinicId });
  res.json(await remoteSettings(clinicId));
});

/* ---------------------------------------------------------------- tickets */

const ticketSchema = z.object({
  phone: z.string().trim().max(20).optional().nullable(),
  servicePointId: z.string().max(40).optional(),
  priority: z.boolean().optional(),
});

qmsStaffRouter.post('/tickets', async (req, res) => {
  const parsed = ticketSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Check the ticket details' });
  const { clinicId, staffId } = session(req);
  try {
    const ticket = await createTicket({ clinicId, staffId, source: 'DESK', phone: parsed.data.phone, servicePointId: parsed.data.servicePointId, priority: parsed.data.priority });
    res.status(201).json(ticket);
  } catch (err) {
    fail(res, err);
  }
});

/** Today's queue: every line with who is waiting and called, and every desk. */
qmsStaffRouter.get('/board', async (req, res) => {
  const { clinicId } = session(req);
  const today = kenyaToday();
  const [points, open, closedToday, desks] = await Promise.all([
    prisma.qmsServicePoint.findMany({ where: { clinicId, isActive: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }),
    prisma.qmsTicket.findMany({ where: { clinicId, status: { in: ['WAITING', 'CALLED'] } }, orderBy: [{ priority: 'desc' }, { joinedLineAt: 'asc' }] }),
    prisma.qmsTicket.findMany({ where: { clinicId, day: today, status: { in: ['DONE', 'NO_SHOW', 'CANCELLED'] } }, orderBy: { closedAt: 'desc' }, take: 30 }),
    prisma.qmsDesk.findMany({ where: { clinicId } }),
  ]);
  const staffIds = [...new Set([...desks.map((d) => d.staffId), ...open.flatMap((t) => [t.calledByStaffId, t.returnToStaffId].filter(Boolean) as string[])])];
  const staff = await prisma.staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } });
  const nameOf = new Map(staff.map((s) => [s.id, s.name]));
  const startOfToday = new Date(Date.parse(`${today}T00:00:00Z`) - 3 * 3600000);
  const ticketView = (t: (typeof open)[number]) => ({
    id: t.id,
    number: ticketLabel(t.number),
    status: t.status,
    priority: t.priority,
    hasPhone: Boolean(t.qmsPhone),
    waitedMinutes: minutesAgo(waitStart(t)),
    calledMinutesAgo: t.calledAt ? minutesAgo(t.calledAt) : null,
    calledTo: t.calledDeskLabel,
    calledBy: t.calledByStaffId ? nameOf.get(t.calledByStaffId) ?? null : null,
    returnTo: t.returnToStaffId && !t.returnServicePointId ? nameOf.get(t.returnToStaffId) ?? null : null,
    source: t.source,
    onTheWay: isOnTheWay(t),
    travelMinutes: t.travelMinutes,
    leaveNowSent: Boolean(t.leaveNowSentAt),
    /** Turn came while on the way: minutes left of the grace. */
    graceMinutesLeft: isOnTheWay(t) && t.turnReachedAt ? Math.max(0, QMS_REMOTE_GRACE_MINUTES - minutesAgo(t.turnReachedAt)) : null,
  });
  res.json({
    lines: points.map((p) => ({
      id: p.id,
      name: p.name,
      nextServicePointId: p.nextServicePointId,
      waiting: open.filter((t) => t.servicePointId === p.id && t.status === 'WAITING' && !isOnTheWay(t)).map(ticketView),
      onTheWay: open.filter((t) => t.servicePointId === p.id && t.status === 'WAITING' && isOnTheWay(t)).map(ticketView),
      called: open.filter((t) => t.servicePointId === p.id && t.status === 'CALLED').map(ticketView),
      desks: desks
        .filter((d) => d.servicePointId === p.id && d.updatedAt >= startOfToday)
        .map((d) => ({ staffName: nameOf.get(d.staffId) ?? 'Staff', label: d.label, status: d.status })),
    })),
    closedToday: closedToday.map((t) => ({ id: t.id, number: ticketLabel(t.number), status: t.status, closedMinutesAgo: t.closedAt ? minutesAgo(t.closedAt) : null })),
    issuedToday: await prisma.qmsTicket.count({ where: { clinicId, day: today } }),
    openAlerts: await prisma.qmsAlert.count({ where: { clinicId, resolvedAt: null } }),
  });
});

/* ------------------------------------------------------------------- desk */

qmsStaffRouter.get('/desk', async (req, res) => {
  const { staffId, clinicId } = session(req);
  const desk = await getDesk(staffId);
  const current = await currentTicketFor(staffId, clinicId);
  let line = null;
  if (desk && desk.clinicId === clinicId) {
    const point = await prisma.qmsServicePoint.findFirst({ where: { id: desk.servicePointId, clinicId } });
    const waiting = await prisma.qmsTicket.findMany({ where: { clinicId, servicePointId: desk.servicePointId, status: 'WAITING' }, orderBy: [{ priority: 'desc' }, { joinedLineAt: 'asc' }], take: 50 });
    line = {
      servicePointId: desk.servicePointId,
      name: point?.name ?? '',
      isActive: point?.isActive ?? false,
      nextServicePointId: point?.nextServicePointId ?? null,
      waiting: waiting.map((t) => ({ id: t.id, number: ticketLabel(t.number), priority: t.priority, forMe: t.returnToStaffId === staffId && !t.returnServicePointId, waitedMinutes: minutesAgo(waitStart(t)), hasPhone: Boolean(t.qmsPhone), onTheWay: isOnTheWay(t) })),
    };
  }
  let nextStep: string | null = null;
  if (current) {
    if (current.returnServicePointId && current.returnServicePointId !== current.servicePointId) {
      nextStep = (await prisma.qmsServicePoint.findUnique({ where: { id: current.returnServicePointId }, select: { name: true } }))?.name ?? null;
    } else if (line?.nextServicePointId) {
      nextStep = (await prisma.qmsServicePoint.findUnique({ where: { id: line.nextServicePointId }, select: { name: true } }))?.name ?? null;
    }
  }
  res.json({
    desk: desk && desk.clinicId === clinicId ? { servicePointId: desk.servicePointId, label: desk.label, status: desk.status } : null,
    line,
    current: current
      ? { id: current.id, number: ticketLabel(current.number), hasPhone: Boolean(current.qmsPhone), calledMinutesAgo: current.calledAt ? minutesAgo(current.calledAt) : 0, callSmsCount: current.callSmsCount, nextStep, priority: current.priority }
      : null,
  });
});

const deskSchema = z.object({ servicePointId: z.string().min(1).max(40), label: z.string().trim().min(1, 'Give your desk a name').max(30), status: z.enum(DESK_STATUSES) });

qmsStaffRouter.put('/desk', async (req, res) => {
  const parsed = deskSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check your desk' });
  const { staffId, clinicId } = session(req);
  try {
    await setDesk({ staffId, clinicId, ...parsed.data });
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

qmsStaffRouter.post('/desk/call-next', async (req, res) => {
  const { staffId, clinicId } = session(req);
  try {
    const ticket = await callNext(staffId, clinicId);
    res.json(ticket ? { called: { id: ticket.id, number: ticketLabel(ticket.number), smsSent: ticket.callSmsCount > 0, hasPhone: Boolean(ticket.qmsPhone) } } : { called: null });
  } catch (err) {
    fail(res, err);
  }
});

const finishSchema = z.object({ action: z.enum(['NEXT', 'SEND', 'END']), sendToServicePointId: z.string().max(40).optional(), returnToMe: z.boolean().optional() });

type TicketAction = (staffId: string, clinicId: string, ticketId: string) => Promise<unknown>;
const simple: Record<string, TicketAction> = { recall, 'put-back': putBack, 'no-show': noShow, 'bring-back': bringBack, cancel: cancelTicket };

qmsStaffRouter.post('/tickets/:id/finish', async (req, res) => {
  const parsed = finishSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Choose what happens next' });
  const { staffId, clinicId } = session(req);
  try {
    res.json(await finishTicket(staffId, clinicId, req.params.id!, parsed.data));
  } catch (err) {
    fail(res, err);
  }
});

qmsStaffRouter.post('/tickets/:id/arrived', async (req, res) => {
  const { staffId, clinicId } = session(req);
  try {
    await markArrived(clinicId, req.params.id!, staffId);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

qmsStaffRouter.post('/tickets/:id/:action(recall|put-back|no-show|bring-back|cancel)', async (req, res) => {
  const { staffId, clinicId } = session(req);
  try {
    const result = await simple[req.params.action!]!(staffId, clinicId, req.params.id!);
    res.json(result ?? { ok: true });
  } catch (err) {
    fail(res, err);
  }
});

qmsStaffRouter.get('/tickets/:id/position', async (req, res) => {
  const t = await prisma.qmsTicket.findFirst({ where: { id: req.params.id, clinicId: session(req).clinicId } });
  if (!t) return void res.status(404).json({ error: 'Ticket not found.' });
  res.json({ number: ticketLabel(t.number), status: t.status, peopleAhead: await peopleAhead(t), link: `${QMS_LINK_HOST}/q/${t.publicCode}` });
});

const moveSchema = z.object({ fromServicePointId: z.string().min(1).max(40), toServicePointId: z.string().min(1).max(40) });
qmsStaffRouter.post('/move-line', async (req, res) => {
  const parsed = moveSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Choose both service points' });
  const { staffId, clinicId } = session(req);
  try {
    res.json({ moved: await moveLine(staffId, clinicId, parsed.data.fromServicePointId, parsed.data.toServicePointId) });
  } catch (err) {
    fail(res, err);
  }
});

/* ---------------------------------------------------------------- alerts */

function requireAlertReader(req: Request, res: Response, next: NextFunction): void {
  if (!['ADMIN', 'RECEPTIONIST', 'CLINICIAN'].includes(session(req).role)) return void res.status(403).json({ error: 'Admin or front desk only' });
  next();
}

qmsStaffRouter.get('/alerts', requireAlertReader, async (req, res) => {
  const { clinicId } = session(req);
  const showAll = req.query.all === '1';
  const alerts = await prisma.qmsAlert.findMany({ where: { clinicId, ...(showAll ? {} : { resolvedAt: null }) }, orderBy: { createdAt: 'desc' }, take: 100 });
  res.json({ alerts: alerts.map((a) => ({ id: a.id, kind: a.kind, message: a.message, createdAt: a.createdAt, resolvedAt: a.resolvedAt })) });
});

qmsStaffRouter.post('/alerts/:id/resolve', requireAlertReader, async (req, res) => {
  const { clinicId, staffId } = session(req);
  const done = await prisma.qmsAlert.updateMany({ where: { id: req.params.id, clinicId, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedByStaffId: staffId } });
  if (!done.count) return void res.status(404).json({ error: 'Alert not found or already dealt with.' });
  res.json({ ok: true });
});

/* -------------------------------------------------------- reports (admin) */

function dayParam(v: unknown, fallback: string): string {
  return typeof v === 'string' && isIsoDate(v) ? v : fallback;
}

qmsStaffRouter.get('/reports', requireAdmin, async (req, res) => {
  const dates = reportDates(req.query);
  if (!dates) return void res.status(400).json({ error: 'Choose up to 3 months, start before end.' });
  res.json(await buildReport(session(req).clinicId, dates.from, dates.to));
});

/** Report dates from a request: up to 3 months, start before end. */
function reportDates(q: Record<string, unknown>): { from: string; to: string } | null {
  const today = kenyaToday();
  const to = dayParam(q.to, today);
  const from = dayParam(q.from, addDays(to, -6));
  if (from > to || Date.parse(to) - Date.parse(from) > 92 * 86400000) return null;
  return { from, to };
}

/** "Send me this analysis": the dates on screen, by SMS (and email) to the admin who asked. */
qmsStaffRouter.post('/reports/send', requireAdmin, async (req, res) => {
  const dates = reportDates(req.body ?? {});
  if (!dates) return void res.status(400).json({ error: 'Choose up to 3 months, start before end.' });
  const { clinicId, staffId } = session(req);
  const key = `qms:analysis:${staffId}:${kenyaToday()}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 2 * 86400);
  if (count > QMS_ANALYSIS_REQUESTS_PER_DAY) return void res.status(429).json({ error: `You can ask for the analysis ${QMS_ANALYSIS_REQUESTS_PER_DAY} times a day. Try again tomorrow, or print it from this page.` });
  const done = await sendAnalysisTo(clinicId, staffId, dates.from, dates.to);
  await recordAuditEvent({ actorType: 'STAFF', actorId: staffId, staffId, clinicId, action: 'QMS_ANALYSIS_REQUESTED', entityType: 'Clinic', entityId: clinicId, metadata: { ...dates, smsSent: done.sms, mailedCount: done.email } });
  if (!done.sms && !done.email) return void res.status(502).json({ error: 'The analysis could not be sent just now. Please try again in a few minutes.' });
  res.json(done);
});

/** How often admins get the analysis by SMS (and email): off, daily, weekly or monthly. */
async function analysisSettings(clinicId: string) {
  const [clinic, admins] = await Promise.all([
    prisma.clinic.findUnique({ where: { id: clinicId }, select: { qmsSummaryEvery: true } }),
    prisma.staff.findMany({ where: { clinicId, role: 'ADMIN', isActive: true }, select: { email: true } }),
  ]);
  return {
    every: summaryEvery(clinic?.qmsSummaryEvery),
    options: QMS_SUMMARY_EVERY.map((key) => ({ key, label: QMS_SUMMARY_EVERY_LABEL[key] })),
    admins: admins.length,
    adminsWithEmail: analysisEmailAvailable() ? admins.filter((a) => a.email).length : 0,
    emailAvailable: analysisEmailAvailable(),
  };
}

qmsStaffRouter.get('/analysis-settings', requireAdmin, async (req, res) => {
  res.json(await analysisSettings(session(req).clinicId));
});

const analysisSettingsSchema = z.object({ every: z.enum(QMS_SUMMARY_EVERY) });

qmsStaffRouter.put('/analysis-settings', requireAdmin, async (req, res) => {
  const parsed = analysisSettingsSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: 'Choose how often the analysis should come.' });
  const { clinicId, staffId } = session(req);
  await prisma.clinic.update({ where: { id: clinicId }, data: { qmsSummaryEvery: parsed.data.every } });
  await recordAuditEvent({ actorType: 'STAFF', actorId: staffId, staffId, clinicId, action: 'QMS_ANALYSIS_SCHEDULE_CHANGED', entityType: 'Clinic', entityId: clinicId, metadata: { every: parsed.data.every } });
  res.json(await analysisSettings(clinicId));
});

qmsStaffRouter.get('/weekly-summary', requireAdmin, async (req, res) => {
  const today = kenyaToday();
  const week = dayParam(req.query.week, addDays(mondayOf(today), -7));
  res.json(await weeklySummary(session(req).clinicId, mondayOf(week)));
});

qmsStaffRouter.get('/feedback', requireAdmin, async (req, res) => {
  const { clinicId } = session(req);
  const pointId = typeof req.query.servicePointId === 'string' ? req.query.servicePointId : undefined;
  const rows = await prisma.qmsFeedback.findMany({
    where: { clinicId, ...(pointId ? { OR: [{ rooms: { some: { servicePointId: pointId } } }, { rooms: { none: {} }, ticket: { steps: { some: { servicePointId: pointId } } } }] } : {}) },
    orderBy: { createdAt: 'desc' },
    take: 200,
    include: {
      ticket: { select: { number: true, day: true, steps: { select: { servicePoint: { select: { name: true } } }, orderBy: { joinedAt: 'asc' } } } },
      rooms: { include: { servicePoint: { select: { name: true, sortOrder: true } } } },
    },
  });
  const names = (keys: string[]) => keys.map((k) => QMS_ASPECTS[k as QmsAspect]?.label ?? QMS_FEEDBACK_TAGS[k as QmsFeedbackTag] ?? k);
  res.json({
    feedback: rows.map((f) => ({
      id: f.id,
      ticket: ticketLabel(f.ticket.number),
      day: f.ticket.day,
      rating: f.rating,
      gotHelp: f.gotHelp,
      recommend: f.recommend,
      tags: names(f.tags),
      rooms: f.rooms
        .sort((a, b) => a.servicePoint.sortOrder - b.servicePoint.sortOrder)
        .map((r) => ({ name: r.servicePoint.name, rating: r.rating, praise: names(r.praise), issues: names(r.issues) })),
      comment: f.qmsComment,
      moreComment: f.qmsMoreComment,
      moreAddedAt: f.moreAddedAt,
      servicePoints: [...new Set(f.ticket.steps.map((s) => s.servicePoint.name))],
      createdAt: f.createdAt,
    })),
  });
});

/**
 * "Your room this week", for any staff member: how patients rated the room
 * they serve over the last 7 days, what they praise and what to work on.
 * About the room, never about one person; no comments (those stay with the
 * admin, as they can name people).
 */
qmsStaffRouter.get('/room-insight', async (req, res) => {
  const { clinicId, staffId } = session(req);
  let pointId = typeof req.query.servicePointId === 'string' ? req.query.servicePointId : undefined;
  if (!pointId) pointId = (await prisma.qmsDesk.findUnique({ where: { staffId } }))?.servicePointId;
  if (!pointId) return void res.json({ insight: null });
  const to = kenyaToday();
  const from = addDays(to, -6);
  const report = await buildReport(clinicId, from, to);
  const p = report.points.find((x) => x.servicePointId === pointId);
  if (!p) return void res.json({ insight: null });
  res.json({
    insight: {
      from,
      to,
      name: p.name,
      answers: p.answers,
      avgRating: p.avgRating,
      previousAvgRating: p.previousAvgRating,
      distribution: p.distribution,
      avgWaitMinutes: p.avgWaitMinutes,
      avgServiceMinutes: p.avgServiceMinutes,
      strengths: p.strengths,
      toImprove: p.toImprove.map(({ key, label, count, share, suggestion }) => ({ key, label, count, share, suggestion })),
      aspects: p.aspects,
      findings: p.findings,
    },
  });
});

/* ------------------------------------------- connect the hospital's system */

/** Keys for the hospital's own system and the addresses that get ticket events (src/qms/integration/). */
qmsStaffRouter.get('/integration', requireAdmin, async (req, res) => {
  const { clinicId } = session(req);
  res.json({
    enabled: env.QMS_API_ENABLED,
    baseUrl: `https://${QMS_LINK_HOST}/api/qms/v1`,
    keys: await listApiKeys(clinicId),
    webhooks: await listWebhooks(clinicId),
    maxKeys: QMS_API_MAX_KEYS,
    maxWebhooks: QMS_WEBHOOK_MAX,
    events: QMS_WEBHOOK_EVENTS,
  });
});

function integrationFail(res: Response, err: unknown): void {
  if (err instanceof WebhookError) return void res.status(err.status).json({ error: err.message });
  fail(res, err);
}

function requireApiOn(_req: Request, res: Response, next: NextFunction): void {
  if (!env.QMS_API_ENABLED) return void res.status(409).json({ error: 'Connecting a hospital system is switched off on this server. Ask ACISI to switch it on.' });
  next();
}

const keyNameSchema = z.object({ name: z.string().trim().min(1, 'Give the key a name (for example "Hospital system")').max(60) });

qmsStaffRouter.post('/integration/keys', requireAdmin, requireApiOn, async (req, res) => {
  const parsed = keyNameSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the name' });
  const { clinicId, staffId } = session(req);
  try {
    res.status(201).json(await createApiKey({ clinicId, staffId, name: parsed.data.name }));
  } catch (err) {
    integrationFail(res, err);
  }
});

qmsStaffRouter.post('/integration/keys/:id/revoke', requireAdmin, async (req, res) => {
  const { clinicId, staffId } = session(req);
  try {
    await revokeApiKey({ clinicId, staffId, keyId: req.params.id! });
    res.json({ ok: true });
  } catch (err) {
    integrationFail(res, err);
  }
});

const webhookSchema = z.object({ url: z.string().trim().min(1, 'Enter the address').max(500) });

qmsStaffRouter.post('/integration/webhooks', requireAdmin, requireApiOn, async (req, res) => {
  const parsed = webhookSchema.safeParse(req.body);
  if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Check the address' });
  const { clinicId, staffId } = session(req);
  try {
    res.status(201).json(await createWebhook({ clinicId, staffId, url: parsed.data.url }));
  } catch (err) {
    integrationFail(res, err);
  }
});

qmsStaffRouter.post('/integration/webhooks/:id/test', requireAdmin, requireApiOn, async (req, res) => {
  const { clinicId } = session(req);
  try {
    res.json(await testWebhook({ clinicId, webhookId: req.params.id! }));
  } catch (err) {
    integrationFail(res, err);
  }
});

qmsStaffRouter.delete('/integration/webhooks/:id', requireAdmin, async (req, res) => {
  const { clinicId, staffId } = session(req);
  try {
    await deleteWebhook({ clinicId, staffId, webhookId: req.params.id! });
    res.json({ ok: true });
  } catch (err) {
    integrationFail(res, err);
  }
});
