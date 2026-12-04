/** ACISI QMS fixed rules: feedback analysis, warning words, SMS wording. */
jest.mock('../../src/db/prisma', () => ({ prisma: {} }));
jest.mock('../../src/services/smsService', () => ({ sendSms: jest.fn() }));

import { explainRatings, mondayOf } from '../../src/qms/reportService';
import { warningWordsIn } from '../../src/qms/alertService';
import { callSms, feedbackSms, ticketLabel, ticketSms } from '../../src/qms/smsText';

const band = (label: string, answers: number, avgRating: number | null) => ({ label, answers, avgRating });

describe('explainRatings', () => {
  it('names the wait where ratings fall', () => {
    const f = explainRatings('Triage', [band('0-15 min', 12, 4.5), band('15-30 min', 10, 4.0), band('30-60 min', 11, 2.8), band('60+ min', 3, 1.5)], []);
    expect(f[0]).toMatch(/Triage ratings fall below 3.5 once the wait passes 30 minutes/);
  });

  it('says the wait is not the reason when every group is low', () => {
    const f = explainRatings('Doctor', [band('0-15 min', 10, 2.9), band('15-30 min', 10, 3.0)], []);
    expect(f[0]).toMatch(/whatever the wait/);
  });

  it('names the most common reason among low ratings', () => {
    const rated = Array.from({ length: 10 }, (_, i) => ({ hour: 9, rating: 1, tags: i < 7 ? ['STAFF_ATTITUDE'] : ['PAYMENT'] }));
    const f = explainRatings('Cashier', [], rated);
    expect(f.join(' ')).toMatch(/70% of low ratings .* mention staff attitude/);
  });

  it('makes no claim from a handful of answers', () => {
    const f = explainRatings('Lab', [band('0-15 min', 2, 1)], [{ hour: 9, rating: 1, tags: [] }]);
    expect(f).toEqual(['Not enough feedback yet for Lab (1 so far; statements need 10 per group).']);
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
