/** ACISI QMS: one ticket follows each ACISI visit (start, room to room, end), and the doctor's Call next. */
/* eslint-disable @typescript-eslint/no-explicit-any -- small stand-ins for the database */
const db = {
  clinic: { qmsEnabled: true, qmsOnly: false, isActive: true } as any,
  visit: null as any,
  ticket: null as any,
  tickets: [] as any[],
  points: [
    { id: 'p-doc', name: 'Doctor', kind: 'DOCTOR' },
    { id: 'p-lab', name: 'Lab', kind: 'LAB' },
    { id: 'p-pharm', name: 'Pharmacy', kind: 'PHARMACY' },
    { id: 'p-cash', name: 'Cashier', kind: 'CASHIER' },
  ] as any[],
};

jest.mock('../../src/db/prisma', () => ({
  prisma: {
    clinic: { findUnique: jest.fn(async () => db.clinic) },
    encounter: { findUnique: jest.fn(async () => db.visit), updateMany: jest.fn(async () => ({ count: 1 })) },
    qmsTicket: {
      findUnique: jest.fn(async () => db.ticket),
      findUniqueOrThrow: jest.fn(async () => db.ticket),
      findFirst: jest.fn(async () => db.ticket),
      findMany: jest.fn(async () => db.tickets),
      update: jest.fn(),
    },
    qmsServicePoint: {
      findFirst: jest.fn(async ({ where }: any) => db.points.find((p) => p.kind === where.kind) ?? null),
    },
    qmsDesk: { findUnique: jest.fn() },
    staff: { findUnique: jest.fn(async () => ({ name: 'Dr Achieng' })) },
  },
}));
jest.mock('../../src/qms/ticketService', () => ({
  callTicket: jest.fn(),
  closeCancelled: jest.fn(),
  createTicket: jest.fn(),
  endVisit: jest.fn(),
  entryPoint: jest.fn(async () => ({ id: 'p-first', name: 'Registration' })),
  isOnTheWay: (t: any) => t.source === 'REMOTE' && !t.arrivedAt,
  markArrived: jest.fn(),
  noShow: jest.fn(),
  QmsError: class QmsError extends Error {
    constructor(
      message: string,
      public status = 400,
    ) {
      super(message);
    }
  },
  sendOn: jest.fn(),
  setDesk: jest.fn(),
}));

import { prisma } from '../../src/db/prisma';
import {
  callTicket,
  closeCancelled,
  createTicket,
  endVisit,
  markArrived,
  noShow,
  sendOn,
} from '../../src/qms/ticketService';
import {
  callVisitTicket,
  nextVisitToCall,
  stopForVisit,
  syncVisitTicket,
  visitNotHere,
} from '../../src/qms/visitTicket';

const visit = (over: Record<string, any> = {}) => ({
  id: 'enc-1',
  clinicId: 'c1',
  status: 'WAITING',
  patient: { phoneNumber: '+254712345678', smsOptOut: false, deletedAt: null },
  checkIn: { source: 'WALK_IN', ussdSessionId: 'WALKIN-1', status: 'NO_FEE' },
  pharmacyOrder: null,
  ...over,
});
const ticket = (over: Record<string, any> = {}) => ({
  id: 't1',
  clinicId: 'c1',
  number: 7,
  status: 'WAITING',
  servicePointId: 'p-doc',
  source: 'DESK',
  arrivedAt: null,
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  db.clinic = { qmsEnabled: true, qmsOnly: false, isActive: true };
  db.visit = visit();
  db.ticket = null;
  db.tickets = [];
  db.points = db.points.filter((p) => p.id !== 'p-lab').concat({ id: 'p-lab', name: 'Lab', kind: 'LAB' });
});

describe('where the visit is', () => {
  it.each([
    ['WAITING', false, { room: 'DOCTOR' }],
    ['IN_CONSULTATION', false, { room: 'DOCTOR' }],
    ['AWAITING_LAB', false, { room: 'LAB' }],
    ['READY_FOR_CHECKOUT', false, { room: 'CASHIER' }],
    ['READY_FOR_CHECKOUT', true, { room: 'PHARMACY' }],
    ['DONE', true, { room: 'PHARMACY' }],
    ['DONE', false, { end: 'DONE' }],
  ])('%s (pharmacy waiting: %s)', (status, pharmacySent, stop) => {
    expect(stopForVisit({ status: status as never, pharmacySent })).toEqual(stop);
  });
});

