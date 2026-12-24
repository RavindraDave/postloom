import type { PauseReason, RecipientCounts, SendRecipient } from '@postloom/db';
import { BuildError } from './attachments';
import { applyDoNotEmail, type EmailAddresses, type EmailRefusal } from '@postloom/core';
import {
  classifyFailure,
  type OutgoingEmail,
  type SendFailure,
  type SendResult,
} from '@postloom/email';

/** What the engine needs from the database; each call is its own committed write. */
export interface EngineStore {
  nextPending(): Promise<SendRecipient | null>;
  claim(recipientId: string): Promise<boolean>;
  /** `note`: a short code when it didn't reach every address (see `notReached`). */
  markSent(recipientId: string, messageId: string, note?: string): Promise<unknown>;
  markFailed(recipientId: string, errorCode: string): Promise<unknown>;
  markUncertain(recipientId: string, errorCode: string): Promise<unknown>;
  release(recipientId: string): Promise<unknown>;
  /** Leaves a person out; nothing was sent to them. */
  skip(recipientId: string, errorCode: string): Promise<unknown>;
  /** The given addresses that are on the "Do not email" list now (lower-cased). */
  doNotEmail(addresses: string[]): Promise<Set<string>>;
  setStatus(
    status: 'sending' | 'paused' | 'stopped' | 'finished',
    reason?: PauseReason,
  ): Promise<void>;
  /** Emails this account has sent today, across all sends. */
  sentToday(): Promise<number>;
  recordSent(): Promise<void>;
  counts(): Promise<RecipientCounts>;
}

export interface Progress {
  counts: RecipientCounts;
  /** The person being emailed now. */
  current: { rowNo: number; to: string } | null;
  /** Rough time left, in milliseconds. */
  etaMs: number;
}

export type Outcome =
  { status: 'finished' } | { status: 'stopped' } | { status: 'paused'; reason: PauseReason };

export interface EngineOptions {
  store: EngineStore;
  send: (email: OutgoingEmail) => Promise<SendResult>;
  /** Builds one person's email (personal details, addresses, pictures). */
  build: (person: SendRecipient) => Promise<OutgoingEmail>;
  delayMs: number;
  dailyLimit: number;
  /** Asked between emails (and while waiting): has Pause (and why) or Stop been asked for? */
  requested: () => PauseReason | 'stop' | null;
  /** Waits; may return early when Pause or Stop is pressed. */
  sleep: (ms: number) => Promise<void>;
  onProgress?: (progress: Progress) => void;
  now?: () => number;
  random?: () => number;
  /** Waits before the 2nd and 3rd tries after a "try again later". */
  retryDelaysMs?: number[];
  /** Pause after this many people in a row whose emails may not have gone through. */
  circuitAfter?: number;
  /** Progress updates at most this often. */
  progressEveryMs?: number;
}

export const RETRY_DELAYS_MS = [5_000, 30_000];
/** Why a person was left out: every "To" address is on the "Do not email" list. */
export const DO_NOT_EMAIL = 'doNotEmail';

/**
 * The addresses still allowed, or null when no "To" address is left. Looked
 * up in the database each time, never remembered. The rule itself is
 * `applyDoNotEmail`, the same one the Check step uses before sending.
 */
async function withoutDoNotEmail(
  store: EngineStore,
  addresses: EmailAddresses,
): Promise<{ to: string[]; cc: string[]; bcc: string[] } | null> {
  const { to, cc = [], bcc = [] } = addresses;
  return applyDoNotEmail(addresses, await store.doNotEmail([...to, ...cc, ...bcc])).send;
}
export const CIRCUIT_AFTER = 3;

/**
 * Why the send waits when the provider refuses in a way that would stop
 * every email. (An app password is asked for under `auth`; refusals about
 * one person never pause by themselves.)
 */
const PAUSE_FOR: Partial<Record<EmailRefusal, PauseReason>> = {
  providerLimit: 'providerLimit',
  providerRate: 'providerLimit',
  smtpOff: 'smtpOff',
  signInBlocked: 'signInBlocked',
  senderRefused: 'senderRefused',
  sandbox: 'sandbox',
  accountBlocked: 'accountBlocked',
  ownMailboxFull: 'ownMailboxFull',
};

