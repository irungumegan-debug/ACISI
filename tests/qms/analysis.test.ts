/** ACISI QMS: the analysis admins ask for or get on a schedule, and patients adding more feedback. */
const sendSms = jest.fn(async (..._a: unknown[]) => 'sent');
const updateMany = jest.fn(async (_a: unknown) => ({ count: 1 }));
const feedbackUpdateMany = jest.fn(async (_a: unknown) => ({ count: 1 }));
let ticket: Record<string, unknown> = {};
jest.mock('../../src/db/prisma', () => ({
  prisma: {
    clinic: {
      findMany: jest.fn(async () => [{ id: 'c1', name: 'Hosp', qmsSummaryEvery: 'DAILY' }]),
      updateMany: (args: never) => updateMany(args),
    },
    staff: { findMany: jest.fn(async () => [{ phoneNumber: '+254700000001', email: null }]) },
    qmsTicket: { findUnique: jest.fn(async () => ticket) },
    qmsFeedback: { updateMany: (args: never) => feedbackUpdateMany(args) },
  },
}));
jest.mock('../../src/services/smsService', () => ({ sendSms: (...a: unknown[]) => sendSms(...a) }));
jest.mock('../../src/services/auditService', () => ({ recordAuditEvent: jest.fn() }));
jest.mock('../../src/qms/alertService', () => ({
  alertsForFeedback: jest.fn(),
  alertsForAddedFeedback: jest.fn(),
}));
jest.mock('../../src/qms/ticketService', () => ({
  availableStaffIds: jest.fn(async () => new Set()),
  peopleAhead: jest.fn(async () => 0),
  QmsError: class QmsError extends Error {
    constructor(
      message: string,
      public status = 400,
    ) {
      super(message);
    }
  },
}));
jest.mock('../../src/qms/reportService', () => {
  const actual = jest.requireActual('../../src/qms/reportService');
  return {
    ...actual,
    buildReport: jest.fn(async (_c: string, from: string, to: string) => report(from, to)),
  };
});

import { duePeriod, sendScheduledQmsSummaries, summaryEvery } from '../../src/qms/analysisService';
import { analysisText, periodWords, QmsReport, summaryText } from '../../src/qms/reportService';
import { addMoreFeedback } from '../../src/qms/publicService';
import { alertsForAddedFeedback } from '../../src/qms/alertService';

function report(from: string, to: string, extra: Partial<QmsReport> = {}): QmsReport {
  return {
    from,
    to,
    tickets: 40,
    finished: 35,
    noShows: 3,
    cancelled: 2,
    remote: null,
    feedbackCount: 20,
    feedbackRate: 57,
    avgRating: 4.2,
    previousAvgRating: 3.9,
    gotHelp: { answers: 20, yes: 16, partly: 3, no: 1 },
    nps: null,
    previousNps: null,
    topReasons: [],
    priorities: [
      {
        room: 'Lab',
        servicePointId: 'p',
        label: 'Time to get results',
        count: 6,
        share: 30,
        suggestion: 'Tell patients when results will be ready.',
        ratingWith: 2.5,
        ratingWithout: 4.4,
      },
    ],
    keepDoing: [],
    findings: ['A finding.'],
    busiest: null,
    byHour: [],
    points: [],
    ...extra,
  };
}

beforeEach(() => jest.clearAllMocks());

