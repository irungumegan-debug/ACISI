import crypto from 'node:crypto';
import { prisma } from '../db/prisma';
import { kenyaToday } from '../utils/kenyaTime';
import { QMS_SCREEN_MAX_CALLS, QMS_SCREEN_WINDOW_MINUTES } from './constants';
import { ticketLabel } from './smsText';
import { isOnTheWay } from './ticketService';

/**
 * The waiting-room screen (acisi.co.ke/screen/<code>): any TV, tablet or
 * old laptop at the clinic opens the link and shows each ticket as it is
 * called ("047 -> Room 2"), with a chime. Ticket numbers, room names and
 * how many are waiting per line: never a patient's name or phone. The code
 * is long and random (it can be regenerated if the link gets out).
 */

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export async function newScreenCode(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    let code = '';
    for (const b of crypto.randomBytes(12)) code += ALPHABET[b % ALPHABET.length];
    if (!(await prisma.clinic.findUnique({ where: { qmsScreenCode: code }, select: { id: true } })))
      return code;
  }
  throw new Error('Could not make a unique QMS screen code');
}

export interface ScreenView {
  clinicName: string;
  /** Newest first. Each call has its own `id` (the step), so the screen chimes once per call. */
  calls: { id: string; ticket: string; to: string; calledAt: string; current: boolean }[];
  lines: { name: string; waiting: number }[];
  now: string;
}

export async function screenView(code: string, now: Date = new Date()): Promise<ScreenView | null> {
  if (!/^[a-z0-9]{12}$/.test(code)) return null;
  const clinic = await prisma.clinic.findUnique({
    where: { qmsScreenCode: code },
    select: { id: true, name: true, qmsEnabled: true, isActive: true },
  });
  if (!clinic || !clinic.qmsEnabled || !clinic.isActive) return null;
  const since = new Date(now.getTime() - QMS_SCREEN_WINDOW_MINUTES * 60000);
  const [steps, points, waiting] = await Promise.all([
    prisma.qmsTicketStep.findMany({
      where: { clinicId: clinic.id, calledAt: { gte: since }, ticket: { day: kenyaToday(now) } },
      orderBy: { calledAt: 'desc' },
      take: QMS_SCREEN_MAX_CALLS,
      select: {
        id: true,
        calledAt: true,
        deskLabel: true,
        endedAt: true,
        ticket: { select: { number: true } },
      },
    }),
    prisma.qmsServicePoint.findMany({
      where: { clinicId: clinic.id, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, name: true },
    }),
    prisma.qmsTicket.findMany({
      where: { clinicId: clinic.id, status: 'WAITING' },
      select: { servicePointId: true, source: true, arrivedAt: true },
    }),
  ]);
  return {
    clinicName: clinic.name,
    calls: steps.map((s) => ({
      id: s.id,
      ticket: ticketLabel(s.ticket.number),
      to: s.deskLabel ?? '',
      calledAt: s.calledAt!.toISOString(),
      current: !s.endedAt,
    })),
    lines: points.map((p) => ({
      name: p.name,
      waiting: waiting.filter((t) => t.servicePointId === p.id && !isOnTheWay(t)).length,
    })),
    now: now.toISOString(),
  };
}
