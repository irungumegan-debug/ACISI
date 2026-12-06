/** ACISI QMS: check in from home (who is called, the 10-minute grace, who may check in). */
/* eslint-disable @typescript-eslint/no-explicit-any -- a small in-memory stand-in for the database */
const tickets: Record<string, any>[] = [];
const sms: { to: string; text: string }[] = [];

jest.mock('../../src/db/prisma', () => {
  const match = (t: Record<string, any>, where: Record<string, any>) =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'NOT' || k === 'clinic' || k === 'OR') return true;
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('in' in v) return v.in.includes(t[k]);
        if ('not' in v) return t[k] !== v.not;
        if ('lte' in v) return t[k] != null && t[k] <= v.lte;
        return true;
      }
      return t[k] === v;
    });
  return {
    prisma: {
      qmsDesk: {
        findUnique: jest.fn(async () => ({ staffId: 's1', clinicId: 'c1', servicePointId: 'p1', label: 'Room 2', status: 'AVAILABLE' })),
        findMany: jest.fn(async () => [{ staffId: 's1' }]),
        update: jest.fn(),
      },
      qmsServicePoint: {
        findFirst: jest.fn(async () => ({ id: 'p1', name: 'Registration', isActive: true })),
        findUnique: jest.fn(async () => ({ name: 'Registration' })),
        count: jest.fn(async () => 1),
      },
      clinic: { findUnique: jest.fn(async () => ({ name: 'Hosp' })) },
      qmsTicket: {
        findFirst: jest.fn(async ({ where }: { where: Record<string, any> }) => (where.status === 'CALLED' ? null : tickets.find((t) => match(t, where)) ?? null)),
        findMany: jest.fn(async ({ where }: { where: Record<string, any> }) => tickets.filter((t) => match(t, where))),
        count: jest.fn(async ({ where }: { where: Record<string, any> }) => tickets.filter((t) => match(t, where)).length),
        updateMany: jest.fn(async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
          const hit = tickets.filter((t) => match(t, where));
          hit.forEach((t) => Object.assign(t, data));
          return { count: hit.length };
        }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, any> }) => Object.assign(tickets.find((t) => t.id === where.id)!, data)),
      },
      qmsTicketStep: {
        findFirst: jest.fn(async () => null),
        findMany: jest.fn(async () => []),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
    },
  };
});
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/services/smsService', () => ({
  sendSms: jest.fn(async (to: string, text: string) => {
    sms.push({ to, text });
    return 'sent';
  }),
  smsCanReach: (phone: string) => /^\+2547/.test(phone),
}));
jest.mock('../../src/qms/alertService', () => ({ createAlert: jest.fn() }));

import { callNext, callTicket, endVisit } from '../../src/qms/ticketService';
import { remoteJoin, sweepRemote } from '../../src/qms/remoteService';
import { kenyaToday } from '../../src/utils/kenyaTime';

const today = kenyaToday();
function ticket(id: string, number: number, extra: Record<string, any> = {}) {
  return { id, number, clinicId: 'c1', day: today, servicePointId: 'p1', status: 'WAITING', priority: false, source: 'QR', arrivedAt: null, turnReachedAt: null, leaveNowSentAt: null, travelMinutes: null, qmsPhone: null, returnToStaffId: null, returnServicePointId: null, joinedLineAt: new Date(Date.now() - (100 - number) * 60000), callSmsCount: 0, ...extra };
}

beforeEach(() => {
  tickets.length = 0;
  sms.length = 0;
});

describe('calling with patients on the way from home', () => {
  it('passes over a patient still on the way, keeps their place, and texts them that it is their turn', async () => {
    tickets.push(ticket('r1', 1, { source: 'REMOTE', qmsPhone: '+254712000001', travelMinutes: 30 }), ticket('q2', 2));
    const called = await callNext('s1', 'c1');
    expect(called!.id).toBe('q2');
    const r1 = tickets.find((t) => t.id === 'r1')!;
    expect(r1.status).toBe('WAITING');
    expect(r1.turnReachedAt).toBeInstanceOf(Date);
    expect(sms.map((m) => m.text).join(' ')).toMatch(/your turn now.*within 10 minutes/);
  });

  it('calls a patient from home in their place once they have arrived', async () => {
    tickets.push(ticket('r1', 1, { source: 'REMOTE', arrivedAt: new Date() }), ticket('q2', 2));
    expect((await callNext('s1', 'c1'))!.id).toBe('r1');
  });

  it('with nobody in the clinic, only the first patient on the way is told it is their turn', async () => {
    tickets.push(ticket('r1', 1, { source: 'REMOTE', qmsPhone: '+254712000001' }), ticket('r2', 2, { source: 'REMOTE', qmsPhone: '+254712000002' }));
    expect(await callNext('s1', 'c1')).toBeNull();
    expect(tickets.find((t) => t.id === 'r1')!.turnReachedAt).toBeInstanceOf(Date);
    expect(tickets.find((t) => t.id === 'r2')!.turnReachedAt).toBeNull();
  });
});

