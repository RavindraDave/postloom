import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  carryOnTime,
  checkScheduleTime,
  classifyDue,
  daysToSend,
  isLocalDateTime,
  isTimeZone,
  SCHEDULE_FURTHEST_DAYS,
  SCHEDULE_LATE_WINDOW_MS,
  toInstant,
  toLocalDateTime,
  toLocalTime,
  type LocalDateTime,
} from './time';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const utc = (text: string) => Date.parse(text);
const at = (year: number, month: number, day: number, hour: number, minute = 0): LocalDateTime => ({
  year,
  month,
  day,
  hour,
  minute,
});

/**
 * Zones with summer time in the north and the south, a half-hour change
 * (Lord Howe), changes at midnight (Santiago), and zones with none.
 */
const ZONES = [
  'Europe/London',
  'America/New_York',
  'Australia/Sydney',
  'Australia/Lord_Howe',
  'America/Santiago',
  'Asia/Kolkata',
  'UTC',
];
const zone = fc.constantFrom(...ZONES);
/** Any minute of 2024-2029: every change of the clocks in those years, both ways, in every zone. */
const minuteInstant = fc
  .integer({ min: utc('2024-01-01T00:00Z') / MINUTE, max: utc('2029-12-31T00:00Z') / MINUTE })
  .map((minutes) => minutes * MINUTE);
const localDateTime = fc.record({
  year: fc.integer({ min: 2024, max: 2029 }),
  month: fc.integer({ min: 1, max: 12 }),
  day: fc.integer({ min: 1, max: 28 }),
  hour: fc.integer({ min: 0, max: 23 }),
  minute: fc.integer({ min: 0, max: 59 }),
});
const RUNS = { numRuns: 2000 };

/** The moments the clocks change in a year, found by walking the year (not by the code under test). */
function clockChanges(zoneName: string, year: number) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: zoneName,
    timeZoneName: 'longOffset',
  });
  const offsetAt = (ms: number) => {
    const name = format.formatToParts(ms).find((part) => part.type === 'timeZoneName')?.value ?? '';
    const match = /GMT(?:([+-])(\d\d):(\d\d))?/.exec(name);
    if (!match?.[1]) return 0;
    return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * HOUR + Number(match[3]) * MINUTE);
  };
  const changes: { at: number; before: number; after: number }[] = [];
  let previous = offsetAt(Date.UTC(year, 0, 1));
  for (let ms = Date.UTC(year, 0, 1); ms < Date.UTC(year + 1, 0, 1); ms += 30 * MINUTE) {
    const offset = offsetAt(ms);
    if (offset !== previous) changes.push({ at: ms, before: previous, after: offset });
    previous = offset;
  }
  return changes;
}

