/** ACISI QMS: the waiting-room screen shows ticket numbers and rooms, never names. */
/* eslint-disable @typescript-eslint/no-explicit-any -- small stand-ins for the database */
const clinic: any = { id: 'c1', name: 'Hosp', qmsEnabled: true, isActive: true };
jest.mock('../../src/db/prisma', () => ({
  prisma: {
    clinic: { findUnique: jest.fn(async () => clinic) },
    qmsTicketStep: {
      findMany: jest.fn(async () => [
        {
          id: 's2',
          calledAt: new Date('2026-12-07T07:05:00Z'),
          deskLabel: 'Room 2',
          endedAt: null,
          ticket: { number: 12, callSmsCount: 2 },
        },
        {
          id: 's1',
          calledAt: new Date('2026-12-07T07:00:00Z'),
          deskLabel: 'the Lab',
          endedAt: new Date(),
          ticket: { number: 9, callSmsCount: 0 },
        },
      ]),
    },
    qmsServicePoint: {
      findMany: jest.fn(async () => [
        { id: 'p-doc', name: 'Doctor' },
        { id: 'p-lab', name: 'Lab' },
      ]),
    },
    qmsTicket: {
      findMany: jest.fn(async () => [
        { servicePointId: 'p-doc', source: 'DESK', arrivedAt: null },
        { servicePointId: 'p-doc', source: 'REMOTE', arrivedAt: null },
        { servicePointId: 'p-doc', source: 'REMOTE', arrivedAt: new Date() },
      ]),
    },
  },
}));

import { prisma } from '../../src/db/prisma';
import { callSpeech, screenView, screenVoice, swahiliNumber } from '../../src/qms/screenService';

describe('waiting-room screen', () => {
  it('refuses a malformed code without asking the database', async () => {
    expect(await screenView('../etc')).toBeNull();
    expect(prisma.clinic.findUnique).not.toHaveBeenCalled();
  });

  it('is off when the clinic’s queue is off', async () => {
    clinic.qmsEnabled = false;
    expect(await screenView('abcdefghjkmn')).toBeNull();
    clinic.qmsEnabled = true;
  });

  it('lists calls newest first, one id per call, and counts only patients at the clinic', async () => {
    const view = (await screenView('abcdefghjkmn', new Date('2026-12-07T07:06:00Z')))!;
    expect(view.calls).toEqual([
      {
        id: 's2',
        ticket: '012',
        to: 'Room 2',
        calledAt: '2026-12-07T07:05:00.000Z',
        current: true,
        say: { en: 'Ticket number 12, please go to Room 2.', sw: 'Tiketi namba kumi na mbili, tafadhali nenda Room 2.' },
      },
      {
        id: 's1',
        ticket: '009',
        to: 'the Lab',
        calledAt: '2026-12-07T07:00:00.000Z',
        current: false,
        say: { en: 'Ticket number 9, please go to the Lab.', sw: 'Tiketi namba tisa, tafadhali nenda the Lab.' },
      },
    ]);
    expect(view.voice).toBe('OFF');
    expect(view.lines).toEqual([
      { name: 'Doctor', waiting: 2 },
      { name: 'Lab', waiting: 0 },
    ]);
    expect(JSON.stringify(view)).not.toMatch(/phone|patient/i);
  });

  it('passes on the clinic’s spoken-calls choice', async () => {
    clinic.qmsScreenVoice = 'EN_SW';
    expect((await screenView('abcdefghjkmn'))!.voice).toBe('EN_SW');
    clinic.qmsScreenVoice = 'something else';
    expect((await screenView('abcdefghjkmn'))!.voice).toBe('OFF');
    delete clinic.qmsScreenVoice;
  });
});

describe('spoken calls', () => {
  it('says numbers in Kiswahili', () => {
    expect(swahiliNumber(0)).toBe('sifuri');
    expect(swahiliNumber(1)).toBe('moja');
    expect(swahiliNumber(10)).toBe('kumi');
    expect(swahiliNumber(11)).toBe('kumi na moja');
    expect(swahiliNumber(40)).toBe('arobaini');
    expect(swahiliNumber(47)).toBe('arobaini na saba');
    expect(swahiliNumber(100)).toBe('mia moja');
    expect(swahiliNumber(105)).toBe('mia moja na tano');
    expect(swahiliNumber(110)).toBe('mia moja na kumi');
    expect(swahiliNumber(200)).toBe('mia mbili');
    expect(swahiliNumber(147)).toBe('mia moja arobaini na saba');
    expect(swahiliNumber(999)).toBe('mia tisa tisini na tisa');
    expect(swahiliNumber(1000)).toBe('1000');
  });

  it('says the number and the room, never more', () => {
    expect(callSpeech(47, 'Room 2')).toEqual({
      en: 'Ticket number 47, please go to Room 2.',
      sw: 'Tiketi namba arobaini na saba, tafadhali nenda Room 2.',
    });
    expect(callSpeech(3, ' ').en).toBe('Ticket number 3, please come forward.');
  });

  it('only accepts the known choices', () => {
    expect(screenVoice('SW')).toBe('SW');
    expect(screenVoice(null)).toBe('OFF');
    expect(screenVoice('LOUD')).toBe('OFF');
  });
});
