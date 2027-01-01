/** ACISI QMS "Bring back": a returning no-show goes after the next 2 patients, not to the front. */
jest.mock('../../src/db/prisma', () => ({ prisma: {} }));
jest.mock('../../src/services/smsService', () => ({ sendSms: jest.fn() }));

import { bringBackPlace } from '../../src/qms/ticketService';

const now = new Date('2026-12-29T09:00:00Z');
const at = (min: number) => new Date(now.getTime() - min * 60000);
const t = (min: number, extra: { priority?: boolean; remoteOnTheWay?: boolean } = {}) => ({
  priority: extra.priority ?? false,
  joinedLineAt: at(min),
  source: extra.remoteOnTheWay ? 'REMOTE' : 'DESK',
  arrivedAt: null,
});

/** The returning ticket's position (0 = called next) in the line as callNext orders it, skipping the patients on the way. */
function positionOf(line: ReturnType<typeof t>[], place: { priority: boolean; joinedLineAt: Date }): number {
  const all = [...line.map((x) => ({ ...x, me: false })), { ...place, source: 'DESK', arrivedAt: null, me: true }];
  all.sort((a, b) => Number(b.priority) - Number(a.priority) || a.joinedLineAt.getTime() - b.joinedLineAt.getTime());
  return all.filter((x) => x.me || !(x.source === 'REMOTE' && !x.arrivedAt)).findIndex((x) => x.me);
}

describe('bringBackPlace', () => {
  it('puts the patient after the next 2 waiting patients', () => {
    const line = [t(30), t(20), t(10), t(5)];
    const place = bringBackPlace(line, false, now);
    expect(place.priority).toBe(false);
    expect(positionOf(line, place)).toBe(2);
    expect(place.joinedLineAt.getTime()).toBeGreaterThan(at(20).getTime());
    expect(place.joinedLineAt.getTime()).toBeLessThan(at(10).getTime());
  });

  it('goes to the end of the line when fewer than 2 are waiting', () => {
    expect(bringBackPlace([t(10)], false, now)).toEqual({ priority: false, joinedLineAt: now });
    expect(bringBackPlace([], false, now)).toEqual({ priority: false, joinedLineAt: now });
    const two = [t(10), t(5)];
    expect(positionOf(two, bringBackPlace(two, false, now))).toBe(2);
  });

  it('does not count patients still on their way from home', () => {
    const line = [t(40, { remoteOnTheWay: true }), t(30), t(25, { remoteOnTheWay: true }), t(20), t(10)];
    const place = bringBackPlace(line, false, now);
    expect(positionOf(line, place)).toBe(2);
    expect(place.joinedLineAt.getTime()).toBeLessThan(at(10).getTime());
  });

  it('a non-priority patient stays behind priority patients', () => {
    const line = [t(30, { priority: true }), t(20, { priority: true }), t(25, { priority: true }), t(10)];
    const place = bringBackPlace(line, false, now);
    expect(place.priority).toBe(false);
    expect(positionOf(line, place)).toBe(3);
  });

  it('a priority patient keeps priority and goes after the next 2 priority patients', () => {
    const line = [t(30, { priority: true }), t(20, { priority: true }), t(15, { priority: true }), t(50)];
    const place = bringBackPlace(line, true, now);
    expect(place.priority).toBe(true);
    expect(positionOf(line, place)).toBe(2);
  });

  it('a priority patient with one priority patient waiting goes after them, ahead of the rest', () => {
    const line = [t(30, { priority: true }), t(50), t(40)];
    const place = bringBackPlace(line, true, now);
    expect(positionOf(line, place)).toBe(1);
  });
});