describe('ACISI visits', () => {
  it('a doctor opening a patient from home who has turned up calls them in, and counts them as arrived', async () => {
    tickets.push(ticket('r1', 1, { source: 'REMOTE', qmsPhone: '+254712000001', encounterId: 'enc-1' }));
    const called = await callTicket('s1', 'c1', 'r1', 'Dr Achieng');
    expect(called!.status).toBe('CALLED');
    expect(called!.calledDeskLabel).toBe('Room 2');
    expect(called!.arrivedAt).toBeInstanceOf(Date);
    expect(sms.at(-1)!.text).toMatch(/ticket 001, please go to Room 2 now/i);
  });

  it('at the end of the visit the ticket lets go of the visit before the feedback link goes out', async () => {
    tickets.push(
      ticket('t1', 1, {
        status: 'CALLED',
        qmsPhone: '+254712000001',
        encounterId: 'enc-1',
        publicCode: 'abcd2345',
      }),
    );
    await endVisit(tickets[0] as never);
    expect(tickets[0]!.status).toBe('DONE');
    expect(tickets[0]!.encounterId).toBeNull();
    expect(sms.at(-1)!.text).toMatch(/How was your visit\?.*\/q\/abcd2345/);
  });
});

describe('the 10-minute grace', () => {
  it('ends the ticket of a patient who has not arrived 10 minutes after their turn came, and tells them', async () => {
    tickets.push(
      ticket('late', 1, { source: 'REMOTE', qmsPhone: '+254712000001', turnReachedAt: new Date(Date.now() - 11 * 60000), leaveNowSentAt: new Date(), clinic: { name: 'Hosp' } }),
      ticket('stillTime', 2, { source: 'REMOTE', qmsPhone: '+254712000002', turnReachedAt: new Date(Date.now() - 5 * 60000), leaveNowSentAt: new Date(), clinic: { name: 'Hosp' } }),
    );
    const { ended } = await sweepRemote();
    expect(ended).toBe(1);
    expect(tickets.find((t) => t.id === 'late')!.status).toBe('NO_SHOW');
    expect(tickets.find((t) => t.id === 'stillTime')!.status).toBe('WAITING');
    expect(sms.find((m) => m.to === '+254712000001')!.text).toMatch(/did not arrive in time/);
  });
});

describe('who may check in from home', () => {
  const clinic = { id: 'c1', name: 'Hosp', qmsRemoteOpens: '00:00', qmsRemoteCloses: '23:59', qmsRemoteDailyLimit: 40 };

  it('refuses a number SMS cannot reach (Safaricom only for now)', async () => {
    await expect(remoteJoin(clinic, { phone: '0100 000 001', travelMinutes: 30 })).rejects.toThrow(/Safaricom/);
  });

  it('refuses outside the clinic’s hours', async () => {
    await expect(remoteJoin({ ...clinic, qmsRemoteOpens: '00:00', qmsRemoteCloses: '00:01' }, { phone: '0712 000 001', travelMinutes: 30 })).rejects.toThrow(/open from 00:00 to 00:01/);
  });

  it('refuses once the daily limit is reached', async () => {
    tickets.push(ticket('r1', 1, { source: 'REMOTE', status: 'DONE' }));
    await expect(remoteJoin({ ...clinic, qmsRemoteDailyLimit: 1 }, { phone: '0712 000 001', travelMinutes: 30 })).rejects.toThrow(/full for today/);
  });

  it('refuses a second open ticket for the same phone number', async () => {
    tickets.push(ticket('r1', 1, { source: 'REMOTE', qmsPhone: '+254712000001' }));
    await expect(remoteJoin(clinic, { phone: '0712 000 001', travelMinutes: 30 })).rejects.toThrow(/already has a ticket/);
  });

  it('refuses a travel time that is not one of the choices', async () => {
    await expect(remoteJoin(clinic, { phone: '0712 000 001', travelMinutes: 7 })).rejects.toThrow(/how long/);
  });
});
