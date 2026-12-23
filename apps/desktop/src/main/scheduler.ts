import { classifyDue, SCHEDULE_LATE_WINDOW_MS } from '@postloom/core';
import type { SendRecord } from '@postloom/db';

/** How often the scheduler looks at the clock and the database again. */
export const SCHEDULER_EVERY_MS = 30_000;

/** What became of an attempt to start a scheduled send. */
export type ScheduledStart =
  /** It is going out. */
  | 'started'
  /** Another send is using its Email Account; it waits for that one. */
  | 'busy'
  /** Something it uses changed; it is on hold and nothing was sent. */
  | 'held'
  /** It had already been started, moved or cancelled. */
  | 'gone';

export interface SchedulerPorts {
  /** The computer's clock, in milliseconds since 1970 (UTC). */
  now: () => number;
  /** Scheduled sends whose time has come (`sends.dueSends`). */
  due: (at: string) => Promise<SendRecord[]>;
  /** Records that a start was noticed too late; true the first time only. */
  markMissed: (id: string, at: string) => Promise<boolean>;
  /** Claims and starts one send. Must never start a send it could not claim. */
  start: (send: SendRecord, at: string) => Promise<ScheduledStart>;
  /** Whether the computer has a network connection (false only when it surely has none). */
  online: () => boolean;
  /** Tells the person a scheduled send wasn't sent on time. */
  onMissed: (send: SendRecord) => void;
  /** Calls `run` again and again; returns how to stop. */
  every: (ms: number, run: () => void) => () => void;
  onError?: (error: unknown) => void;
}

/**
 * Decides which scheduled sends start now (ADR 0009). It never trusts a long
 * timer: every look reads the database and the clock afresh, so sleep, a
 * changed clock or a restart can't make it start something twice or late
 * without asking.
 */
export function createScheduler(ports: SchedulerPorts) {
  /**
   * Sends that were due on time but whose account was busy, with when that
   * was last seen. As long as Postloom keeps looking, the wait is not
   * "missed"; a gap in the looking (sleep, a clock jump) longer than the late
   * window is.
   */
  const waiting = new Map<string, number>();
  let looking: Promise<void> | null = null;
  /** Whether another look was asked for while one was going on. */
  const asked = { again: false };
  const askedAgain = () => asked.again;
  let stop: (() => void) | null = null;

  const look = async () => {
    const now = ports.now();
    const at = new Date(now).toISOString();
    const due = await ports.due(at);
    const dueIds = new Set(due.map((send) => send.id));
    // No longer due (started, moved, cancelled, or the clock went back): forget the wait.
    for (const id of waiting.keys()) if (!dueIds.has(id)) waiting.delete(id);

    for (const send of due) {
      if (send.scheduledFor === null) continue;
      const lastSeen = waiting.get(send.id);
      const state =
        lastSeen === undefined
          ? classifyDue(now, Date.parse(send.scheduledFor))
          : now - lastSeen <= SCHEDULE_LATE_WINDOW_MS
            ? 'due'
            : 'missed';
      if (state === 'missed') {
        waiting.delete(send.id);
        if (await ports.markMissed(send.id, at)) ports.onMissed(send);
        continue;
      }
      // Without a connection nothing could go out: wait, until it would be too late.
      if (state !== 'due' || !ports.online()) continue;
      try {
        const outcome = await ports.start(send, at);
        if (outcome === 'busy') waiting.set(send.id, now);
        else waiting.delete(send.id);
      } catch (error) {
        ports.onError?.(error);
      }
    }
  };

  /** Looks now. Looks never overlap: one asked for during another runs right after it. */
  const check = (): Promise<void> => {
    if (looking) {
      asked.again = true;
      return looking;
    }
    const run = async () => {
      do {
        asked.again = false;
        try {
          await look();
        } catch (error) {
          ports.onError?.(error);
        }
      } while (askedAgain());
    };
    looking = run().finally(() => {
      looking = null;
    });
    return looking;
  };

  return {
    check,
    /** Looks now, then every 30 seconds. */
    start(): Promise<void> {
      stop ??= ports.every(SCHEDULER_EVERY_MS, () => void check());
      return check();
    },
    stop() {
      stop?.();
      stop = null;
    },
  };
}

export type Scheduler = ReturnType<typeof createScheduler>;
