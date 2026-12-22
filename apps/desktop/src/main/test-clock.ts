import { readFileSync } from 'node:fs';
import type { SendClock } from './sends';

/** How often scheduled sends are looked for while a test sets the clock. */
export const TEST_CLOCK_LOOK_MS = 500;

/**
 * End-to-end tests set the time scheduled sends go by: the file named in
 * `POSTLOOM_TEST_CLOCK_FILE` holds the time it "is" (ISO), and a test moves
 * the clock by writing a new one. Ignored in packaged builds, so it can
 * never move the clock of a real installation; without a readable time in
 * the file, the computer's own clock is used.
 */
export function testClock(
  env: Record<string, string | undefined>,
  isPackaged: boolean,
  read: (file: string) => string = (file) => readFileSync(file, 'utf8'),
): Pick<SendClock, 'now' | 'every'> | undefined {
  const file = env['POSTLOOM_TEST_CLOCK_FILE'];
  if (isPackaged || !file) return undefined;
  return {
    now: () => {
      try {
        const set = Date.parse(read(file).trim());
        return Number.isNaN(set) ? Date.now() : set;
      } catch {
        return Date.now();
      }
    },
    every: (_ms, run) => {
      const timer = setInterval(run, TEST_CLOCK_LOOK_MS);
      timer.unref();
      return () => {
        clearInterval(timer);
      };
    },
  };
}