describe('the visit starts', () => {
  it('a walk-in gets a ticket for the doctor, texted to their phone', async () => {
    await syncVisitTicket('enc-1');
    expect(createTicket).toHaveBeenCalledWith({
      clinicId: 'c1',
      servicePointId: 'p-doc',
      source: 'DESK',
      phone: '+254712345678',
      travelMinutes: undefined,
      encounterId: 'enc-1',
    });
  });

  it('a check-in from the portal is on the way (called only once arrived), with "leave now" 30 minutes ahead', async () => {
    db.visit = visit({ checkIn: { source: 'REMOTE', ussdSessionId: 'WEB-1', status: 'NO_FEE' } });
    await syncVisitTicket('enc-1');
    expect(createTicket).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'REMOTE', travelMinutes: 30 }),
    );
  });

  it('staff checking in a booked patient: at the clinic already', async () => {
    db.visit = visit({ checkIn: { source: 'REMOTE', ussdSessionId: 'STAFF-1', status: 'NO_FEE' } });
    await syncVisitTicket('enc-1');
    expect(createTicket).toHaveBeenCalledWith(expect.objectContaining({ source: 'DESK' }));
  });

  it('"does not want SMS": a ticket, but no phone number on it', async () => {
    db.visit = visit({ patient: { phoneNumber: '+254712345678', smsOptOut: true, deletedAt: null } });
    await syncVisitTicket('enc-1');
    expect(createTicket).toHaveBeenCalledWith(expect.objectContaining({ phone: null }));
  });

  it('no ticket when the queue is off, or for a queue-only client', async () => {
    db.clinic = { qmsEnabled: false, qmsOnly: false, isActive: true };
    await syncVisitTicket('enc-1');
    db.clinic = { qmsEnabled: true, qmsOnly: true, isActive: true };
    await syncVisitTicket('enc-1');
    expect(createTicket).not.toHaveBeenCalled();
  });

  it('never throws into the clinical work', async () => {
    (createTicket as jest.Mock).mockRejectedValueOnce(new Error('db down'));
    await expect(syncVisitTicket('enc-1')).resolves.toBeUndefined();
  });
});

describe('the same ticket moves on', () => {
  it('lab tests requested: to the lab line', async () => {
    db.ticket = ticket();
    db.visit = visit({ status: 'AWAITING_LAB' });
    await syncVisitTicket('enc-1');
    expect(sendOn).toHaveBeenCalledWith(db.ticket, 'p-lab');
  });

  it('results signed: back to the doctor; consultation signed: to the cashier', async () => {
    db.ticket = ticket({ servicePointId: 'p-lab' });
    await syncVisitTicket('enc-1');
    expect(sendOn).toHaveBeenLastCalledWith(db.ticket, 'p-doc');
    db.ticket = ticket();
    db.visit = visit({ status: 'READY_FOR_CHECKOUT' });
    await syncVisitTicket('enc-1');
    expect(sendOn).toHaveBeenLastCalledWith(db.ticket, 'p-cash');
  });

  it('already in the right line: nothing changes (no extra SMS)', async () => {
    db.ticket = ticket({ status: 'CALLED' });
    await syncVisitTicket('enc-1');
    expect(sendOn).not.toHaveBeenCalled();
  });

  it('a patient from home who was seen and sent on has arrived', async () => {
    db.ticket = ticket({ source: 'REMOTE' });
    db.visit = visit({ status: 'AWAITING_LAB' });
    await syncVisitTicket('enc-1');
    expect(markArrived).toHaveBeenCalledWith('c1', 't1');
    expect(sendOn).toHaveBeenCalled();
  });

  it('a clinic with no lab line: the ticket waits where it is', async () => {
    db.points = db.points.filter((p) => p.kind !== 'LAB');
    db.ticket = ticket();
    db.visit = visit({ status: 'AWAITING_LAB' });
    await syncVisitTicket('enc-1');
    expect(sendOn).not.toHaveBeenCalled();
  });

  it('checked out: done (feedback SMS), unless the medicines are still at the pharmacy', async () => {
    db.ticket = ticket({ servicePointId: 'p-cash' });
    db.visit = visit({ status: 'DONE', pharmacyOrder: { status: 'SENT' } });
    await syncVisitTicket('enc-1');
    expect(sendOn).toHaveBeenCalledWith(db.ticket, 'p-pharm');
    expect(endVisit).not.toHaveBeenCalled();

    db.visit = visit({ status: 'DONE', pharmacyOrder: { status: 'DISPENSED' } });
    await syncVisitTicket('enc-1');
    expect(endVisit).toHaveBeenCalledWith(db.ticket);
  });

  it('the visit is gone or cancelled: the ticket is cancelled, no feedback SMS', async () => {
    db.ticket = ticket();
    db.visit = visit({ patient: { phoneNumber: '+254712345678', smsOptOut: false, deletedAt: new Date() } });
    await syncVisitTicket('enc-1');
    db.visit = null;
    await syncVisitTicket('enc-1');
    expect(closeCancelled).toHaveBeenCalledTimes(2);
    expect(endVisit).not.toHaveBeenCalled();
  });

  it('a closed ticket is left alone', async () => {
    db.ticket = ticket({ status: 'DONE' });
    db.visit = visit({ status: 'AWAITING_LAB' });
    await syncVisitTicket('enc-1');
    expect(sendOn).not.toHaveBeenCalled();
  });
});

