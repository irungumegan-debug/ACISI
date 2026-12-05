/** ACISI QMS fixed rules: feedback analysis, warning words, SMS wording. */
jest.mock('../../src/db/prisma', () => ({ prisma: {} }));
jest.mock('../../src/services/smsService', () => ({ sendSms: jest.fn() }));

import { analyseRoom, mondayOf, npsOf, RoomAnswer } from '../../src/qms/reportService';
import { warningWordsIn } from '../../src/qms/alertService';
import { callSms, feedbackSms, ticketLabel, ticketSms } from '../../src/qms/smsText';
import { guessRoomType } from '../../src/qms/constants';

const ans = (rating: number, extra: Partial<RoomAnswer> = {}): RoomAnswer => ({ rating, praise: [], issues: [], wait: null, service: null, hour: null, ...extra });
const many = (n: number, make: (i: number) => RoomAnswer) => Array.from({ length: n }, (_, i) => make(i));

describe('analyseRoom', () => {
  it('names the wait where a room’s own ratings fall', () => {
    const answers = [...many(12, () => ans(5, { wait: 5 })), ...many(10, () => ans(4, { wait: 20 })), ...many(11, () => ans(2, { wait: 45 }))];
    const r = analyseRoom({ name: 'Triage', kind: 'TRIAGE', answers });
    expect(r.findings.join(' ')).toMatch(/Triage ratings fall below 3.5 once the wait passes 30 minutes/);
  });

  it('says the wait is not the reason when every wait group is low', () => {
    const answers = [...many(10, () => ans(3, { wait: 5 })), ...many(10, () => ans(2, { wait: 20 }))];
    expect(analyseRoom({ name: 'Doctor', kind: 'DOCTOR', answers }).findings.join(' ')).toMatch(/whatever the wait/);
  });

  it('counts praise and complaints per aspect, and names strengths and things to work on', () => {
    const answers = [
      ...many(8, () => ans(2, { issues: ['EXPLAINED'] })),
      ...many(12, () => ans(5, { praise: ['LISTENED', 'RESPECT'] })),
    ];
    const r = analyseRoom({ name: 'Doctor', kind: 'DOCTOR', answers });
    expect(r.aspects.find((a) => a.key === 'EXPLAINED')).toMatchObject({ praised: 0, complained: 8 });
    expect(r.strengths.map((s) => s.key)).toEqual(['LISTENED', 'RESPECT']);
    expect(r.toImprove[0]).toMatchObject({ key: 'EXPLAINED', count: 8, share: 40, ratingWith: 2, ratingWithout: 5 });
    expect(r.toImprove[0]!.suggestion).toMatch(/simple words/);
    expect(r.findings.join(' ')).toMatch(/When patients mention clear explanation at Doctor, they rate it 2 instead of 5/);
    expect(r.distribution).toEqual([0, 8, 0, 0, 12]);
    expect(r).toMatchObject({ lowShare: 40, topShare: 60, avgRating: 3.8 });
  });

  it('ranks what to work on by how much it pulls the rating down, not only how often', () => {
    const answers = [
      ...many(6, () => ans(1, { issues: ['PRIVACY'] })),
      ...many(8, () => ans(4, { issues: ['WAIT'] })),
      ...many(10, () => ans(5)),
    ];
    const r = analyseRoom({ name: 'Doctor', kind: 'DOCTOR', answers });
    expect(r.toImprove.map((t) => t.key)).toEqual(['PRIVACY', 'WAIT']);
  });

  it('compares ratings by time with staff', () => {
    const answers = [...many(10, () => ans(2, { service: 3 })), ...many(10, () => ans(5, { service: 15 }))];
    expect(analyseRoom({ name: 'Doctor', kind: 'DOCTOR', answers }).findings.join(' ')).toMatch(/spent under 5 min at Doctor rate it 2; 10-20 min: 5/);
  });

  it('reports a trend against the period before', () => {
    const r = analyseRoom({ name: 'Lab', kind: 'LAB', answers: many(10, () => ans(4)), previous: { answers: 12, avgRating: 3.2 } });
    expect(r.findings[0]).toBe('Lab is up from 3.2 to 4 compared with the period before.');
  });

  it('makes no claim from a handful of answers', () => {
    const r = analyseRoom({ name: 'Lab', kind: 'LAB', answers: [ans(1, { issues: ['WAIT'], wait: 70 })] });
    expect(r.findings).toEqual(['Not enough feedback yet for Lab (1 so far; statements need 10).']);
    expect(r.strengths).toEqual([]);
    expect(r.toImprove).toEqual([]);
  });
});

describe('npsOf', () => {
  it('is % promoters (9-10) minus % detractors (0-6)', () => {
    expect(npsOf([10, 9, 9, 8, 7, 6, 3, 10, 10, 2])).toEqual({ answers: 10, promoters: 5, passives: 2, detractors: 3, score: 20 });
    expect(npsOf([])).toBeNull();
  });
});

describe('guessRoomType', () => {
  it('guesses the room type from the name', () => {
    expect(guessRoomType('Registration')).toBe('RECEPTION');
    expect(guessRoomType('Consultation room 2')).toBe('DOCTOR');
    expect(guessRoomType('Laboratory')).toBe('LAB');
    expect(guessRoomType('Cashier')).toBe('CASHIER');
    expect(guessRoomType('X-ray')).toBe('OTHER');
  });
});

describe('warningWordsIn', () => {
  it('finds whole warning words in English and Kiswahili, ignoring case and punctuation', () => {
    expect(warningWordsIn('The nurse was RUDE!')).toContain('rude');
    expect(warningWordsIn(null)).toEqual([]);
    expect(warningWordsIn('Prudent and quick service')).toEqual([]);
  });
});

describe('SMS text', () => {
  it('pads ticket numbers and keeps the link short', () => {
    expect(ticketLabel(7)).toBe('007');
    expect(ticketSms({ clinicName: 'Hosp', number: 47, pointName: 'Triage', peopleAhead: 0, publicCode: 'abcd2345' })).toBe(
      'Hosp: Your ticket is 047 for Triage. You are next. We will text you when it is your turn. Live: acisi.co.ke/q/abcd2345',
    );
    expect(callSms({ clinicName: 'Hosp', number: 3, deskLabel: 'Room 2', reminder: true })).toBe('Hosp: Reminder: ticket 003, please go to Room 2 now.');
    expect(feedbackSms({ clinicName: 'Hosp', publicCode: 'x1y2z3w4' })).toMatch(/acisi\.co\.ke\/q\/x1y2z3w4$/);
  });
});

describe('mondayOf', () => {
  it('gives the Monday of the week', () => {
    expect(mondayOf('2026-12-04')).toBe('2026-11-30');
    expect(mondayOf('2026-11-30')).toBe('2026-11-30');
    expect(mondayOf('2026-12-06')).toBe('2026-11-30');
  });
});
