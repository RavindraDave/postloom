import type { SendRecord } from '@postloom/db';
import { describe, expect, it, vi } from 'vitest';
import { createScheduler, SCHEDULER_EVERY_MS, type ScheduledStart } from './scheduler';

const NINE = Date.parse('2027-03-01T09:00:00Z');
const MINUTE = 60_000;

const send = (id: string, scheduledFor: number | null = NINE) =>
  ({
    id,
    emailAccountId: 'account',
    scheduledFor: scheduledFor === null ? null : new Date(scheduledFor).toISOString(),
  }) as SendRecord;

function harness(due: SendRecord[]) {
  const state = { now: NINE, online: true, due, timers: [] as (() => void)[], stopped: 0 };
  const start = vi.fn<(send: SendRecord, at: string) => Promise<ScheduledStart>>(() =>
    Promise.resolve('started'),
  );
  const markMissed = vi.fn<(id: string, at: string) => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  const onMissed = vi.fn();
  const onError = vi.fn();
  const dueCalls: string[] = [];
  const scheduler = createScheduler({
    now: () => state.now,
    due: (at) => {
      dueCalls.push(at);
      return Promise.resolve(state.due);
    },
    markMissed,
    start,
    online: () => state.online,
    onMissed,
    every: (ms, run) => {
      expect(ms).toBe(SCHEDULER_EVERY_MS);
      state.timers.push(run);
      return () => {
        state.stopped += 1;
      };
    },
    onError,
  });
  return { state, scheduler, start, markMissed, onMissed, onError, dueCalls };
}

describe('the scheduler', () => {
  it('looks every 30 seconds once started, and stops when told', async () => {
    const h = harness([]);
    expect(SCHEDULER_EVERY_MS).toBe(30_000);
    await h.scheduler.start();
    await h.scheduler.start();
    expect(h.state.timers).toHaveLength(1);
    expect(h.dueCalls).toEqual([new Date(NINE).toISOString(), new Date(NINE).toISOString()]);
    h.scheduler.stop();
    h.scheduler.stop();
    expect(h.state.stopped).toBe(1);
  });

  it('starts what is due and marks what is too late, telling the person once', async () => {
    const h = harness([send('late', NINE - 11 * MINUTE), send('on-time', NINE - 9 * MINUTE)]);
    await h.scheduler.check();
    expect(h.start.mock.calls.map(([found]) => found.id)).toEqual(['on-time']);
    expect(h.markMissed).toHaveBeenCalledWith('late', new Date(NINE).toISOString());
    expect(h.onMissed).toHaveBeenCalledTimes(1);

    // Someone else already marked it: nothing more is said.
    h.markMissed.mockResolvedValue(false);
    await h.scheduler.check();
    expect(h.onMissed).toHaveBeenCalledTimes(1);
  });

  it('never looks twice at once: a look asked for meanwhile runs straight after', async () => {
    const h = harness([send('one')]);
    let release: (value: ScheduledStart) => void = () => undefined;
    h.start.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const first = h.scheduler.check();
    const second = h.scheduler.check();
    const third = h.scheduler.check();
    await vi.waitFor(() => {
      expect(h.start).toHaveBeenCalledTimes(1);
    });
    expect(h.dueCalls).toHaveLength(1);
    h.state.due = [];
    release('started');
    await Promise.all([first, second, third]);
    // One more look for the two that asked meanwhile, not two.
    expect(h.dueCalls).toHaveLength(2);
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it('keeps going when one send can’t be started or the database can’t be read', async () => {
    const h = harness([send('broken'), send('fine')]);
    h.start.mockRejectedValueOnce(new Error('boom'));
    await h.scheduler.check();
    expect(h.start.mock.calls.map(([found]) => found.id)).toEqual(['broken', 'fine']);
    expect(h.onError).toHaveBeenCalledTimes(1);

    const failing = createScheduler({
      now: () => NINE,
      due: () => Promise.reject(new Error('database is locked')),
      markMissed: () => Promise.resolve(true),
      start: () => Promise.resolve('started'),
      online: () => true,
      onMissed: () => undefined,
      every: () => () => undefined,
    });
    await expect(failing.check()).resolves.toBeUndefined();
    await expect(failing.check()).resolves.toBeUndefined();
  });

  it('forgets a wait once the send is no longer due, and ignores one with no time', async () => {
    const h = harness([send('waiting'), send('odd', null)]);
    h.start.mockResolvedValue('busy');
    await h.scheduler.check();
    expect(h.start).toHaveBeenCalledTimes(1);
    // The clock goes back: not due. Then far forward: judged afresh, so missed.
    h.state.due = [];
    await h.scheduler.check();
    h.state.due = [send('waiting')];
    h.state.now = NINE + 60 * MINUTE;
    await h.scheduler.check();
    expect(h.markMissed).toHaveBeenCalledWith('waiting', expect.any(String));
    expect(h.start).toHaveBeenCalledTimes(1);
  });

  it('a waiting send keeps its place while the clock is put back a little', async () => {
    const h = harness([send('waiting')]);
    h.start.mockResolvedValue('busy');
    h.state.now = NINE + 8 * MINUTE;
    await h.scheduler.check();
    h.state.now = NINE + 2 * MINUTE;
    h.start.mockResolvedValue('started');
    await h.scheduler.check();
    expect(h.start).toHaveBeenCalledTimes(2);
    expect(h.markMissed).not.toHaveBeenCalled();
  });
});