/**
 * A sending service in test mode refuses by address: it may be the From
 * address (everyone is refused) or just this person (the next may be fine),
 * and its reply doesn't say which. So the send pauses, but this person is
 * marked as failed rather than kept in the queue; otherwise one unconfirmed
 * address would stop the send for good.
 */
const ABOUT_THE_PERSON_TOO = new Set<EmailRefusal>(['sandbox']);

interface Addressed {
  to: string[];
  cc?: string[] | undefined;
  bcc?: string[] | undefined;
}

const everyone = ({ to, cc = [], bcc = [] }: Addressed) =>
  [...to, ...cc, ...bcc].map((address) => address.trim().toLowerCase());

/**
 * One email can go to several addresses, and a server may take it for some and
 * refuse others; and anyone on the "Do not email" list was left off it. Which
 * ones, as their places among the row's To, Cc and Bcc (from 1), so the code
 * itself never holds an address: `partly:2,3`, `left:4` or `partly:2;left:4`.
 */
function notReached(person: Addressed, emailed: Addressed, rejected: string[]): string | undefined {
  const refused = new Set(rejected.map((address) => address.trim().toLowerCase()));
  const sentTo = new Set(everyone(emailed));
  const places = (among: (address: string) => boolean) =>
    everyone(person)
      .flatMap((address, index) => (among(address) ? [String(index + 1)] : []))
      .join(',');
  const left = places((address) => !sentTo.has(address));
  const notes = [
    ...(rejected.length > 0 ? [`partly:${places((address) => refused.has(address))}`] : []),
    ...(left ? [`left:${left}`] : []),
  ];
  return notes.join(';') || undefined;
}

/**
 * Sends to everyone still pending, one at a time (PLAN.md §9). The rules
 * that keep people from getting an email twice:
 * - a person is claimed (`sending`, committed) before the server is contacted;
 * - only failures where the server certainly took nothing are retried
 *   (it said "not now", or we couldn't connect at all);
 * - a connection lost part-way marks the person `uncertain`, never retried
 *   automatically;
 * - a refusal for good (5xx) is never tried again by the engine. When it's
 *   about the account rather than the person (the provider's own limit, a
 *   From address it won't send from, ...) the send pauses with that person
 *   still waiting, instead of failing everyone on the list one by one;
 * - Pause and Stop take effect between emails, never during one.
 *
 * And the rule that keeps a promise not to email someone: the "Do not email"
 * list is read again just before each email (and each further try), so a
 * person added while a send is paused, part-way, or before "Retry failed"
 * gets nothing more. An address on the list is taken off the email; with no
 * "To" address left, the person is left out.
 */
