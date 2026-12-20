import crypto from 'node:crypto';
import { prisma } from '../db/prisma';
import { kenyaToday } from '../utils/kenyaTime';
import { QMS_SCREEN_MAX_CALLS, QMS_SCREEN_WINDOW_MINUTES } from './constants';
import { ticketLabel } from './smsText';
import { isOnTheWay } from './ticketService';

/**
 * The waiting-room screen (acisi.co.ke/tv/<code>, or /screen/<code>): any TV, tablet or
 * old laptop at the clinic opens the link and shows each ticket as it is
 * called ("047 -> Room 2"), with a chime and, if the clinic switches it
 * on, a spoken call ("Ticket number 47, please go to Room 2"). Ticket numbers, room names and
 * how many are waiting per line: never a patient's name or phone. The code
 * is long and random (it can be regenerated if the link gets out).
 */

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/**
 * Screen links are short so the clinic can type them on a TV remote
 * (acisi.co.ke/tv/k7m2qx): 6 characters, about 890 million possibilities,
 * and wrong guesses are rate-limited. Links made before 21 Dec 2026 have
 * 12 characters and keep working ("New link" makes a short one).
 */
export const QMS_SCREEN_CODE_LENGTH = 6;

export async function newScreenCode(): Promise<string> {
  for (let i = 0; i < 10; i++) {
    let code = '';
    for (const b of crypto.randomBytes(QMS_SCREEN_CODE_LENGTH)) code += ALPHABET[b % ALPHABET.length];
    if (!(await prisma.clinic.findUnique({ where: { qmsScreenCode: code }, select: { id: true } })))
      return code;
  }
  throw new Error('Could not make a unique QMS screen code');
}

/** Spoken calls on the screen: off, or English. (Values saved before 21 Dec 2026 as SW / EN_SW count as English.) */
export const QMS_SCREEN_VOICE = ['OFF', 'EN'] as const;
export type QmsScreenVoice = (typeof QMS_SCREEN_VOICE)[number];
export const QMS_SCREEN_VOICE_LABEL: Record<QmsScreenVoice, string> = {
  OFF: 'Off (chime only)',
  EN: 'On: say each call in English',
};

export function screenVoice(value: string | null | undefined): QmsScreenVoice {
  if (value === 'EN' || value === 'SW' || value === 'EN_SW') return 'EN';
  return 'OFF';
}

/** What the screen says for one call. Number and room only, never a name. */
export function callSpeech(number: number, to: string): string {
  const room = to.trim();
  return room ? `Ticket number ${number}, please go to ${room}.` : `Ticket number ${number}, please come forward.`;
}

export interface ScreenView {
  clinicName: string;
  /** OFF or EN: whether the screen says each call out loud. */
  voice: QmsScreenVoice;
  /** Newest first. Each call has its own `id` (the step), so the screen chimes once per call. */
  calls: { id: string; ticket: string; to: string; calledAt: string; current: boolean; say: string }[];
  lines: { name: string; waiting: number }[];
  now: string;
}

export async function screenView(code: string, now: Date = new Date()): Promise<ScreenView | null> {
  if (!/^([a-z0-9]{6}|[a-z0-9]{12})$/.test(code)) return null;
  const clinic = await prisma.clinic.findUnique({
    where: { qmsScreenCode: code },
    select: { id: true, name: true, qmsEnabled: true, isActive: true, qmsScreenVoice: true },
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
    voice: screenVoice(clinic.qmsScreenVoice),
    calls: steps.map((s) => ({
      id: s.id,
      ticket: ticketLabel(s.ticket.number),
      to: s.deskLabel ?? '',
      calledAt: s.calledAt!.toISOString(),
      current: !s.endedAt,
      say: callSpeech(s.ticket.number, s.deskLabel ?? ''),
    })),
    lines: points.map((p) => ({
      name: p.name,
      waiting: waiting.filter((t) => t.servicePointId === p.id && !isOnTheWay(t)).length,
    })),
    now: now.toISOString(),
  };
}