describe('toInstant', () => {
  it('uses the summer-time rule of the day itself', () => {
    expect(toInstant(at(2027, 1, 15, 9), 'Europe/London')).toEqual({
      instantMs: utc('2027-01-15T09:00Z'),
      local: at(2027, 1, 15, 9),
      adjusted: 'none',
    });
    expect(toInstant(at(2027, 7, 15, 9), 'Europe/London')?.instantMs).toBe(
      utc('2027-07-15T08:00Z'),
    );
    expect(toInstant(at(2027, 7, 15, 9), 'Asia/Kolkata')?.instantMs).toBe(utc('2027-07-15T03:30Z'));
    expect(toInstant(at(2027, 1, 15, 9), 'America/New_York')?.instantMs).toBe(
      utc('2027-01-15T14:00Z'),
    );
  });

  it('moves a time the clocks skip to the next real minute', () => {
    // 28 March 2027: London goes from 00:59:59 UTC (00:59 GMT) straight to 02:00 BST.
    expect(toInstant(at(2027, 3, 28, 1, 30), 'Europe/London')).toEqual({
      instantMs: utc('2027-03-28T01:00Z'),
      local: at(2027, 3, 28, 2, 0),
      adjusted: 'skipped',
    });
    // 14 March 2027: New York skips 02:00-02:59.
    expect(toInstant(at(2027, 3, 14, 2, 0), 'America/New_York')).toEqual({
      instantMs: utc('2027-03-14T07:00Z'),
      local: at(2027, 3, 14, 3, 0),
      adjusted: 'skipped',
    });
    // 3 October 2027: Lord Howe skips only half an hour, 02:00-02:29.
    expect(toInstant(at(2027, 10, 3, 2, 10), 'Australia/Lord_Howe')).toEqual({
      instantMs: utc('2027-10-02T15:30Z'),
      local: at(2027, 10, 3, 2, 30),
      adjusted: 'skipped',
    });
  });

  it('uses the first of a time that happens twice', () => {
    // 31 October 2027: London has 01:00-01:59 twice; the first is still summer time.
    expect(toInstant(at(2027, 10, 31, 1, 30), 'Europe/London')).toEqual({
      instantMs: utc('2027-10-31T00:30Z'),
      local: at(2027, 10, 31, 1, 30),
      adjusted: 'repeated',
    });
    // 7 November 2027: New York has 01:00-01:59 twice.
    expect(toInstant(at(2027, 11, 7, 1, 0), 'America/New_York')).toEqual({
      instantMs: utc('2027-11-07T05:00Z'),
      local: at(2027, 11, 7, 1, 0),
      adjusted: 'repeated',
    });
    // 4 April 2027: Sydney has 02:00-02:59 twice.
    expect(toInstant(at(2027, 4, 4, 2, 15), 'Australia/Sydney')).toMatchObject({
      instantMs: utc('2027-04-03T15:15Z'),
      adjusted: 'repeated',
    });
  });

  it('refuses dates and zones that are not real', () => {
    expect(toInstant(at(2027, 2, 30, 9), 'UTC')).toBeNull();
    expect(toInstant(at(2027, 1, 1, 24), 'UTC')).toBeNull();
    expect(toInstant(at(2027, 1, 1, 9, 60), 'UTC')).toBeNull();
    expect(toInstant(at(2027, 1, 1.5, 9), 'UTC')).toBeNull();
    expect(toInstant(at(1969, 1, 1, 9), 'UTC')).toBeNull();
    expect(toInstant(at(2027, 1, 1, 9), 'Mars/Olympus')).toBeNull();
    expect(isLocalDateTime(at(2028, 2, 29, 0))).toBe(true);
    expect(isLocalDateTime(at(2027, 2, 29, 0))).toBe(false);
    expect(isTimeZone('Asia/Kolkata')).toBe(true);
    expect(isTimeZone('not a zone')).toBe(false);
  });

  it('gives back every real moment from what its clock shows (or the first of two)', () => {
    fc.assert(
      fc.property(minuteInstant, zone, (instant, zoneName) => {
        const found = toInstant(toLocalDateTime(instant, zoneName), zoneName);
        expect(found).not.toBeNull();
        if (found?.adjusted === 'none') {
          expect(found.instantMs).toBe(instant);
        } else {
          // A time that happens twice: the first one, with the same clock reading.
          expect(found?.adjusted).toBe('repeated');
          expect(found?.instantMs).toBeLessThanOrEqual(instant);
          expect(toLocalDateTime(found?.instantMs ?? 0, zoneName)).toEqual(
            toLocalDateTime(instant, zoneName),
          );
        }
      }),
      RUNS,
    );
  });

  it('always answers with a moment whose clock shows the answer, never earlier than asked', () => {
    fc.assert(
      fc.property(localDateTime, zone, (local, zoneName) => {
        const found = toInstant(local, zoneName);
        expect(found).not.toBeNull();
        if (!found) return;
        expect(toLocalDateTime(found.instantMs, zoneName)).toEqual(found.local);
        if (found.adjusted === 'skipped') {
          // The minute before the answer shows an earlier time than asked: nothing real was passed over.
          const asked = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
          const shown = (value: LocalDateTime) =>
            Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute);
          expect(shown(found.local)).toBeGreaterThan(asked);
          expect(shown(toLocalDateTime(found.instantMs - MINUTE, zoneName))).toBeLessThan(asked);
        } else {
          expect(found.local).toEqual(local);
        }
      }),
      RUNS,
    );
  });

  it('keeps times in order: a later clock time on one day is never an earlier moment', () => {
    fc.assert(
      fc.property(
        localDateTime,
        fc.integer({ min: 1, max: 600 }),
        zone,
        (local, minutes, zoneName) => {
          const first = toInstant(local, zoneName);
          const laterWall = new Date(
            Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute + minutes),
          );
          const second = toInstant(
            at(
              laterWall.getUTCFullYear(),
              laterWall.getUTCMonth() + 1,
              laterWall.getUTCDate(),
              laterWall.getUTCHours(),
              laterWall.getUTCMinutes(),
            ),
            zoneName,
          );
          // Equal only when both fall in a skipped stretch.
          expect(second?.instantMs).toBeGreaterThanOrEqual(first?.instantMs ?? Infinity);
        },
      ),
      RUNS,
    );
  });

  it.each(['Europe/London', 'America/New_York', 'Australia/Sydney', 'Australia/Lord_Howe'])(
    'handles every change of the clocks in %s, forwards and backwards',
    (zoneName) => {
      const seen = { forward: 0, back: 0 };
      for (const year of [2025, 2026, 2027, 2028]) {
        for (const change of clockChanges(zoneName, year)) {
          const jump = change.after - change.before;
          const lastBefore = toLocalDateTime(change.at - MINUTE, zoneName);
          const firstAfter = toLocalDateTime(change.at, zoneName);
          if (jump > 0) {
            seen.forward += 1;
            // Every skipped minute lands on the moment of the change.
            for (let minute = 1; minute < jump / MINUTE; minute += 7) {
              const wall = new Date(
                Date.UTC(
                  lastBefore.year,
                  lastBefore.month - 1,
                  lastBefore.day,
                  lastBefore.hour,
                  lastBefore.minute + minute,
                ),
              );
              const skipped = at(
                wall.getUTCFullYear(),
                wall.getUTCMonth() + 1,
                wall.getUTCDate(),
                wall.getUTCHours(),
                wall.getUTCMinutes(),
              );
              expect(toInstant(skipped, zoneName)).toEqual({
                instantMs: change.at,
                local: firstAfter,
                adjusted: 'skipped',
              });
            }
            expect(toInstant(lastBefore, zoneName)).toMatchObject({
              instantMs: change.at - MINUTE,
              adjusted: 'none',
            });
            expect(toInstant(firstAfter, zoneName)).toMatchObject({
              instantMs: change.at,
              adjusted: 'none',
            });
          } else {
            seen.back += 1;
            // The time shown just after the change was already shown once: the first is used.
            expect(toInstant(firstAfter, zoneName)).toEqual({
              instantMs: change.at + jump,
              local: firstAfter,
              adjusted: 'repeated',
            });
            // So was the time shown just before it, which comes round again afterwards.
            expect(toInstant(lastBefore, zoneName)).toMatchObject({
              instantMs: change.at - MINUTE,
              adjusted: 'repeated',
            });
          }
        }
      }
      expect(seen.forward).toBeGreaterThanOrEqual(4);
      expect(seen.back).toBeGreaterThanOrEqual(4);
    },
  );
});

