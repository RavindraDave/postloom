/**
 * The time rules of scheduled sends (ADR 0009). Pure: nothing here reads the
 * clock; every function is given the moment it should reason about, as
 * milliseconds since 1970 (UTC).
 */

/** A date and time as read off a clock on the wall. `month` is 1-12. */
export interface LocalDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** A time of day on a clock on the wall. */
export interface LocalTime {
  hour: number;
  minute: number;
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A scheduled send noticed this long after its time still starts; later than this it asks first. */
export const SCHEDULE_LATE_WINDOW_MS = 10 * MINUTE_MS;

/** The furthest ahead a send can be scheduled. */
export const SCHEDULE_FURTHEST_DAYS = 30;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** Whether this is a time zone name the computer knows (e.g. `Asia/Kolkata`). */
export function isTimeZone(zone: string): boolean {
  try {
    formatterFor(zone);
    return true;
  } catch {
    return false;
  }
}

/** What a clock in `zone` shows at this moment, as if it were UTC (ms), to the second. */
function wallClock(instantMs: number, zone: string): number {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(zone).formatToParts(instantMs)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
}

const fromWallClock = (wallMs: number): LocalDateTime => {
  const date = new Date(wallMs);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
  };
};

const toWallClock = (local: LocalDateTime): number =>
  Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);

/** Whether the date and time exist on a calendar (no 30 February, no 25:00). */
export function isLocalDateTime(local: LocalDateTime): boolean {
  const values = [local.year, local.month, local.day, local.hour, local.minute];
  if (!values.every(Number.isInteger)) return false;
  if (local.year < 1970 || local.year > 9999) return false;
  const back = fromWallClock(toWallClock(local));
  return (
    back.year === local.year &&
    back.month === local.month &&
    back.day === local.day &&
    back.hour === local.hour &&
    back.minute === local.minute
  );
}

/** What a clock in `zone` shows at this moment. */
export function toLocalDateTime(instantMs: number, zone: string): LocalDateTime {
  return fromWallClock(wallClock(instantMs, zone));
}

export interface ZonedInstant {
  /** The moment, in milliseconds since 1970 (UTC). */
  instantMs: number;
  /** What the clock in that zone shows at that moment (differs from what was asked when `skipped`). */
  local: LocalDateTime;
  /**
   * `skipped`: the clocks go forward over the time asked for, so the next
   * real minute is used. `repeated`: the clocks go back and the time happens
   * twice, so the first is used.
   */
  adjusted: 'none' | 'skipped' | 'repeated';
}

/**
 * The moment a clock in `zone` shows `local`, using the summer-time rule of
 * that day. Returns null when the date or the zone isn't real.
 */
export function toInstant(local: LocalDateTime, zone: string): ZonedInstant | null {
  if (!isLocalDateTime(local) || !isTimeZone(zone)) return null;
  const wall = toWallClock(local);
  // The zone's distance from UTC just before, at and just after: around a change they differ.
  const offsets = [
    ...new Set([wall - DAY_MS, wall, wall + DAY_MS].map((at) => wallClock(at, zone) - at)),
  ];
  const matches = offsets
    .map((offset) => wall - offset)
    .filter((candidate) => wallClock(candidate, zone) === wall)
    .sort((a, b) => a - b);
  const first = matches[0];
  if (first !== undefined) {
    return {
      instantMs: first,
      local,
      adjusted: matches.some((other) => other !== first) ? 'repeated' : 'none',
    };
  }
  // No moment shows this time: the clocks jump over it. Find the jump, minute by minute.
  let before = wall - Math.max(...offsets);
  let after = wall - Math.min(...offsets);
  while (after - before > MINUTE_MS) {
    const middle = before + Math.floor((after - before) / (2 * MINUTE_MS)) * MINUTE_MS;
    if (wallClock(middle, zone) < wall) before = middle;
    else after = middle;
  }
  return { instantMs: after, local: toLocalDateTime(after, zone), adjusted: 'skipped' };
}

export type Due = 'waiting' | 'due' | 'missed';

/**
 * Whether a scheduled send should start now. `waiting`: its time hasn't
 * come (also after the clock was moved back). `due`: its time has come, at
 * most `lateWindowMs` ago. `missed`: noticed later than that, so it must ask
 * before sending.
 */
export function classifyDue(
  nowMs: number,
  scheduledForMs: number,
  lateWindowMs: number = SCHEDULE_LATE_WINDOW_MS,
): Due {
  if (nowMs < scheduledForMs) return 'waiting';
  return nowMs - scheduledForMs <= lateWindowMs ? 'due' : 'missed';
}

export type ScheduleTimeCheck = 'ok' | 'past' | 'tooFar';

/** A send can be scheduled for a moment still to come, at most 30 days ahead. */
export function checkScheduleTime(nowMs: number, scheduledForMs: number): ScheduleTimeCheck {
  if (!(scheduledForMs > nowMs)) return 'past';
  return scheduledForMs - nowMs > SCHEDULE_FURTHEST_DAYS * DAY_MS ? 'tooFar' : 'ok';
}

/**
 * When a send that reached the daily limit carries on: the next time a clock
 * in `zone` shows `time` that is after `afterMs` and on a later UTC day (the
 * daily count starts again with each UTC day, so an earlier moment would
 * only stop at the limit again). "9:00" stays 9:00 on the clock across a
 * summer-time change.
 */
export function carryOnTime(afterMs: number, time: LocalTime, zone: string): number | null {
  if (!isTimeZone(zone)) return null;
  const today = toLocalDateTime(afterMs, zone);
  const countedDay = Math.floor(afterMs / DAY_MS);
  // By the calendar, so a 23- or 25-hour day is still one day. Three days always hold an answer.
  for (let ahead = 0; ahead <= 3; ahead += 1) {
    const day = fromWallClock(Date.UTC(today.year, today.month - 1, today.day + ahead));
    const found = toInstant({ ...day, hour: time.hour, minute: time.minute }, zone);
    if (!found) return null;
    if (found.instantMs > afterMs && Math.floor(found.instantMs / DAY_MS) > countedDay) {
      return found.instantMs;
    }
  }
  return null;
}

/** The time of day a clock in `zone` shows at this moment. */
export function toLocalTime(instantMs: number, zone: string): LocalTime {
  const { hour, minute } = toLocalDateTime(instantMs, zone);
  return { hour, minute };
}

/**
 * The daily limit a send uses when it starts by itself: the lower of the one
 * recorded when it was made and today's. A limit raised later never speeds
 * up a send already made; one lowered later is respected.
 */
export function lowerDailyLimit(recorded: number, current: number): number {
  const valid = (value: number) => Number.isFinite(value) && value >= 0;
  if (!valid(current)) return Math.floor(recorded);
  if (!valid(recorded)) return Math.floor(current);
  return Math.floor(Math.min(recorded, current));
}
