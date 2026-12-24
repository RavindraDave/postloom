import { AppError, type LookupText } from '@postloom/core';
import { Resolver } from 'node:dns/promises';

/** The longest a whole check may take, however many records it follows. */
const TIME_LIMIT_MS = 20_000;

/**
 * Asks the computer's own DNS servers for text records. Used only when
 * someone presses "Check" on a sender. `server` is for tests.
 */
export async function withTextLookup<T>(
  work: (lookup: LookupText) => Promise<T>,
  server?: string,
  timeLimitMs = TIME_LIMIT_MS,
): Promise<T> {
  const resolver = new Resolver({ timeout: 3_000, tries: 2 });
  if (server) resolver.setServers([server]);
  const timer = setTimeout(() => {
    resolver.cancel();
  }, timeLimitMs);
  try {
    return await work(async (name) => {
      try {
        // A long record comes in pieces that belong together.
        return (await resolver.resolveTxt(name)).map((pieces) => pieces.join(''));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOTFOUND') return null;
        if (code === 'ENODATA') return [];
        throw new AppError(
          { code: 'EMAIL_CONNECTION_FAILED', messageKey: 'errors.domainLookupFailed' },
          { cause: error },
        );
      }
    });
  } finally {
    clearTimeout(timer);
  }
}