describe('classifyDue', () => {
  const due = utc('2027-03-01T09:00Z');

  it('waits, starts within ten minutes, and is missed after that', () => {
    expect(SCHEDULE_LATE_WINDOW_MS).toBe(10 * MINUTE);
    expect(classifyDue(due - 1, due)).toBe('waiting');
    expect(classifyDue(due, due)).toBe('due');
    expect(classifyDue(due + 9 * MINUTE, due)).toBe('due');
    expect(classifyDue(due + 10 * MINUTE, due)).toBe('due');
    expect(classifyDue(due + 10 * MINUTE + 1, due)).toBe('missed');
    expect(classifyDue(due + 11 * MINUTE, due)).toBe('missed');
    expect(classifyDue(due + 30 * DAY, due)).toBe('missed');
  });

  it('waits again when the clock is moved back', () => {
    expect(classifyDue(due - 3 * HOUR, due)).toBe('waiting');
  });

  it('takes another late window when given one', () => {
    expect(classifyDue(due + MINUTE, due, 0)).toBe('missed');
    expect(classifyDue(due + HOUR, due, HOUR)).toBe('due');
  });

  it('is exactly one of the three, and only ever moves forward as time passes', () => {
    const order = { waiting: 0, due: 1, missed: 2 };
    fc.assert(
      fc.property(
        minuteInstant,
        fc.integer({ min: -2 * DAY, max: 2 * DAY }),
        fc.integer({ min: 0, max: DAY }),
        (scheduled, offset, later) => {
          const now = scheduled + offset;
          const first = classifyDue(now, scheduled);
          expect(order[classifyDue(now + later, scheduled)]).toBeGreaterThanOrEqual(order[first]);
          expect(first === 'waiting').toBe(offset < 0);
          expect(first === 'missed').toBe(offset > SCHEDULE_LATE_WINDOW_MS);
        },
      ),
      RUNS,
    );
  });
});

