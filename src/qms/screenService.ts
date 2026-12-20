import crypto from 'node:crypto';
import { prisma } from '../db/prisma';
import { kenyaToday } from '../utils/kenyaTime';
import { QMS_SCREEN_MAX_CALLS, QMS_SCREEN_WINDOW_MINUTES } from './constants';
import { ticketLabel } from './smsText';
import { isOnTheWay } from './ticketService';

/**
 * The waiting-room screen (acisi.co.ke/screen/<code>): any TV, tablet or
 * old laptop at the clinic opens the link and shows each ticket as it is
 * called ("047 -> Room 2"), with a chime and, if the clinic switches it
 * on, a spoken call ("Ticket number 47, please go to Room 2"). Ticket numbers, room names and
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

/** Spoken calls on the screen: off, English, Kiswahili, or English then Kiswahili. */
export const QMS_SCREEN_VOICE = ['OFF', 'EN', 'SW', 'EN_SW'] as const;
export type QmsScreenVoice = (typeof QMS_SCREEN_VOICE)[number];
export const QMS_SCREEN_VOICE_LABEL: Record<QmsScreenVoice, string> = {
  OFF: 'Off (chime only)',
  EN: 'English',
  SW: 'Kiswahili',
  EN_SW: 'English, then Kiswahili',
};

export function screenVoice(value: string | null | undefined): QmsScreenVoice {
  return (QMS_SCREEN_VOICE as readonly string[]).includes(value ?? '') ? (value as QmsScreenVoice) : 'OFF';
}

const SW_ONES = ['', 'moja', 'mbili', 'tatu', 'nne', 'tano', 'sita', 'saba', 'nane', 'tisa'];
const SW_TENS = ['', 'kumi', 'ishirini', 'thelathini', 'arobaini', 'hamsini', 'sitini', 'sabini', 'themanini', 'tisini'];

/** 0-999 in Kiswahili words (47 -> "arobaini na saba", 105 -> "mia moja na tano"). */
export function swahiliNumber(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 999) return String(n);
  if (n === 0) return 'sifuri';
  const parts: string[] = [];
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  if (hundreds) parts.push(`mia ${SW_ONES[hundreds]}`);
  if (rest) {
    const tens = Math.floor(rest / 10);
    const ones = rest % 10;
    const words = tens && ones ? `${SW_TENS[tens]} na ${SW_ONES[ones]}` : tens ? SW_TENS[tens]! : SW_ONES[ones]!;
    // "mia moja na tano" (105), "mia moja na kumi" (110), but "mia moja arobaini na saba" (147).
    parts.push(hundreds && (rest < 10 || rest % 10 === 0) ? `na ${words}` : words);
  }
  return parts.join(' ');
}

/** What the screen says for one call. Number and room only, never a name. */
export function callSpeech(number: number, to: string): { en: string; sw: string } {
  const room = to.trim();
  return {
    en: room ? `Ticket number ${number}, please go to ${room}.` : `Ticket number ${number}, please come forward.`,
    sw: room
      ? `Tiketi namba ${swahiliNumber(number)}, tafadhali nenda ${room}.`
      : `Tiketi namba ${swahiliNumber(number)}, tafadhali karibia.`,
  };
}

export interface ScreenView {
  clinicName: string;
  /** OFF, EN, SW or EN_SW: whether (and in which languages) the screen speaks each call. */
  voice: QmsScreenVoice;
  /** Newest first. Each call has its own `id` (the step), so the screen chimes once per call. */
  calls: { id: string; ticket: string; to: string; calledAt: string; current: boolean; say: { en: string; sw: string } }[];
  lines: { name: string; waiting: number }[];
  now: string;
}

export async function screenView(code: string, now: Date = new Date()): Promise<ScreenView | null> {
  if (!/^[a-z0-9]{12}$/.test(code)) return null;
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
