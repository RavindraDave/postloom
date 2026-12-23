import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEST_CLOCK_LOOK_MS, testClock } from './test-clock';

afterEach(() => {
  vi.useRealTimers();
});

const ENV = { POSTLOOM_TEST_CLOCK_FILE: '/tmp/clock' };

describe('the clock that end-to-end tests set', () => {
  it('is ignored in a packaged build, whatever the variable says', () => {
    const read = vi.fn(() => '2027-03-01T09:00:00Z');
    expect(testClock(ENV, true, read)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('is not there unless a test asks for it', () => {
    expect(testClock({}, false)).toBeUndefined();
    expect(testClock({ POSTLOOM_TEST_CLOCK_FILE: '' }, false)).toBeUndefined();
  });

  it('tells the time written in the file, and follows it when it is rewritten', () => {
    let written = '2027-03-01T09:00:00Z\n';
    const clock = testClock(ENV, false, () => written);
    expect(clock?.now()).toBe(Date.parse('2027-03-01T09:00:00Z'));
    written = '2027-03-02T10:30:00.000Z';
    expect(clock?.now()).toBe(Date.parse('2027-03-02T10:30:00Z'));
  });

  it('falls back to the computer’s clock when the file is missing or holds no time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
    const missing = testClock(ENV, false, () => {
      throw new Error('ENOENT');
    });
    expect(missing?.now()).toBe(Date.parse('2026-12-22T12:00:00Z'));
    expect(testClock(ENV, false, () => 'soon')?.now()).toBe(Date.parse('2026-12-22T12:00:00Z'));
    // Reading the real file when no reader is given: a path that isn't there.
    expect(testClock({ POSTLOOM_TEST_CLOCK_FILE: '/nowhere/at/all' }, false)?.now()).toBe(
      Date.parse('2026-12-22T12:00:00Z'),
    );
  });

  it('looks for scheduled sends often, so a test needn’t wait 30 seconds', () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const stop = testClock(ENV, false, () => '')?.every(30_000, run);
    vi.advanceTimersByTime(TEST_CLOCK_LOOK_MS * 3);
    expect(run).toHaveBeenCalledTimes(3);
    stop?.();
    vi.advanceTimersByTime(TEST_CLOCK_LOOK_MS * 3);
    expect(run).toHaveBeenCalledTimes(3);
  });
});