describe('QMS analysis periods', () => {
  it('names a day, a week, a month and other dates', () => {
    expect(periodWords('2026-12-13', '2026-12-13')).toEqual({
      heading: '13 Dec',
      previous: 'the day before',
    });
    expect(periodWords('2026-12-07', '2026-12-13')).toEqual({
      heading: 'Week of 7 Dec-13 Dec',
      previous: 'last week',
    });
    expect(periodWords('2026-11-01', '2026-11-30')).toEqual({
      heading: 'Nov 2026',
      previous: 'the month before',
    });
    expect(periodWords('2026-12-02', '2026-12-05').previous).toBe('the 4 days before');
  });

  it('keeps the weekly SMS wording', () => {
    expect(summaryText(report('2026-12-07', '2026-12-13'))).toContain(
      'Visit rating 4.2 (last week 3.9, up).',
    );
  });

  it('full analysis has advice and findings but never comments', () => {
    const text = analysisText(report('2026-12-01', '2026-12-10'), 'Hosp');
    expect(text).toContain('WORK ON FIRST');
    expect(text).toContain('Tell patients when results will be ready.');
    expect(text).toContain('A finding.');
    expect(text).toContain('comments are not in this email');
  });

  it('works out what is due today for each schedule', () => {
    expect(duePeriod('DAILY', '2026-12-14')).toEqual({
      from: '2026-12-13',
      to: '2026-12-13',
      key: '2026-12-13',
    });
    expect(duePeriod('WEEKLY', '2026-12-14')).toEqual({
      from: '2026-12-07',
      to: '2026-12-13',
      key: '2026-12-07',
    });
    expect(duePeriod('WEEKLY', '2026-12-15')).toBeNull();
    expect(duePeriod('MONTHLY', '2027-01-01')).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
      key: '2026-12',
    });
    expect(duePeriod('MONTHLY', '2026-12-14')).toBeNull();
    expect(duePeriod('OFF', '2026-12-14')).toBeNull();
    expect(summaryEvery('nonsense')).toBe('WEEKLY');
  });

  it('sends the daily analysis once, from 07:00 Kenya time', async () => {
    expect(await sendScheduledQmsSummaries(new Date('2026-12-14T03:00:00Z'))).toEqual({ sent: 0 }); // 06:00 in Kenya
    expect(sendSms).not.toHaveBeenCalled();
    expect(await sendScheduledQmsSummaries(new Date('2026-12-14T05:00:00Z'))).toEqual({ sent: 1 });
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { qmsDailySentFor: '2026-12-13' } }),
    );
    expect(sendSms).toHaveBeenCalledWith(
      '+254700000001',
      expect.stringContaining('ACISI QMS, Hosp. 13 Dec: 40 patients'),
      'QMS_DAILY_SUMMARY',
    );
    updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await sendScheduledQmsSummaries(new Date('2026-12-14T06:00:00Z'))).toEqual({ sent: 0 });
  });
});

describe('QMS: adding more feedback', () => {
  const base = {
    id: 't1',
    clinicId: 'c1',
    status: 'DONE',
    closedAt: new Date(),
    clinic: { name: 'Hosp', qmsEnabled: true },
    servicePoint: { name: 'Doctor' },
  };

  it('adds once to sent feedback and checks it for warning words', async () => {
    ticket = { ...base, feedback: { id: 'f1', moreAddedAt: null } };
    await addMoreFeedback('abcd2345', '  The lab was rude to me  ');
    expect(feedbackUpdateMany).toHaveBeenCalledWith({
      where: { id: 'f1', moreAddedAt: null },
      data: { qmsMoreComment: 'The lab was rude to me', moreAddedAt: expect.any(Date) },
    });
    expect(alertsForAddedFeedback).toHaveBeenCalledWith({
      clinicId: 'c1',
      ticketId: 't1',
      text: 'The lab was rude to me',
    });
  });

  it('refuses before feedback, a second time, after the feedback days, and empty text', async () => {
    ticket = { ...base, feedback: null };
    await expect(addMoreFeedback('abcd2345', 'x')).rejects.toThrow('send your feedback first');
    ticket = { ...base, feedback: { id: 'f1', moreAddedAt: new Date() } };
    await expect(addMoreFeedback('abcd2345', 'x')).rejects.toThrow('already received');
    ticket = {
      ...base,
      closedAt: new Date(Date.now() - 8 * 86400000),
      feedback: { id: 'f1', moreAddedAt: null },
    };
    await expect(addMoreFeedback('abcd2345', 'x')).rejects.toThrow('Feedback closes');
    ticket = { ...base, feedback: { id: 'f1', moreAddedAt: null } };
    await expect(addMoreFeedback('abcd2345', '   ')).rejects.toThrow('Write what you would like to add');
    expect(feedbackUpdateMany).not.toHaveBeenCalled();
  });
});