describe('calling the patient in', () => {
  it('only from the room the ticket is waiting for, named after the staff member if no desk', async () => {
    db.ticket = ticket();
    await callVisitTicket('enc-1', 'staff-1', 'LAB', 'the Lab');
    expect(callTicket).not.toHaveBeenCalled();
    await callVisitTicket('enc-1', 'staff-1', 'DOCTOR');
    expect(callTicket).toHaveBeenCalledWith('staff-1', 'c1', 't1', 'Dr Achieng');
  });

  it('not again when this staff member already called them', async () => {
    db.ticket = ticket({ status: 'CALLED', calledByStaffId: 'staff-1' });
    await callVisitTicket('enc-1', 'staff-1', 'DOCTOR');
    expect(callTicket).not.toHaveBeenCalled();
  });

  it('Call next skips patients on the way and "Not here", priority first', async () => {
    db.tickets = [
      { encounterId: 'a', number: 1, status: 'WAITING', source: 'REMOTE', arrivedAt: null, priority: false },
      { encounterId: 'b', number: 2, status: 'NO_SHOW', source: 'DESK', arrivedAt: null, priority: false },
      { encounterId: 'c', number: 3, status: 'WAITING', source: 'DESK', arrivedAt: null, priority: false },
      { encounterId: 'd', number: 4, status: 'WAITING', source: 'DESK', arrivedAt: null, priority: true },
    ];
    const queue = ['a', 'b', 'c', 'd', 'e'].map((encounterId) => ({
      encounterId,
      status: 'WAITING' as const,
    }));
    expect(await nextVisitToCall(queue)).toEqual({ encounterId: 'd', onTheWay: 1, notHere: 1 });
    db.tickets = db.tickets.slice(0, 2);
    expect((await nextVisitToCall(queue.slice(0, 2))).encounterId).toBeNull();
  });

  it('Not here: no-show for the ticket, the visit waits again', async () => {
    db.ticket = ticket({ status: 'CALLED' });
    expect(await visitNotHere('enc-1', 'c1', 'staff-1')).toBe(true);
    expect(noShow).toHaveBeenCalledWith('staff-1', 'c1', 't1');
    expect(prisma.encounter.updateMany).toHaveBeenCalledWith({
      where: { id: 'enc-1', clinicId: 'c1', status: 'IN_CONSULTATION' },
      data: { status: 'WAITING' },
    });
    db.ticket = null;
    expect(await visitNotHere('enc-1', 'c1', 'staff-1')).toBe(false);
  });
});