export async function runSend(options: EngineOptions): Promise<Outcome> {
  const {
    store,
    requested,
    sleep,
    now = Date.now,
    random = Math.random,
    retryDelaysMs = RETRY_DELAYS_MS,
    circuitAfter = CIRCUIT_AFTER,
    progressEveryMs = 250,
  } = options;
  const maxAttempts = retryDelaysMs.length + 1;

  let current: Progress['current'] = null;
  let lastProgress = -Infinity;
  let sendTimeMs = 1_000;
  const progress = async (force = false) => {
    if (!options.onProgress || (!force && now() - lastProgress < progressEveryMs)) return;
    lastProgress = now();
    const counts = await store.counts();
    options.onProgress({
      counts,
      current,
      etaMs: (counts.pending + counts.sending) * (options.delayMs + sendTimeMs),
    });
  };

  const stopOrPause = async (): Promise<Outcome | null> => {
    const request = requested();
    if (request === 'stop') {
      await store.setStatus('stopped');
      return { status: 'stopped' };
    }
    return request ? pause(request) : null;
  };
  const pause = async (reason: PauseReason): Promise<Outcome> => {
    await store.setStatus('paused', reason);
    current = null;
    await progress(true);
    return { status: 'paused', reason };
  };

  await store.setStatus('sending');
  await progress(true);
  /** Whether the provider has been asked to take an email yet (it may have refused). */
  let triedBefore = false;
  let doubtfulInARow = 0;
  let refusedInARow = 0;

  for (;;) {
    const early = await stopOrPause();
    if (early) return early;
    const person = await store.nextPending();
    if (!person) {
      await store.setStatus('finished');
      current = null;
      await progress(true);
      return { status: 'finished' };
    }
    // Only with someone still to email: a list that exactly fills the day is finished, not paused.
    if ((await store.sentToday()) >= options.dailyLimit) return pause('dailyLimit');

    // The gap between emails, so the provider doesn't see a burst.
    if (triedBefore && options.delayMs > 0) {
      await sleep(options.delayMs);
      const afterWait = await stopOrPause();
      if (afterWait) return afterWait;
    }

    const allowed = await withoutDoNotEmail(store, person);
    if (!allowed) {
      await store.skip(person.id, DO_NOT_EMAIL);
      await progress();
      continue;
    }

    if (!(await store.claim(person.id))) continue;
    current = { rowNo: person.rowNo, to: allowed.to.join(', ') };
    await progress();

    let email: OutgoingEmail;
    try {
      email = await options.build({ ...person, ...allowed });
    } catch (error) {
      // An attachment gone missing (or similar) is that person's reason; anything else is the template.
      await store.markFailed(person.id, error instanceof BuildError ? error.code : 'template');
      continue;
    }

    for (let attempt = 1; ; attempt += 1) {
      if (attempt > 1) {
        // The wait before another try can be long: the list may have changed.
        const still = await withoutDoNotEmail(store, {
          to: email.to,
          cc: email.cc,
          bcc: email.bcc,
        });
        if (!still) {
          await store.skip(person.id, DO_NOT_EMAIL);
          break;
        }
        email = { ...email, ...still };
      }
      const started = now();
      let result: SendResult | null = null;
      let failure: SendFailure | null = null;
      triedBefore = true;
      try {
        result = await options.send(email);
      } catch (error) {
        failure = classifyFailure(error);
      }
      // Saving the outcome is outside the try: if the database can't record a
      // sent email, the engine stops, and on restart that person is `uncertain`.
      if (result) {
        await store.markSent(
          person.id,
          result.messageId,
          notReached(person, email, result.rejected),
        );
        await store.recordSent();
        sendTimeMs = Math.max(1, now() - started);
        doubtfulInARow = 0;
        refusedInARow = 0;
        break;
      }
      if (failure) {
        if (failure.kind === 'rejected' || failure.kind === 'invalid') {
          await store.markFailed(
            person.id,
            failure.kind === 'invalid'
              ? 'invalid'
              : `${failure.refusal ?? 'rejected'}:${failure.reason}`,
          );
          doubtfulInARow = 0;
          // Email after email refused as spam: carrying on could get the account blocked.
          refusedInARow = failure.refusal === 'policy' ? refusedInARow + 1 : 0;
          if (refusedInARow >= circuitAfter) return pause('refused');
          break;
        }
        if (failure.kind === 'auth') {
          // Nothing was sent: this person stays in the queue for when it's fixed.
          await store.release(person.id);
          return pause('auth');
        }
        if (failure.kind === 'blocked') {
          // The provider said no, and would say no to everyone: wait with this
          // person (and the rest) still in the queue.
          if (failure.refusal && ABOUT_THE_PERSON_TOO.has(failure.refusal)) {
            await store.markFailed(person.id, `${failure.refusal}:${failure.reason}`);
          } else {
            await store.release(person.id);
          }
          return pause((failure.refusal && PAUSE_FOR[failure.refusal]) ?? 'connection');
        }
        if (failure.kind === 'uncertain') {
          await store.markUncertain(person.id, failure.reason);
          doubtfulInARow += 1;
          refusedInARow = 0;
          if (doubtfulInARow >= circuitAfter) return pause('connection');
          break;
        }
        // "Not now" or couldn't connect: nothing was sent, so trying again is safe.
        if (attempt < maxAttempts) {
          const wait = retryDelaysMs[attempt - 1] ?? 0;
          await sleep(Math.round(wait * (0.8 + random() * 0.4)));
          if (requested()) {
            await store.release(person.id);
            break;
          }
          continue;
        }
        if (failure.kind === 'offline') {
          await store.release(person.id);
          return pause('connection');
        }
        if (failure.refusal === 'providerRate') {
          // Still "too fast" after waiting: the next person would hear the same.
          await store.release(person.id);
          return pause('providerLimit');
        }
        await store.markFailed(person.id, `temporary:${failure.reason}`);
        refusedInARow = 0;
        break;
      }
    }
    await progress();
  }
}