describe('checkScheduleTime', () => {
  const now = utc('2027-03-01T09:00Z');

  it('allows a moment to come, up to 30 days ahead', () => {
    expect(SCHEDULE_FURTHEST_DAYS).toBe(30);
    expect(checkScheduleTime(now, now + MINUTE)).toBe('ok');
    expect(checkScheduleTime(now, now + 30 * DAY)).toBe('ok');
    expect(checkScheduleTime(now, now + 30 * DAY + 1)).toBe('tooFar');
    expect(checkScheduleTime(now, now)).toBe('past');
    expect(checkScheduleTime(now, now - MINUTE)).toBe('past');
    expect(checkScheduleTime(now, Number.NaN)).toBe('past');
  });
});

describe('carryOnTime', () => {
  it('is the same time on the clock the next day', () => {
    // Started at 9:00 in Kolkata, reached the limit at 9:40.
    expect(carryOnTime(utc('2027-03-01T04:10Z'), { hour: 9, minute: 0 }, 'Asia/Kolkata')).toBe(
      utc('2027-03-02T03:30Z'),
    );
    // Reached the limit at once, at 9:00 exactly: not the same moment again.
    expect(carryOnTime(utc('2027-03-01T03:30Z'), { hour: 9, minute: 0 }, 'Asia/Kolkata')).toBe(
      utc('2027-03-02T03:30Z'),
    );
  });

  it('stays at the same time on the clock when summer time starts or ends in between', () => {
    // London, the night the clocks go forward (28 March 2027): 23 hours later, still 9:00.
    expect(carryOnTime(utc('2027-03-27T09:30Z'), { hour: 9, minute: 0 }, 'Europe/London')).toBe(
      utc('2027-03-28T08:00Z'),
    );
    // And the night they go back (31 October 2027): 25 hours later, still 9:00.
    expect(carryOnTime(utc('2027-10-30T08:30Z'), { hour: 9, minute: 0 }, 'Europe/London')).toBe(
      utc('2027-10-31T09:00Z'),
    );
  });

  it('started late in the evening and stopped after midnight: that evening', () => {
    // Started 23:00 in New York (winter), reached the limit at 00:30: 23:00 that same day.
    expect(carryOnTime(utc('2027-01-11T05:30Z'), { hour: 23, minute: 0 }, 'America/New_York')).toBe(
      utc('2027-01-12T04:00Z'),
    );
  });

  it('skips a time that falls on the UTC day already counted', () => {
    // Kolkata, 4:00 is 22:30 UTC the day before. Limit reached at 7:00 (01:30 UTC on the 2nd):
    // the next 4:00 is still the 2nd in UTC, where the count is used up, so it is the one after.
    expect(carryOnTime(utc('2027-03-02T01:30Z'), { hour: 4, minute: 0 }, 'Asia/Kolkata')).toBe(
      utc('2027-03-03T22:30Z'),
    );
  });

  it('refuses a time or zone that is not real', () => {
    expect(carryOnTime(0, { hour: 25, minute: 0 }, 'UTC')).toBeNull();
    expect(carryOnTime(0, { hour: 9, minute: 0 }, 'nowhere')).toBeNull();
  });

  it('is always later, on a later UTC day, within three days, at the time asked for', () => {
    fc.assert(
      fc.property(
        minuteInstant,
        fc.integer({ min: 0, max: 59_999 }),
        fc.integer({ min: 0, max: 23 }),
        fc.integer({ min: 0, max: 59 }),
        zone,
        (minuteStart, extra, hour, minute, zoneName) => {
          const after = minuteStart + extra;
          const next = carryOnTime(after, { hour, minute }, zoneName);
          expect(next).not.toBeNull();
          if (next === null) return;
          expect(next).toBeGreaterThan(after);
          expect(Math.floor(next / DAY)).toBeGreaterThan(Math.floor(after / DAY));
          expect(next - after).toBeLessThanOrEqual(3 * DAY);
          // The time asked for on that day (or, where the clocks skip it, the next real minute).
          expect(
            toInstant({ ...toLocalDateTime(next, zoneName), hour, minute }, zoneName)?.instantMs,
          ).toBe(next);
          // And no earlier day would have done.
          const dayBefore = toInstant(
            { ...toLocalDateTime(next - DAY, zoneName), hour, minute },
            zoneName,
          )?.instantMs;
          if (dayBefore !== undefined && dayBefore < next) {
            expect(
              dayBefore <= after || Math.floor(dayBefore / DAY) <= Math.floor(after / DAY),
            ).toBe(true);
          }
        },
      ),
      RUNS,
    );
  });
});

