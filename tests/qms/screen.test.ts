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
import { screenView } from '../../src/qms/screenService';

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
      { id: 's2', ticket: '012', to: 'Room 2', calledAt: '2026-12-07T07:05:00.000Z', current: true },
      { id: 's1', ticket: '009', to: 'the Lab', calledAt: '2026-12-07T07:00:00.000Z', current: false },
    ]);
    expect(view.lines).toEqual([
      { name: 'Doctor', waiting: 2 },
      { name: 'Lab', waiting: 0 },
    ]);
    expect(JSON.stringify(view)).not.toMatch(/phone|patient/i);
  });
});
