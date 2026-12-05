/** ACISI QMS: what a patient's feedback answer is allowed to contain. */
const create = jest.fn(async ({ data }: { data: { rating: number } }) => ({ id: 'f1', ...data }));
jest.mock('../../src/db/prisma', () => ({
  prisma: {
    qmsTicket: {
      findUnique: jest.fn(async () => ({
        id: 't1',
        clinicId: 'c1',
        status: 'DONE',
        closedAt: new Date(),
        feedback: null,
        clinic: { name: 'Hosp', qmsEnabled: true },
        servicePoint: { name: 'Doctor' },
      })),
    },
    qmsTicketStep: {
      findMany: jest.fn(async () => [
        { servicePointId: 'p-doc', servicePoint: { id: 'p-doc', name: 'Doctor', kind: 'DOCTOR' } },
        { servicePointId: 'p-lab', servicePoint: { id: 'p-lab', name: 'Lab', kind: 'LAB' } },
        { servicePointId: 'p-doc', servicePoint: { id: 'p-doc', name: 'Doctor', kind: 'DOCTOR' } },
      ]),
    },
    qmsFeedback: { create: (args: never) => create(args) },
  },
}));
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/qms/alertService', () => ({ alertsForFeedback: jest.fn() }));
jest.mock('../../src/qms/ticketService', () => ({
  availableStaffIds: jest.fn(async () => new Set()),
  peopleAhead: jest.fn(async () => 0),
  QmsError: class QmsError extends Error {
    constructor(message: string, public status = 400) {
      super(message);
    }
  },
}));

import { alertsForFeedback } from '../../src/qms/alertService';
import { publicTicketView, submitFeedback } from '../../src/qms/publicService';

beforeEach(() => jest.clearAllMocks());

describe('QMS feedback', () => {
  it('asks about each room the patient was seen in, once, with that room type’s questions', async () => {
    const view = await publicTicketView('abcd2345');
    expect(view!.feedback.rooms.map((r) => r.name)).toEqual(['Doctor', 'Lab']);
    expect(view!.feedback.rooms[0]!.aspects.map((a) => a.key)).toEqual(['WAIT', 'LISTENED', 'EXPLAINED', 'TIME_GIVEN', 'RESPECT', 'PRIVACY']);
    expect(view!.feedback.rooms[1]!.aspects.map((a) => a.key)).toContain('RESULTS_TIME');
  });

  it('keeps only rooms of this visit and aspects of that room; a complaint wins over praise', async () => {
    await submitFeedback('abcd2345', {
      rating: 4,
      gotHelp: 'PARTLY',
      recommend: 8,
      rooms: [
        { servicePointId: 'p-doc', rating: 5, praise: ['LISTENED', 'EXPLAINED', 'BILL_CLEAR'], issues: ['EXPLAINED'] },
        { servicePointId: 'p-lab', rating: 2, issues: ['RESULTS_TIME'] },
        { servicePointId: 'p-other-clinic', rating: 1, issues: ['WAIT'] },
        { servicePointId: 'p-doc', rating: 1 },
      ],
    });
    const data = create.mock.calls[0]![0].data as unknown as { gotHelp: string; recommend: number; rooms: { create: unknown[] } };
    expect(data).toMatchObject({ gotHelp: 'PARTLY', recommend: 8 });
    expect(data.rooms.create).toEqual([
      { clinicId: 'c1', servicePointId: 'p-doc', rating: 5, praise: ['LISTENED'], issues: ['EXPLAINED'] },
      { clinicId: 'c1', servicePointId: 'p-lab', rating: 2, praise: [], issues: ['RESULTS_TIME'] },
    ]);
    expect(alertsForFeedback).toHaveBeenCalledWith(expect.objectContaining({ rooms: expect.arrayContaining([expect.objectContaining({ name: 'Lab', rating: 2 })]) }));
  });

  it('drops answers outside the allowed values', async () => {
    await submitFeedback('abcd2345', { rating: 3, gotHelp: 'MAYBE', recommend: 11 });
    expect(create.mock.calls[0]![0].data).toMatchObject({ gotHelp: null, recommend: null });
  });
});