describe('unusual time zones', () => {
  it('finds a skipped time even when the clocks changed by part of a minute', () => {
    // Liberia went from 44 minutes 30 seconds behind UTC to UTC itself.
    const found = toInstant(at(1972, 1, 7, 0, 0), 'Africa/Monrovia');
    expect(found).toMatchObject({ adjusted: 'skipped' });
    expect(found?.instantMs).toBe(utc('1972-01-07T00:44:30Z'));
  });

  it('knows a zone however its letters are written, as often as it is asked', () => {
    const name = 'europe/london';
    for (let n = 0; n < 200; n += 1) {
      const zone = Array.from(name, (letter, i) =>
        (n >> (i % 8)) & 1 ? letter.toUpperCase() : letter,
      ).join('');
      expect(isTimeZone(zone)).toBe(true);
    }
    expect(toLocalTime(utc('2027-07-15T23:05Z'), 'Europe/London')).toEqual({ hour: 0, minute: 5 });
  });
});

describe('toLocalTime', () => {
  it('reads the time of day off a clock in the zone', () => {
    expect(toLocalTime(utc('2027-07-15T03:30:59Z'), 'Asia/Kolkata')).toEqual({
      hour: 9,
      minute: 0,
    });
    expect(toLocalTime(utc('2027-07-15T23:05Z'), 'Europe/London')).toEqual({ hour: 0, minute: 5 });
  });
});

describe('daysToSend', () => {
  it('is one day when everyone fits in what is left today', () => {
    expect(daysToSend(0, 0, 450)).toBe(1);
    expect(daysToSend(120, 120, 450)).toBe(1);
    expect(daysToSend(1, 450, 450)).toBe(1);
  });

  it('counts the first day, then full days', () => {
    expect(daysToSend(121, 120, 450)).toBe(2);
    expect(daysToSend(570, 120, 450)).toBe(2);
    expect(daysToSend(571, 120, 450)).toBe(3);
    // Nothing left today: the first day sends nobody.
    expect(daysToSend(450, 0, 450)).toBe(2);
    expect(daysToSend(900, 450, 450)).toBe(2);
  });

  it('never divides by nothing', () => {
    expect(daysToSend(3, -5, 0)).toBe(4);
    expect(daysToSend(3, 1.9, 1.9)).toBe(3);
  });
});

describe('the clock', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is never read by these rules: the same answers whatever the time is', () => {
    const answers = () =>
      JSON.stringify([
        toInstant(at(2027, 3, 28, 1, 30), 'Europe/London'),
        toInstant(at(2027, 10, 31, 1, 30), 'Europe/London'),
        toLocalDateTime(utc('2027-07-15T03:30Z'), 'Asia/Kolkata'),
        toLocalTime(utc('2027-07-15T03:30Z'), 'Australia/Lord_Howe'),
        classifyDue(utc('2027-03-01T09:05Z'), utc('2027-03-01T09:00Z')),
        checkScheduleTime(utc('2027-03-01T09:00Z'), utc('2027-03-02T09:00Z')),
        carryOnTime(utc('2027-03-27T09:30Z'), { hour: 9, minute: 0 }, 'Europe/London'),
        isLocalDateTime(at(2028, 2, 29, 0)),
        isTimeZone('America/Santiago'),
      ]);
    vi.useFakeTimers();
    vi.setSystemTime(utc('2001-01-01T00:00Z'));
    const then = answers();
    vi.setSystemTime(utc('2031-08-09T10:11Z'));
    const now = vi.spyOn(Date, 'now');
    expect(answers()).toBe(then);
    expect(now).not.toHaveBeenCalled();
    now.mockRestore();
  });
});
