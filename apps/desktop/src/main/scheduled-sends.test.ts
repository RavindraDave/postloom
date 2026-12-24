import { createRepositories, openDatabase, type OpenedDatabase } from '@postloom/db';
import { SendFailure, type Mailer, type OutgoingEmail } from '@postloom/email';
import { STARTER_GALLERY } from '@postloom/editor';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMainServices } from './handlers';
import { SCHEDULER_EVERY_MS } from './scheduler';
import { fakeVault } from './test-fakes';

type Repos = ReturnType<typeof createRepositories>;
type Services = ReturnType<typeof createMainServices>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KOLKATA = 'Asia/Kolkata';
/** Monday 1 March 2027, 08:00 in Kolkata. */
const START = Date.parse('2027-03-01T02:30:00Z');
/** 09:00 that morning in Kolkata: when most sends here are scheduled for. */
const NINE = Date.parse('2027-03-01T03:30:00Z');
const AT_NINE = { local: { year: 2027, month: 3, day: 1, hour: 9, minute: 0 } };

let opened: OpenedDatabase;
let repos: Repos;
let nowMs: number;
let online: boolean;
let delivered: OutgoingEmail[];
let respond: (email: OutgoingEmail) => Error | null;
let listText: string;
let listFolder: string;
/** Runs in the middle of the list check, to stand for time passing while it works. */
let whileChecking: () => void;
const notify = vi.fn<(title: string, body: string) => void>();

/** One run of the app on the shared database. Killing it stands for a crash or a forced quit. */
interface App {
  services: Services;
  handlers: Services['handlers'];
  /** The scheduler's 30-second timers, to fire by hand. */
  timers: (() => void)[];
  alive: boolean;
}
let apps: App[];
let app: App;

const never = new Promise<never>(() => undefined);

/** The database as one run of the app sees it: once that run is dead, nothing it asks ever returns. */
function reposOf(run: { alive: boolean }): Repos {
  const guard = <T extends object>(part: T): T =>
    new Proxy(part, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) =>
          run.alive ? (value as (...a: unknown[]) => unknown).apply(target, args) : never;
      },
    });
  return Object.fromEntries(
    Object.entries(repos).map(([name, part]) => [name, guard(part as object)]),
  ) as Repos;
}

function boot(): App {
  const run: App = { alive: true, timers: [] } as unknown as App;
  const dead = () => !run.alive;
  const mailer: Mailer = {
    send: async (email) => {
      if (dead()) return never;
      const error = respond(email);
      if (error) throw error;
      // The provider has taken the email; the app hears about it a moment later.
      delivered.push(email);
      await new Promise((resolve) => setImmediate(resolve));
      if (dead()) return never;
      return { messageId: `<${String(delivered.length)}@test>`, accepted: [], rejected: [] };
    },
    close: () => undefined,
  };
  run.services = createMainServices({
    appInfo: { name: 'Postloom', version: '0.1.0', platform: 'linux' },
    repos: reposOf(run),
    vault: fakeVault(),
    smtp: { verify: () => Promise.resolve(), send: () => Promise.reject(new Error('unused')) },
    pickSpreadsheetFile: () =>
      Promise.resolve({
        name: 'invoices.csv',
        bytes: new TextEncoder().encode(listText),
        folder: listFolder,
      }),
    todayUtc: () => {
      whileChecking();
      return new Date(nowMs).toISOString().slice(0, 10);
    },
    openMailer: () => mailer,
    notify,
    clock: {
      now: () => nowMs,
      timeZone: () => KOLKATA,
      online: () => online,
      every: (ms, tick) => {
        expect(ms).toBe(SCHEDULER_EVERY_MS);
        run.timers.push(tick);
        return () => undefined;
      },
    },
  });
  run.handlers = run.services.handlers;
  apps.push(run);
  return run;
}

/** The app dies without warning; at the next start it tidies up, as `index.ts` does. */
async function crashAndRestart(): Promise<void> {
  app.alive = false;
  await repos.sends.recoverInterrupted();
  app = boot();
  await app.services.sends.scheduler.start();
}

beforeEach(async () => {
  opened = await openDatabase({ file: ':memory:' });
  repos = createRepositories(opened.db);
  nowMs = START;
  online = true;
  whileChecking = () => undefined;
  delivered = [];
  respond = () => null;
  listFolder = mkdtempSync(join(tmpdir(), 'postloom-scheduled-'));
  listText = '';
  notify.mockReset();
  apps = [];
  app = boot();
  await app.services.sends.scheduler.start();
});
afterEach(async () => {
  // Let any send still winding down finish before the database closes.
  respond = () => null;
  await settle();
  for (const run of apps) run.alive = false;
  await opened.close();
  rmSync(listFolder, { recursive: true, force: true });
});

/** Waits until nothing is going out in the app that is running. */
const settle = () =>
  vi.waitFor(async () => {
    for (const send of await app.handlers['sends:list'](undefined)) {
      expect(send.running).toBe(false);
    }
  });

/** The clock moves on and the scheduler looks, as its timer (or a wake) would make it. */
async function at(ms: number): Promise<void> {
  nowMs = ms;
  await app.services.sends.scheduler.check();
}
const look = () => app.services.sends.scheduler.check();

async function newAccount(name = 'Office') {
  const account = await app.handlers['accounts:create']({
    name,
    provider: 'other',
    host: 'smtp.example.com',
    port: 587,
    security: 'starttls',
    username: `${name.toLowerCase()}@example.com`,
    address: `${name.toLowerCase()}@example.com`,
    password: 'app password',
  });
  const sender = await app.handlers['senders:create']({
    name: `${name} sender`,
    emailAccountId: account.id,
    fromName: 'Asha Kapoor',
    fromAddress: `${name.toLowerCase()}@example.com`,
    delayMs: 0,
  });
  return { account, sender };
}

let templateId: string | undefined;
/** The choices of the Send steps for a list of these addresses. */
async function choices(senderId: string, addresses: string[], extraColumn?: string[]) {
  if (!templateId || !(await repos.templates.get(templateId).catch(() => null))) {
    const reminder = STARTER_GALLERY.find((starter) => starter.id === 'paymentReminder');
    templateId = (
      await app.handlers['templates:create']({
        name: 'Payment reminder',
        subject: 'Invoice {{Invoice No}}',
        document: reminder?.document,
      })
    ).id;
  }
  listText = [
    `Email,First Name,Invoice No,Amount,Due Date${extraColumn ? ',Attachment' : ''}`,
    ...addresses.map(
      (address, index) =>
        `${address},Person,INV-${String(index + 1)},£10,1 Oct${extraColumn ? `,${extraColumn[index] ?? ''}` : ''}`,
    ),
  ].join('\n');
  const list = await app.handlers['recipients:pick'](undefined);
  const ref = { token: list!.token, sheet: 'invoices', templateId };
  const { mapping, fieldMap } = await app.handlers['recipients:inspect'](ref);
  return {
    ...ref,
    mapping,
    fieldMap,
    senderId,
    skipRows: [] as number[],
    sendDuplicatesOnce: false,
  };
}

const PEOPLE = ['asha@example.com', 'ben@example.com', 'cara@example.com'];

/** One account, one sender, and a send to three people scheduled for 9:00. */
async function scheduled(options: { carryOn?: boolean; people?: string[] } = {}) {
  const { account, sender } = await newAccount();
  const input = await choices(sender.id, options.people ?? PEOPLE);
  const send = await app.services.sends.schedules.create(input, {
    ...AT_NINE,
    carryOn: options.carryOn ?? false,
  });
  return { account, sender, input, id: send.id };
}

const record = (id: string) => repos.sends.get(id);
const sentTo = () => delivered.map((email) => email.to[0]);
const until = async (id: string, check: (send: Awaited<ReturnType<typeof record>>) => boolean) =>
  vi.waitFor(async () => {
    const send = await record(id);
    expect(check(send)).toBe(true);
    const summary = await app.handlers['sends:get']({ id });
    expect(summary.running).toBe(false);
    return send;
  });
const titles = () => notify.mock.calls.map(([title]) => title);

describe('scheduling a send', () => {
  it('keeps the send ready, with its time, zone and choices, and sends nothing yet', async () => {
    const { id } = await scheduled({ carryOn: true });
    expect(await record(id)).toMatchObject({
      status: 'ready',
      scheduledFor: '2027-03-01T03:30:00.000Z',
      scheduledZone: KOLKATA,
      missedAt: null,
      settings: {
        carryOn: true,
        fromAddress: 'office@example.com',
        startLocalTime: { hour: 9, minute: 0 },
      },
    });
    await look();
    expect(delivered).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('never carries on unless that was chosen for the send', async () => {
    const { id } = await scheduled();
    expect((await record(id)).settings.carryOn).toBe(false);
  });

  it('refuses a time that is past, too far away, or not real, and makes no send', async () => {
    const { sender } = await newAccount();
    const input = await choices(sender.id, PEOPLE);
    const create = (local: (typeof AT_NINE)['local'], zone?: string) =>
      app.services.sends.schedules.create(input, { local, zone, carryOn: false });

    await expect(create({ ...AT_NINE.local, hour: 7 })).rejects.toMatchObject({
      messageKey: 'errors.scheduleTimePast',
    });
    await expect(create({ ...AT_NINE.local, hour: 8, minute: 0 })).rejects.toMatchObject({
      messageKey: 'errors.scheduleTimePast',
    });
    await expect(create({ ...AT_NINE.local, month: 4, day: 1 })).rejects.toMatchObject({
      messageKey: 'errors.scheduleTooFar',
    });
    await expect(create({ ...AT_NINE.local, month: 2, day: 30 })).rejects.toMatchObject({
      messageKey: 'errors.scheduleTimeInvalid',
    });
    await expect(create(AT_NINE.local, 'Mars/Olympus')).rejects.toMatchObject({
      messageKey: 'errors.scheduleTimeInvalid',
    });
    expect(await repos.sends.list()).toEqual([]);

    // 30 days ahead is the furthest.
    const furthest = await create({ year: 2027, month: 3, day: 31, hour: 8, minute: 0 });
    expect((await record(furthest.id)).scheduledFor).toBe('2027-03-31T02:30:00.000Z');
  });

  it('leaves nothing behind when the time passes while the list is being checked', async () => {
    const { sender } = await newAccount();
    const input = await choices(sender.id, PEOPLE);
    // Still to come when asked; past by the time everyone has been checked.
    whileChecking = () => {
      nowMs = NINE + 1;
    };
    await expect(
      app.services.sends.schedules.create(input, { ...AT_NINE, carryOn: true }),
    ).rejects.toMatchObject({ messageKey: 'errors.scheduleTimePast' });
    await expect(
      app.handlers['sends:schedule']({ ...input, when: AT_NINE, carryOn: false }),
    ).rejects.toMatchObject({ messageKey: 'errors.scheduleTimePast' });
    // No send at all: not scheduled, and not a stray one waiting with no time either.
    expect(await repos.sends.list()).toEqual([]);
    expect(await app.handlers['sends:list'](undefined)).toEqual([]);
  });

  it('is scheduled from the moment it exists, even if the app dies right after', async () => {
    const { id } = await scheduled({ carryOn: true });
    // Read straight after it was made, as a crash would leave it.
    expect(await record(id)).toMatchObject({ status: 'ready', missedAt: null });
    expect((await record(id)).scheduledFor).not.toBeNull();
    nowMs = NINE;
    await crashAndRestart();
    await until(id, (send) => send.status === 'finished');
    expect(sentTo()).toEqual(PEOPLE);
  });

  it('moves a time the clocks skip to the next real minute, in the zone picked', async () => {
    const { sender } = await newAccount();
    const input = await choices(sender.id, PEOPLE);
    // 28 March 2027 in London: 01:30 doesn't happen, the clocks go from 01:00 to 02:00.
    const send = await app.services.sends.schedules.create(input, {
      local: { year: 2027, month: 3, day: 28, hour: 1, minute: 30 },
      zone: 'Europe/London',
      carryOn: true,
    });
    expect(await record(send.id)).toMatchObject({
      scheduledFor: '2027-03-28T01:00:00.000Z',
      scheduledZone: 'Europe/London',
      settings: { startLocalTime: { hour: 2, minute: 0 } },
    });
  });
});

describe('starting at the time', () => {
  it('starts on time, by itself, once', async () => {
    const { id } = await scheduled();
    await at(NINE - 1);
    expect(delivered).toEqual([]);
    expect((await record(id)).status).toBe('ready');

    await at(NINE);
    const done = await until(id, (send) => send.status === 'finished');
    expect(done).toMatchObject({
      scheduledFor: null,
      missedAt: null,
      startedAt: expect.any(String) as string,
    });
    expect(sentTo()).toEqual(PEOPLE);
    expect(titles()).toEqual(['Sending finished']);

    // Looking again, at any later time, starts nothing.
    for (const later of [NINE + MINUTE, NINE + DAY, NINE + 40 * DAY]) await at(later);
    expect(delivered).toHaveLength(3);
  });

  it('starts when the timer fires, without anything else asking', async () => {
    const { id } = await scheduled();
    expect(app.timers).toHaveLength(1);
    nowMs = NINE + 20_000;
    app.timers[0]?.();
    await until(id, (send) => send.status === 'finished');
    expect(delivered).toHaveLength(3);
  });

  it('still starts 9 minutes late', async () => {
    const { id } = await scheduled();
    await at(NINE + 9 * MINUTE);
    await until(id, (send) => send.status === 'finished');
    expect(delivered).toHaveLength(3);
    expect(titles()).toEqual(['Sending finished']);
  });

  it('is missed 11 minutes late: nothing is sent and the person is asked, once', async () => {
    const { id } = await scheduled();
    await at(NINE + 11 * MINUTE);
    expect(await record(id)).toMatchObject({
      status: 'ready',
      scheduledFor: '2027-03-01T03:30:00.000Z',
      missedAt: new Date(NINE + 11 * MINUTE).toISOString(),
    });
    for (const later of [NINE + 12 * MINUTE, NINE + DAY]) await at(later);
    // Even if the clock is then put back to the time itself.
    await at(NINE);
    expect(delivered).toEqual([]);
    expect(titles()).toEqual(['Scheduled send not sent']);
    expect(notify.mock.calls[0]?.[1]).toMatch(/send it now or pick a new time/);
  });

  it('a missed send goes out when the person says "Send now"', async () => {
    const { id } = await scheduled();
    await at(NINE + HOUR);
    await app.services.sends.schedules.sendNow(id);
    const done = await until(id, (send) => send.status === 'finished');
    expect(done).toMatchObject({ scheduledFor: null, missedAt: null });
    expect(delivered).toHaveLength(3);
  });

  it('a missed send can be given a new time, and starts then', async () => {
    const { id } = await scheduled();
    await at(NINE + HOUR);
    await app.services.sends.schedules.changeTime(id, {
      local: { ...AT_NINE.local, hour: 17, minute: 15 },
    });
    expect(await record(id)).toMatchObject({
      scheduledFor: '2027-03-01T11:45:00.000Z',
      missedAt: null,
      settings: { startLocalTime: { hour: 17, minute: 15 } },
    });
    expect(delivered).toEqual([]);
    await at(Date.parse('2027-03-01T11:45:30Z'));
    await until(id, (send) => send.status === 'finished');
    expect(delivered).toHaveLength(3);
  });

  it('a missed send that the person doesn’t want is stopped and never starts', async () => {
    const { id } = await scheduled();
    await at(NINE + HOUR);
    await app.services.sends.schedules.cancel(id);
    expect(await record(id)).toMatchObject({ status: 'stopped', scheduledFor: null });
    await at(NINE + 2 * HOUR);
    expect(delivered).toEqual([]);
    await expect(
      app.services.sends.schedules.changeTime(id, { local: { ...AT_NINE.local, hour: 18 } }),
    ).rejects.toMatchObject({ messageKey: 'errors.scheduleGone' });
  });

  it('a cancelled send never starts', async () => {
    const { id } = await scheduled();
    await app.services.sends.schedules.cancel(id);
    await at(NINE);
    expect(delivered).toEqual([]);
    expect((await record(id)).status).toBe('stopped');
  });

  it('started by hand before its time, it does not start again at its time', async () => {
    const { id } = await scheduled();
    await app.services.sends.schedules.sendNow(id);
    await until(id, (send) => send.status === 'finished');
    await at(NINE);
    await settle();
    expect(delivered).toHaveLength(3);
  });

  it('waits without a connection, and is missed if that lasts too long', async () => {
    const first = await scheduled();
    online = false;
    await at(NINE);
    await at(NINE + 5 * MINUTE);
    expect(delivered).toEqual([]);
    expect((await record(first.id)).missedAt).toBeNull();
    online = true;
    await at(NINE + 6 * MINUTE);
    await until(first.id, (send) => send.status === 'finished');
    expect(delivered).toHaveLength(3);

    const { sender } = await newAccount('Second');
    const second = await app.services.sends.schedules.create(
      await choices(sender.id, ['dev@example.com']),
      { local: { ...AT_NINE.local, hour: 12 }, carryOn: false },
    );
    online = false;
    const noon = NINE + 3 * HOUR;
    for (const minutes of [0, 5, 10, 11]) await at(noon + minutes * MINUTE);
    online = true;
    await at(noon + 12 * MINUTE);
    expect((await record(second.id)).missedAt).not.toBeNull();
    expect(delivered).toHaveLength(3);
  });
});

describe('the clock', () => {
  it('moved back, the send waits; moved to its time, it starts once', async () => {
    const { id } = await scheduled();
    await at(NINE - MINUTE);
    await at(NINE - 3 * HOUR);
    await at(NINE - 2 * DAY);
    expect(delivered).toEqual([]);
    expect(await record(id)).toMatchObject({ status: 'ready', missedAt: null });
    await at(NINE + MINUTE);
    await until(id, (send) => send.status === 'finished');
    // Back again to before the time: it has gone out, and does not go out again.
    await at(NINE - HOUR);
    await at(NINE);
    await settle();
    expect(delivered).toHaveLength(3);
  });

  it('moved far forward, the send is missed and asks', async () => {
    const { id } = await scheduled();
    await at(NINE + 3 * DAY);
    expect((await record(id)).missedAt).not.toBeNull();
    expect(delivered).toEqual([]);
    expect(titles()).toEqual(['Scheduled send not sent']);
  });

  it('keeps 9:00 on the clock in the zone picked, whatever zone the computer is in later', async () => {
    const { sender } = await newAccount();
    const input = await choices(sender.id, PEOPLE);
    // 9:00 in London on a summer day is 08:00 UTC, though the computer is in Kolkata.
    const send = await app.services.sends.schedules.create(input, {
      local: { year: 2027, month: 3, day: 29, hour: 9, minute: 0 },
      zone: 'Europe/London',
      carryOn: false,
    });
    await at(Date.parse('2027-03-29T07:59:59Z'));
    expect(delivered).toEqual([]);
    await at(Date.parse('2027-03-29T08:00:00Z'));
    await until(send.id, (found) => found.status === 'finished');
    expect(delivered).toHaveLength(3);
  });
});

describe('sleep', () => {
  it('starts on waking a few minutes after the time', async () => {
    const { id } = await scheduled();
    app.services.sends.pauseAll('sleep');
    nowMs = NINE + 4 * MINUTE;
    await app.services.sends.wake();
    await until(id, (send) => send.status === 'finished');
    expect(delivered).toHaveLength(3);
  });

  it('is missed when the computer slept through the time', async () => {
    const { id } = await scheduled();
    app.services.sends.pauseAll('sleep');
    nowMs = NINE + 8 * HOUR;
    await app.services.sends.wake();
    expect((await record(id)).missedAt).not.toBeNull();
    expect(delivered).toEqual([]);
    expect(titles()).toEqual(['Scheduled send not sent']);
  });

  it('a scheduled send that was going out when the computer slept carries on when it wakes', async () => {
    const { account, sender } = await newAccount();
    await app.handlers['senders:update']({ id: sender.id, delayMs: 60_000 });
    const send = await app.services.sends.schedules.create(await choices(sender.id, PEOPLE), {
      ...AT_NINE,
      carryOn: false,
    });
    await at(NINE);
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(1);
    });
    app.services.sends.pauseAll('sleep');
    await until(send.id, (found) => found.pauseReason === 'sleep');
    nowMs = NINE + 6 * HOUR;
    await app.handlers['senders:update']({ id: sender.id, delayMs: 0 });
    await app.services.sends.wake();
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(2);
    });
    await app.handlers['sends:stop']({ id: send.id });
    await until(send.id, (found) => found.status === 'stopped');
    expect(new Set(sentTo()).size).toBe(delivered.length);
    expect(account.id).toBe((await record(send.id)).emailAccountId);
  });
});

describe('stopped while the computer goes to sleep', () => {
  it('stays stopped when it wakes', async () => {
    const { sender } = await newAccount();
    await app.handlers['senders:update']({ id: sender.id, delayMs: 60_000 });
    const send = await app.handlers['sends:start'](await choices(sender.id, PEOPLE));
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(1);
    });
    app.services.sends.pauseAll('sleep');
    await until(send.id, (found) => found.pauseReason === 'sleep');
    await app.handlers['sends:stop']({ id: send.id });
    await app.handlers['senders:update']({ id: sender.id, delayMs: 0 });
    await app.services.sends.wake();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await record(send.id)).status).toBe('stopped');
    expect(delivered).toHaveLength(1);
  });
});

describe('stopped or paused while others start again after sleep', () => {
  it.each(['stop', 'pause'] as const)('%s is not lost', async (what) => {
    const ids: string[] = [];
    for (const n of [1, 2]) {
      const { sender } = await newAccount();
      await app.handlers['senders:update']({ id: sender.id, delayMs: 60_000 });
      ids.push((await app.handlers['sends:start'](await choices(sender.id, PEOPLE))).id);
      await vi.waitFor(() => {
        expect(delivered).toHaveLength(n);
      });
    }
    app.services.sends.pauseAll('sleep');
    for (const id of ids) await until(id, (found) => found.pauseReason === 'sleep');

    const second = ids[1] ?? '';
    const waking = app.services.sends.wake();
    await app.handlers[`sends:${what}`]({ id: second });
    await waking;
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(3);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await record(second)).toMatchObject(
      what === 'stop' ? { status: 'stopped' } : { status: 'paused', pauseReason: 'user' },
    );
    expect(delivered).toHaveLength(3);
    await app.handlers['sends:stop']({ id: ids[0] ?? '' });
  });
});

describe('paused by something else as the computer went to sleep', () => {
  it('is not started again by waking', async () => {
    const { sender } = await newAccount();
    await app.handlers['senders:update']({ id: sender.id, delayMs: 60_000 });
    const send = await app.handlers['sends:start'](await choices(sender.id, PEOPLE));
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(1);
    });
    app.services.sends.pauseAll('sleep');
    await until(send.id, (found) => found.pauseReason === 'sleep');
    // As when its sign-in was refused at that very moment.
    await repos.sends.setStatus(send.id, 'paused', 'auth');
    await app.services.sends.wake();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await record(send.id)).toMatchObject({ status: 'paused', pauseReason: 'auth' });
    expect(delivered).toHaveLength(1);
  });

  it('carries on when its last email took until after waking', async () => {
    const { sender } = await newAccount();
    await app.handlers['senders:update']({ id: sender.id, delayMs: 60_000 });
    const send = await app.handlers['sends:start'](await choices(sender.id, PEOPLE));
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(1);
    });
    app.services.sends.pauseAll('sleep');
    await app.services.sends.wake();
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(2);
    });
    await app.handlers['sends:stop']({ id: send.id });
  });
});

describe('one send per email account', () => {
  /** A send that is going out slowly on the account, started by hand. */
  async function busyAccount() {
    const { account, sender } = await newAccount();
    await app.handlers['senders:update']({ id: sender.id, delayMs: 600_000 });
    const slow = await app.handlers['sends:start'](
      await choices(sender.id, ['one@example.com', 'two@example.com']),
    );
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(1);
    });
    await app.handlers['senders:update']({ id: sender.id, delayMs: 0 });
    const waiting = await app.services.sends.schedules.create(await choices(sender.id, PEOPLE), {
      ...AT_NINE,
      carryOn: false,
    });
    return { account, sender, slow, waiting };
  }

  it('a send due while its account is busy waits, and starts when the other is done', async () => {
    const { slow, waiting } = await busyAccount();
    // Looked at every few minutes for well over the late window: waiting is not "missed".
    for (let minutes = 0; minutes <= 45; minutes += 5) await at(NINE + minutes * MINUTE);
    expect(await record(waiting.id)).toMatchObject({ status: 'ready', missedAt: null });
    expect(delivered).toHaveLength(1);

    // The other send ends: the waiting one starts by itself, nothing else asking.
    await app.handlers['sends:stop']({ id: slow.id });
    await until(waiting.id, (send) => send.status === 'finished');
    expect(sentTo()).toEqual(['one@example.com', ...PEOPLE]);
    expect(titles()).not.toContain('Scheduled send not sent');
  });

  it('but is missed if nobody was looking for longer than the late window', async () => {
    const { slow, waiting } = await busyAccount();
    await at(NINE);
    await at(NINE + 5 * MINUTE);
    // The computer slept (or its clock jumped) for 20 minutes while the other was still going.
    await at(NINE + 25 * MINUTE);
    expect((await record(waiting.id)).missedAt).not.toBeNull();
    await app.handlers['sends:stop']({ id: slow.id });
    await until(slow.id, (send) => send.status === 'stopped');
    await look();
    expect(delivered).toHaveLength(1);
  });

  it('two sends scheduled for the same time on one account go out one after the other', async () => {
    const { sender } = await newAccount();
    const firstPeople = ['a1@example.com', 'a2@example.com', 'a3@example.com'];
    const secondPeople = ['b1@example.com', 'b2@example.com'];
    const first = await app.services.sends.schedules.create(await choices(sender.id, firstPeople), {
      ...AT_NINE,
      carryOn: false,
    });
    const second = await app.services.sends.schedules.create(
      await choices(sender.id, secondPeople),
      { ...AT_NINE, carryOn: false },
    );
    await at(NINE);
    await until(first.id, (send) => send.status === 'finished');
    await until(second.id, (send) => send.status === 'finished');
    // Never mixed: all of one, then all of the other.
    expect([
      [...firstPeople, ...secondPeople],
      [...secondPeople, ...firstPeople],
    ]).toContainEqual(sentTo());
    expect(titles()).toEqual(['Sending finished', 'Sending finished']);
  });

  it('sends on different accounts start together', async () => {
    const one = await newAccount('One');
    const two = await newAccount('Two');
    const first = await app.services.sends.schedules.create(
      await choices(one.sender.id, ['a1@example.com']),
      { ...AT_NINE, carryOn: false },
    );
    const second = await app.services.sends.schedules.create(
      await choices(two.sender.id, ['b1@example.com']),
      { ...AT_NINE, carryOn: false },
    );
    await at(NINE);
    await until(first.id, (send) => send.status === 'finished');
    await until(second.id, (send) => send.status === 'finished');
    expect(sentTo().sort()).toEqual(['a1@example.com', 'b1@example.com']);
  });

  it('a send started by hand can’t take an account from one being got ready', async () => {
    const { sender } = await newAccount();
    const scheduledSend = await app.services.sends.schedules.create(
      await choices(sender.id, PEOPLE),
      { ...AT_NINE, carryOn: false },
    );
    const byHand = await choices(sender.id, ['x@example.com']);
    nowMs = NINE;
    // Both in the same instant.
    const [, manual] = await Promise.allSettled([look(), app.handlers['sends:start'](byHand)]);
    expect(manual).toMatchObject({
      status: 'rejected',
      reason: { messageKey: 'errors.sendAccountBusy' },
    });
    await until(scheduledSend.id, (send) => send.status === 'finished');
    expect(sentTo()).toEqual(PEOPLE);
  });
});

/** Holds every send at the point where it is being got ready, until let go. */
function holdPreparing() {
  const read = repos.templates.version.bind(repos.templates);
  let letGo: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  const version = vi.spyOn(repos.templates, 'version').mockImplementation(async (id) => {
    await gate;
    return read(id);
  });
  return {
    reached: () =>
      vi.waitFor(() => {
        expect(version).toHaveBeenCalled();
      }),
    letGo: () => {
      version.mockRestore();
      letGo();
    },
  };
}

describe('while a send is being got ready', () => {
  /** A send whose time has come, stopped half-way between its claim and its first email. */
  async function preparing(options: Parameters<typeof scheduled>[0] = {}) {
    const { id } = await scheduled(options);
    const hold = holdPreparing();
    const looked = at(NINE);
    await hold.reached();
    return {
      id,
      finish: async () => {
        hold.letGo();
        await looked;
        await settle();
      },
    };
  }

  it('counts as sending, so Postloom does not close under it', async () => {
    const { id, finish } = await preparing();
    expect(app.services.sends.isSending()).toBe(true);
    expect(await app.handlers['sends:get']({ id })).toMatchObject({ running: true });
    await finish();
    expect(sentTo()).toEqual(PEOPLE);
    await vi.waitFor(() => {
      expect(app.services.sends.isSending()).toBe(false);
    });
  });

  it('Stop stops it: nothing goes out', async () => {
    const { id, finish } = await preparing();
    await app.handlers['sends:stop']({ id });
    await finish();
    expect(delivered).toEqual([]);
    expect(await record(id)).toMatchObject({ status: 'stopped' });
    expect(app.services.sends.isSending()).toBe(false);
  });

  it('"Cancel this send" pressed just as it starts stops it too', async () => {
    const { id, finish } = await preparing();
    await app.handlers['sends:cancelSchedule']({ id });
    await finish();
    expect(delivered).toEqual([]);
    expect(await record(id)).toMatchObject({ status: 'stopped' });
  });

  it('Pause pauses it, and it carries on when asked', async () => {
    const { id, finish } = await preparing();
    await app.handlers['sends:pause']({ id });
    await finish();
    expect(delivered).toEqual([]);
    expect(await record(id)).toMatchObject({ status: 'paused', pauseReason: 'user' });
    await app.handlers['sends:resume']({ id });
    await settle();
    expect(sentTo()).toEqual(PEOPLE);
  });

  it('Stop wins over a pause asked for before or after it', async () => {
    const { id, finish } = await preparing();
    await app.handlers['sends:pause']({ id });
    await app.handlers['sends:stop']({ id });
    app.services.sends.pauseAll('sleep');
    await finish();
    expect(await record(id)).toMatchObject({ status: 'stopped' });
    await app.services.sends.wake();
    await settle();
    expect(delivered).toEqual([]);
  });

  it('the computer going to sleep pauses it, and it carries on after waking', async () => {
    const { id, finish } = await preparing();
    app.services.sends.pauseAll('sleep');
    await finish();
    expect(delivered).toEqual([]);
    expect(await record(id)).toMatchObject({ status: 'paused', pauseReason: 'sleep' });
    await app.services.sends.wake();
    await settle();
    expect(sentTo()).toEqual(PEOPLE);
  });

  it('a short sleep that is over before it is ready changes nothing', async () => {
    const { finish } = await preparing();
    app.services.sends.pauseAll('sleep');
    const woken = app.services.sends.wake();
    await finish();
    await woken;
    await settle();
    expect(sentTo()).toEqual(PEOPLE);
  });

  it('a send put on hold stays on hold after a sleep, and Stop beats the hold', async () => {
    const check = async (during: (id: string) => unknown) => {
      const { id } = await scheduled();
      const send = await record(id);
      const sender = await repos.senders.get(send.senderProfileId);
      const get = repos.senders.get.bind(repos.senders);
      let first = true;
      const changed = vi.spyOn(repos.senders, 'get').mockImplementation(async (senderId) => {
        if (senderId !== sender.id) return get(senderId);
        // Once: what it does may look the sender up again.
        if (first) {
          first = false;
          await during(id);
        }
        return { ...sender, fromAddress: 'someone.else@example.com' };
      });
      await at(NINE);
      changed.mockRestore();
      await app.services.sends.wake();
      await settle();
      expect(delivered).toEqual([]);
      nowMs = START;
      return record(id);
    };
    expect(
      await check(() => {
        app.services.sends.pauseAll('sleep');
      }),
    ).toMatchObject({ status: 'paused', pauseReason: 'changed' });
    notify.mockReset();
    expect(await check((id) => app.handlers['sends:stop']({ id }))).toMatchObject({
      status: 'stopped',
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it('a send started by hand can be stopped while it is got ready, too', async () => {
    const { id } = await scheduled();
    const hold = holdPreparing();
    const started = app.handlers['sends:resume']({ id });
    await hold.reached();
    await app.handlers['sends:stop']({ id });
    hold.letGo();
    await started;
    await settle();
    expect(delivered).toEqual([]);
    expect(await record(id)).toMatchObject({ status: 'stopped' });
  });
});

describe('quitting', () => {
  it('starts nothing that was waiting for the account once Postloom is closing', async () => {
    const { sender } = await newAccount();
    const first = await app.handlers['sends:schedule']({
      ...(await choices(sender.id, PEOPLE)),
      when: AT_NINE,
      carryOn: false,
    });
    const second = await app.handlers['sends:schedule']({
      ...(await choices(sender.id, ['dev@example.com'])),
      when: AT_NINE,
      carryOn: false,
    });
    // Postloom is told to stop and quit while the first email is on its way.
    respond = () => {
      app.services.sends.stopAll('closing');
      return null;
    };
    await at(NINE);
    await vi.waitFor(() => {
      expect(app.services.sends.isSending()).toBe(false);
    });
    await look();
    await settle();
    expect(delivered).toHaveLength(1);
    const states = [await record(first.id), await record(second.id)];
    expect(states.map((send) => send.status).sort()).toEqual(['ready', 'stopped']);
    // The one that never started is still scheduled, for the next time Postloom runs.
    expect(states.find((send) => send.status === 'ready')?.scheduledFor).not.toBeNull();
    await expect(app.handlers['sends:resume']({ id: second.id })).rejects.toMatchObject({
      messageKey: 'errors.closing',
    });
  });

  it('a send being got ready does not go out', async () => {
    const { id } = await scheduled();
    const hold = holdPreparing();
    const looked = at(NINE);
    await hold.reached();
    app.services.sends.stopAll('closing');
    hold.letGo();
    await looked;
    await settle();
    expect(delivered).toEqual([]);
    expect(await record(id)).toMatchObject({ status: 'stopped' });
  });

  it('when Windows does not shut down after all, scheduled sends start again a minute later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await scheduled();
      app.services.sends.stopAll('mayClose');
      await at(NINE);
      expect(app.services.sends.isSending()).toBe(false);
      expect(delivered).toEqual([]);
      vi.advanceTimersByTime(60_000);
    } finally {
      vi.useRealTimers();
    }
    await look();
    await settle();
    expect(sentTo()).toEqual(PEOPLE);
  });

  it('is held tomorrow if the sender got another address, also when it was started by hand', async () => {
    const { sender, account } = await newAccount();
    await repos.accounts.update(account.id, { dailyLimit: 1 });
    const send = await app.handlers['sends:start']({
      ...(await choices(sender.id, PEOPLE)),
      carryOn: true,
    });
    await vi.waitFor(async () => {
      expect((await record(send.id)).scheduledFor).not.toBeNull();
    });
    await repos.senders.update(sender.id, { fromAddress: 'someone.else@example.com' });
    await at(Date.parse((await record(send.id)).scheduledFor ?? ''));
    expect(await record(send.id)).toMatchObject({ status: 'paused', pauseReason: 'changed' });
    expect(delivered).toHaveLength(1);
  });

  it('counts as sending until carrying on tomorrow is saved', async () => {
    const { sender, account } = await newAccount();
    await repos.accounts.update(account.id, { dailyLimit: 1 });
    const send = await app.handlers['sends:schedule']({
      ...(await choices(sender.id, PEOPLE)),
      when: AT_NINE,
      carryOn: true,
    });
    const save = repos.sends.carryOnAt.bind(repos.sends);
    const seen: boolean[] = [];
    const spy = vi.spyOn(repos.sends, 'carryOnAt').mockImplementation(async (...args) => {
      seen.push(app.services.sends.isSending());
      return save(...args);
    });
    await at(NINE);
    await vi.waitFor(async () => {
      expect((await record(send.id)).scheduledFor).not.toBeNull();
    });
    spy.mockRestore();
    expect(seen).toEqual([true]);
  });
});

describe('exactly once', () => {
  it('starts once however many times the scheduler looks at the same moment', async () => {
    const { id } = await scheduled();
    nowMs = NINE;
    await Promise.all(Array.from({ length: 20 }, () => look()));
    for (const tick of app.timers) tick();
    await until(id, (send) => send.status === 'finished');
    expect(sentTo()).toEqual(PEOPLE);
  });

  it('starts once even if two schedulers share the database', async () => {
    const { id } = await scheduled();
    const twin = boot();
    nowMs = NINE;
    await Promise.all([
      app.services.sends.scheduler.check(),
      twin.services.sends.scheduler.check(),
      app.services.sends.scheduler.check(),
      twin.services.sends.scheduler.check(),
    ]);
    await vi.waitFor(async () => {
      expect((await record(id)).status).toBe('finished');
    });
    expect(sentTo().sort()).toEqual([...PEOPLE].sort());
  });

  it('after a crash between the claim and the first email, nothing starts by itself', async () => {
    const { id } = await scheduled();
    // The app claimed the start and died before any email went out.
    expect(await repos.sends.claimDue(id, new Date(NINE).toISOString())).toBe(true);
    nowMs = NINE + MINUTE;
    await crashAndRestart();
    expect(await record(id)).toMatchObject({
      status: 'paused',
      pauseReason: 'interrupted',
      scheduledFor: null,
    });
    for (const later of [NINE + 2 * MINUTE, NINE + DAY, NINE + 3 * DAY]) await at(later);
    expect(delivered).toEqual([]);
    expect(await repos.sends.counts(id)).toMatchObject({ pending: 3, uncertain: 0 });

    // The person carries on: everyone gets their email, once.
    await app.handlers['sends:resume']({ id });
    await until(id, (send) => send.status === 'finished');
    expect(sentTo()).toEqual(PEOPLE);
  });

  it('after a crash part-way through, nobody is emailed again without being asked', async () => {
    const { sender } = await newAccount();
    await app.handlers['senders:update']({ id: sender.id, delayMs: 600_000 });
    const send = await app.services.sends.schedules.create(await choices(sender.id, PEOPLE), {
      ...AT_NINE,
      carryOn: true,
    });
    await at(NINE);
    await vi.waitFor(async () => {
      expect(await repos.sends.counts(send.id)).toMatchObject({ sent: 1 });
    });
    await crashAndRestart();
    for (const later of [NINE + MINUTE, NINE + DAY + MINUTE]) await at(later);
    expect(await record(send.id)).toMatchObject({ pauseReason: 'interrupted', scheduledFor: null });
    expect(sentTo()).toEqual(['asha@example.com']);
  });

  it('after a backup is restored, every schedule asks before anything goes out', async () => {
    const { id } = await scheduled({ carryOn: true });
    // The restored database is opened by a fresh start of the app.
    app.alive = false;
    await repos.sends.recoverInterrupted();
    app = boot();
    expect(await app.services.sends.schedules.afterRestore()).toBe(1);
    await app.services.sends.scheduler.start();
    await at(NINE);
    await at(NINE + DAY);
    expect(delivered).toEqual([]);
    expect((await record(id)).missedAt).not.toBeNull();
    expect(titles()).toEqual(['Scheduled sends need your answer']);
    // Nothing scheduled: nothing to say.
    notify.mockReset();
    expect(await app.services.sends.schedules.afterRestore()).toBe(0);
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('checked again when it starts', () => {
  it('is held when the sender’s From address changed', async () => {
    const { id, sender } = await scheduled();
    await app.handlers['senders:update']({
      id: sender.id,
      fromAddress: 'someone.else@example.com',
    });
    await at(NINE);
    expect(await record(id)).toMatchObject({
      status: 'paused',
      pauseReason: 'changed',
      scheduledFor: null,
    });
    expect(delivered).toEqual([]);
    expect(titles()).toEqual(['Scheduled send on hold']);
    expect(await app.services.sends.schedules.heldBecause(id)).toEqual({
      senderChanged: true,
      attachments: [],
    });
    // Held, not rescheduled: it never starts by itself.
    await at(NINE + MINUTE);
    await at(NINE + DAY);
    expect(delivered).toEqual([]);

    // The person looks and carries on: that is their decision.
    await app.handlers['sends:resume']({ id });
    await until(id, (send) => send.status === 'finished');
    expect(delivered).toHaveLength(3);
    expect(delivered[0]?.from).toMatchObject({ address: 'someone.else@example.com' });
  });

  it('is held when the sender moved to another email account', async () => {
    const { id, sender } = await scheduled();
    const other = await newAccount('Other');
    await app.handlers['senders:update']({ id: sender.id, emailAccountId: other.account.id });
    await at(NINE);
    expect(await record(id)).toMatchObject({ status: 'paused', pauseReason: 'changed' });
    expect(delivered).toEqual([]);
    expect((await app.services.sends.schedules.heldBecause(id)).senderChanged).toBe(true);
  });

  it('is not held for a change of capitals in the address, or a fixed name', async () => {
    const { id, sender } = await scheduled();
    await app.handlers['senders:update']({
      id: sender.id,
      fromAddress: 'Office@Example.com',
      fromName: 'Asha Kapoor (Accounts)',
    });
    await at(NINE);
    await until(id, (send) => send.status === 'finished');
    expect(delivered[0]?.from).toMatchObject({ name: 'Asha Kapoor (Accounts)' });
  });

  it('is held when a file to attach has gone, and sends once it is back', async () => {
    mkdirSync(join(listFolder, 'invoices'));
    for (const name of ['INV-1.pdf', 'INV-2.pdf']) {
      writeFileSync(join(listFolder, 'invoices', name), `%PDF ${name}`);
    }
    const { sender } = await newAccount();
    const input = await choices(sender.id, PEOPLE.slice(0, 2), [
      'invoices/INV-1.pdf',
      'invoices/INV-2.pdf',
    ]);
    const send = await app.services.sends.schedules.create(input, { ...AT_NINE, carryOn: false });
    rmSync(join(listFolder, 'invoices', 'INV-2.pdf'));

    await at(NINE);
    expect(await record(send.id)).toMatchObject({ status: 'paused', pauseReason: 'changed' });
    // Nobody was emailed, not even the person whose file is fine.
    expect(delivered).toEqual([]);
    expect(titles()).toEqual(['Scheduled send on hold']);
    expect(await app.services.sends.schedules.heldBecause(send.id)).toEqual({
      senderChanged: false,
      attachments: [{ rowNo: 3, problem: 'attachmentMissing' }],
    });

    // "I've fixed it, check again", then carry on.
    writeFileSync(join(listFolder, 'invoices', 'INV-2.pdf'), '%PDF again');
    expect((await app.services.sends.schedules.heldBecause(send.id)).attachments).toEqual([]);
    await app.handlers['sends:resume']({ id: send.id });
    await until(send.id, (found) => found.status === 'finished');
    expect(delivered.map((email) => email.attachments?.map((file) => file.filename))).toEqual([
      ['INV-1.pdf'],
      ['INV-2.pdf'],
    ]);
  });

  it('leaves out anyone added to the "Do not email" list since it was scheduled', async () => {
    const { id } = await scheduled();
    await app.handlers['suppression:add']({ text: 'ben@example.com' });
    await at(NINE);
    await until(id, (send) => send.status === 'finished');
    expect(sentTo()).toEqual(['asha@example.com', 'cara@example.com']);
    const skipped = await repos.sends.recipients(id, 'skipped');
    expect(skipped.map((person) => [person.to[0], person.errorCode])).toEqual([
      ['ben@example.com', 'doNotEmail'],
    ]);
  });

  it('uses the daily limit as it is when the send starts', async () => {
    const { id, account } = await scheduled();
    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 1 });
    await at(NINE);
    const paused = await until(id, (send) => send.status === 'paused');
    expect(paused.pauseReason).toBe('dailyLimit');
    expect(delivered).toHaveLength(1);
  });

  it('pauses and says so when the saved sign-in can’t be used', async () => {
    const { id, account } = await scheduled();
    await repos.accounts.setSecret(account.id, null);
    await at(NINE);
    expect(await record(id)).toMatchObject({ status: 'paused', pauseReason: 'auth' });
    expect(delivered).toEqual([]);
    expect(titles()).toEqual(['Scheduled send not sent']);
    await at(NINE + DAY);
    expect(delivered).toEqual([]);
  });

  it('pauses and says so when the provider refuses the password', async () => {
    const { id } = await scheduled({ carryOn: true });
    respond = () => new SendFailure('auth', '535');
    await at(NINE);
    const paused = await until(id, (send) => send.status === 'paused');
    expect(paused).toMatchObject({ pauseReason: 'auth', scheduledFor: null });
    expect(titles()).toEqual(['Sending paused']);
  });
});

describe('carrying on after the daily limit', () => {
  it('carries on the next day at the same time, when that was chosen for the send', async () => {
    const { id, account } = await scheduled({ carryOn: true });
    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 2 });
    await at(NINE + 2 * MINUTE);
    const paused = await until(id, (send) => send.status === 'paused');
    expect(paused).toMatchObject({
      pauseReason: 'dailyLimit',
      // 9:00 the next morning in Kolkata, though it started two minutes late.
      scheduledFor: '2027-03-02T03:30:00.000Z',
      scheduledZone: KOLKATA,
      missedAt: null,
    });
    expect(sentTo()).toEqual(['asha@example.com', 'ben@example.com']);
    // The limit is expected: no "Sending paused" notification for it.
    expect(notify).not.toHaveBeenCalled();

    // Later the same day, nothing more goes out.
    await at(NINE + 12 * HOUR);
    expect(delivered).toHaveLength(2);

    await at(NINE + DAY);
    await until(id, (send) => send.status === 'finished');
    expect(sentTo()).toEqual(PEOPLE);
    expect(titles()).toEqual(['Sending finished']);
  });

  it('carries on day after day until everyone has their email', async () => {
    const people = Array.from({ length: 5 }, (_, i) => `p${String(i + 1)}@example.com`);
    const { id, account } = await scheduled({ carryOn: true, people });
    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 2 });
    for (const day of [0, 1, 2]) {
      await at(NINE + day * DAY);
      await until(id, (send) => send.status === (day === 2 ? 'finished' : 'paused'));
      expect(delivered).toHaveLength(Math.min(5, 2 * (day + 1)));
    }
    expect(sentTo()).toEqual(people);
  });

  it('does not carry on by default: the send stays paused until the person carries on', async () => {
    const { id, account } = await scheduled();
    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 2 });
    await at(NINE);
    const paused = await until(id, (send) => send.status === 'paused');
    expect(paused).toMatchObject({ pauseReason: 'dailyLimit', scheduledFor: null });
    expect(titles()).toEqual(['Sending paused']);
    for (const later of [NINE + DAY, NINE + 2 * DAY]) await at(later);
    expect(delivered).toHaveLength(2);

    // By hand, the next day, it does.
    await app.handlers['sends:resume']({ id });
    await until(id, (send) => send.status === 'finished');
    expect(delivered).toHaveLength(3);
  });

  it('a send started with "Send now" never carries on by itself', async () => {
    const { account, sender } = await newAccount();
    await app.handlers['senders:update']({ id: sender.id, delayMs: 600_000 });
    const started = await app.handlers['sends:start'](await choices(sender.id, PEOPLE));
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(1);
    });
    // Paused by hand, the limit lowered to what has gone out, and carried on: it stops at the limit.
    await app.handlers['sends:pause']({ id: started.id });
    await until(started.id, (send) => send.status === 'paused');
    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 1 });
    await app.handlers['sends:resume']({ id: started.id });
    const paused = await until(started.id, (send) => send.pauseReason === 'dailyLimit');
    expect(paused).toMatchObject({ scheduledFor: null });
    expect(paused.settings.carryOn).toBeUndefined();
    for (const later of [NINE + DAY, NINE + 3 * DAY]) await at(later);
    expect(delivered).toHaveLength(1);
  });

  it('"Don’t carry on" takes the next start away', async () => {
    const { id, account } = await scheduled({ carryOn: true });
    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 2 });
    await at(NINE);
    await until(id, (send) => send.scheduledFor !== null && send.status === 'paused');
    await app.services.sends.schedules.setCarryOn(id, false);
    expect(await record(id)).toMatchObject({
      status: 'paused',
      pauseReason: 'dailyLimit',
      scheduledFor: null,
      settings: { carryOn: false },
    });
    await at(NINE + DAY);
    expect(delivered).toHaveLength(2);
  });

  it('a carry-on that is missed asks, like any missed send', async () => {
    const { id, account } = await scheduled({ carryOn: true });
    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 2 });
    await at(NINE);
    await until(id, (send) => send.scheduledFor !== null && send.status === 'paused');
    await at(NINE + DAY + 2 * HOUR);
    expect(await record(id)).toMatchObject({ status: 'paused', pauseReason: 'dailyLimit' });
    expect((await record(id)).missedAt).not.toBeNull();
    expect(delivered).toHaveLength(2);
    expect(titles()).toEqual(['Scheduled send not sent']);
  });

  it.each([
    ['the provider’s own limit', 'providerLimit', 'providerLimit'],
    ['a refused From address', 'senderRefused', 'senderRefused'],
    ['a blocked account', 'accountBlocked', 'accountBlocked'],
    ['a sending service in test mode', 'sandbox', 'sandbox'],
  ] as const)('never carries on by itself after %s', async (_name, refusal, reason) => {
    const { id } = await scheduled({ carryOn: true });
    respond = (email) =>
      email.to[0] === 'ben@example.com' ? new SendFailure('blocked', '550', { refusal }) : null;
    await at(NINE);
    const paused = await until(id, (send) => send.status === 'paused');
    expect(paused).toMatchObject({ pauseReason: reason, scheduledFor: null });
    expect(titles()).toEqual(['Sending paused']);
    respond = () => null;
    for (const later of [NINE + DAY, NINE + 2 * DAY, NINE + 9 * DAY]) await at(later);
    expect(sentTo()).toEqual(['asha@example.com']);
  });

  it('never carries on by itself after the person paused it', async () => {
    const { sender } = await newAccount();
    await app.handlers['senders:update']({ id: sender.id, delayMs: 600_000 });
    const send = await app.services.sends.schedules.create(await choices(sender.id, PEOPLE), {
      ...AT_NINE,
      carryOn: true,
    });
    await at(NINE);
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(1);
    });
    await app.handlers['sends:pause']({ id: send.id });
    await until(send.id, (found) => found.status === 'paused');
    for (const later of [NINE + DAY, NINE + 2 * DAY]) await at(later);
    expect(await record(send.id)).toMatchObject({ pauseReason: 'user', scheduledFor: null });
    expect(delivered).toHaveLength(1);
  });
});

describe('never twice', () => {
  it('emails nobody twice and loses nobody, with schedules, sleep, crashes and a moving clock (randomised)', async () => {
    let seed = 20270301;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    const breathe = async () => {
      for (let turn = 0; turn < 6; turn += 1) await new Promise((r) => setImmediate(r));
    };

    for (let round = 0; round < 6; round += 1) {
      const accounts = [
        await newAccount(`R${String(round)}a`),
        await newAccount(`R${String(round)}b`),
      ];
      const sends: string[] = [];
      const everyone: string[] = [];
      for (let n = 0; n < 4; n += 1) {
        // No more people than today's limit allows, or the Check step would refuse the list.
        const people = Array.from(
          { length: 2 + Math.floor(random() * 2) },
          (_, i) => `r${String(round)}s${String(n)}p${String(i)}@example.com`,
        );
        everyone.push(...people);
        const whenMs = nowMs + MINUTE + Math.floor(random() * 2 * DAY);
        const local = new Date(whenMs + 5.5 * HOUR);
        const send = await app.services.sends.schedules.create(
          await choices(pick(accounts).sender.id, people),
          {
            local: {
              year: local.getUTCFullYear(),
              month: local.getUTCMonth() + 1,
              day: local.getUTCDate(),
              hour: local.getUTCHours(),
              minute: local.getUTCMinutes(),
            },
            carryOn: random() < 0.6,
          },
        );
        sends.push(send.id);
      }
      // Lowered after the lists were checked, so sends stop at the limit and carry on (or not).
      for (const { account } of accounts) {
        await app.handlers['accounts:update']({
          id: account.id,
          dailyLimit: 1 + Math.floor(random() * 4),
        });
      }
      const before = delivered.length;

      const refusals = [
        () => new SendFailure('rejected', '550'),
        () => new SendFailure('uncertain', 'ETIMEDOUT'),
        () => new SendFailure('auth', '535'),
        () => new SendFailure('blocked', '550', { refusal: 'providerLimit' }),
        () => new SendFailure('blocked', '550', { refusal: 'accountBlocked' }),
      ];
      respond = () => (random() < 0.15 ? pick(refusals)() : null);

      for (let step = 0; step < 60; step += 1) {
        const move = random();
        if (move < 0.45) {
          nowMs += pick([10_000, 30_000, MINUTE, 9 * MINUTE, 11 * MINUTE, 3 * HOUR, DAY]);
          await look();
        } else if (move < 0.52) {
          // The clock is put back.
          nowMs -= pick([5 * MINUTE, 2 * HOUR]);
          await look();
        } else if (move < 0.62) {
          app.services.sends.pauseAll('sleep');
          await breathe();
          nowMs += pick([2 * MINUTE, 20 * MINUTE, 8 * HOUR]);
          await app.services.sends.wake();
        } else if (move < 0.72) {
          await crashAndRestart();
        } else if (move < 0.76) {
          app.alive = false;
          await repos.sends.recoverInterrupted();
          app = boot();
          await app.services.sends.schedules.afterRestore();
          await app.services.sends.scheduler.start();
        } else if (move < 0.86) {
          // The person answers something: send now, carry on, or a new time.
          const id = pick(sends);
          const send = await record(id);
          if (send.missedAt !== null && random() < 0.5) {
            const next = new Date(nowMs + 5 * MINUTE + 5.5 * HOUR);
            await app.services.sends.schedules
              .changeTime(id, {
                local: {
                  year: next.getUTCFullYear(),
                  month: next.getUTCMonth() + 1,
                  day: next.getUTCDate(),
                  hour: next.getUTCHours(),
                  minute: next.getUTCMinutes(),
                },
              })
              .catch(() => undefined);
          } else if (send.status === 'ready' || send.status === 'paused') {
            await app.handlers['sends:resume']({ id }).catch(() => undefined);
          }
        } else if (move < 0.9) {
          await app.handlers['sends:pause']({ id: pick(sends) }).catch(() => undefined);
        } else {
          for (const tick of app.timers) tick();
        }
        await breathe();
      }

      // The person now sees every send through by hand; anything unsure is left out, not resent.
      respond = () => null;
      for (const { account } of accounts) {
        await app.handlers['accounts:update']({
          id: account.id,
          dailyLimit: 100_000,
          confirmLimitAboveProvider: true,
        });
      }
      await vi.waitFor(
        async () => {
          for (const id of sends) {
            const summary = await app.handlers['sends:get']({ id });
            if (summary.status === 'finished' && summary.counts.uncertain === 0) continue;
            if (!summary.running) {
              await app.handlers['sends:resolveUncertain']({ id, action: 'skip' });
              const after = await record(id);
              if (after.status !== 'finished') {
                await app.handlers['sends:resume']({ id }).catch(() => undefined);
              }
            }
            expect(summary.status).toBe('finished');
          }
        },
        { timeout: 10_000, interval: 20 },
      );
      await settle();

      const got = delivered.slice(before).map((email) => email.to[0] ?? '');
      // Nobody twice.
      expect(got.length).toBe(new Set(got).size);
      // Nobody lost: everyone ended as sent, failed or left out, and "sent" means delivered once.
      const states = new Map<string, string>();
      for (const id of sends) {
        expect(await record(id)).toMatchObject({ status: 'finished', scheduledFor: null });
        for (const person of await repos.sends.recipients(id)) {
          states.set(person.to[0] ?? '', person.status);
        }
      }
      expect([...states.keys()].sort()).toEqual([...everyone].sort());
      for (const [address, status] of states) {
        expect(['sent', 'failed', 'skipped']).toContain(status);
        if (status === 'sent') expect(got).toContain(address);
      }
    }
  }, 60_000);
});

describe('from the screen', () => {
  it('offers tomorrow at 9:00 in the computer’s zone, and days up to 30 ahead', async () => {
    expect(await app.handlers['sends:scheduleOptions'](undefined)).toEqual({
      zone: KOLKATA,
      suggested: { year: 2027, month: 3, day: 2, hour: 9, minute: 0 },
      firstDay: '2027-03-01',
      lastDay: '2027-03-31',
    });
  });

  it('shows what a picked time comes to before anything is saved', async () => {
    const preview = app.handlers['sends:previewTime'];
    expect(await preview(AT_NINE)).toEqual({
      problem: null,
      scheduledFor: '2027-03-01T03:30:00.000Z',
      local: AT_NINE.local,
      zone: KOLKATA,
      adjusted: 'none',
    });
    expect(await preview({ local: { ...AT_NINE.local, hour: 7 } })).toMatchObject({
      problem: 'past',
    });
    expect(await preview({ local: { ...AT_NINE.local, month: 5 } })).toMatchObject({
      problem: 'tooFar',
    });
    expect(await preview({ local: { ...AT_NINE.local, month: 2, day: 30 } })).toEqual({
      problem: 'invalid',
      scheduledFor: null,
      local: null,
      zone: KOLKATA,
      adjusted: 'none',
    });
    expect(await preview({ local: AT_NINE.local, zone: 'Mars/Olympus' })).toMatchObject({
      problem: 'invalid',
    });
    // The clocks skip 01:30 in London on 28 March 2027, and repeat 01:30 on... not within 30 days.
    expect(
      await preview({
        local: { year: 2027, month: 3, day: 28, hour: 1, minute: 30 },
        zone: 'Europe/London',
      }),
    ).toEqual({
      problem: null,
      scheduledFor: '2027-03-28T01:00:00.000Z',
      local: { year: 2027, month: 3, day: 28, hour: 2, minute: 0 },
      zone: 'Europe/London',
      adjusted: 'skipped',
    });
    // 7 March 2027 in Santiago... a repeated time: Sydney, 4 April, is too far; use Lord Howe? Also April.
    nowMs = Date.parse('2027-10-20T00:00:00Z');
    expect(
      await preview({
        local: { year: 2027, month: 10, day: 31, hour: 1, minute: 30 },
        zone: 'Europe/London',
      }),
    ).toMatchObject({
      problem: null,
      scheduledFor: '2027-10-31T00:30:00.000Z',
      adjusted: 'repeated',
    });
    expect(await repos.sends.list()).toEqual([]);
  });

  it('schedules, shows where the send stands, changes the time and cancels', async () => {
    const { sender } = await newAccount();
    const input = await choices(sender.id, PEOPLE);
    const made = await app.handlers['sends:schedule']({ ...input, when: AT_NINE, carryOn: true });
    expect(made).toMatchObject({
      status: 'ready',
      schedule: 'scheduled',
      scheduledFor: '2027-03-01T03:30:00.000Z',
      scheduledZone: KOLKATA,
      carryOn: true,
      running: false,
      counts: { pending: 3, sent: 0 },
    });

    const moved = await app.handlers['sends:changeTime']({
      id: made.id,
      when: { local: { ...AT_NINE.local, hour: 10 }, zone: 'UTC' },
    });
    expect(moved).toMatchObject({
      schedule: 'scheduled',
      scheduledFor: '2027-03-01T10:00:00.000Z',
      scheduledZone: 'UTC',
    });
    await expect(
      app.handlers['sends:changeTime']({
        id: made.id,
        when: { local: { ...AT_NINE.local, hour: 1 } },
      }),
    ).rejects.toMatchObject({ messageKey: 'errors.scheduleTimePast' });

    // Switching carry-on off doesn't take a first start away.
    expect(await app.handlers['sends:setCarryOn']({ id: made.id, carryOn: false })).toMatchObject({
      schedule: 'scheduled',
      carryOn: false,
      status: 'ready',
    });

    await at(NINE + 12 * HOUR);
    expect(await app.handlers['sends:get']({ id: made.id })).toMatchObject({
      schedule: 'missed',
      scheduledFor: '2027-03-01T10:00:00.000Z',
    });
    expect(await app.handlers['sends:cancelSchedule']({ id: made.id })).toMatchObject({
      status: 'stopped',
      schedule: null,
      scheduledFor: null,
    });
    expect(delivered).toEqual([]);
  });

  it('says a held send is on hold, and why', async () => {
    const { id, sender } = await scheduled();
    await app.handlers['senders:update']({ id: sender.id, fromAddress: 'new@example.com' });
    await at(NINE);
    expect(await app.handlers['sends:get']({ id })).toMatchObject({
      status: 'paused',
      pauseReason: 'changed',
      schedule: 'onHold',
    });
    expect(await app.handlers['sends:heldBecause']({ id })).toEqual({
      senderChanged: true,
      attachments: [],
    });
  });

  it('a send started now carries on by itself only with the choice, and can be switched', async () => {
    const { account, sender } = await newAccount();
    await app.handlers['senders:update']({ id: sender.id, delayMs: 600_000 });
    const started = await app.handlers['sends:start']({
      ...(await choices(sender.id, PEOPLE)),
      carryOn: true,
    });
    expect(started).toMatchObject({ carryOn: true, schedule: null });
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(1);
    });
    await app.handlers['sends:pause']({ id: started.id });
    await until(started.id, (send) => send.status === 'paused');
    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 1 });
    await app.handlers['senders:update']({ id: sender.id, delayMs: 0 });
    await app.handlers['sends:resume']({ id: started.id });
    await until(started.id, (send) => send.pauseReason === 'dailyLimit');
    // Started at 08:00 in Kolkata (the computer's zone): 08:00 the next day.
    expect(await app.handlers['sends:get']({ id: started.id })).toMatchObject({
      schedule: 'carryingOn',
      scheduledFor: '2027-03-02T02:30:00.000Z',
    });
    expect(notify).not.toHaveBeenCalled();

    // "Don't carry on", then back on: the time goes and comes back.
    expect(
      await app.handlers['sends:setCarryOn']({ id: started.id, carryOn: false }),
    ).toMatchObject({ schedule: null, scheduledFor: null, status: 'paused', carryOn: false });
    expect(await app.handlers['sends:setCarryOn']({ id: started.id, carryOn: true })).toMatchObject(
      { schedule: 'carryingOn', scheduledFor: '2027-03-02T02:30:00.000Z' },
    );

    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 50 });
    await at(Date.parse('2027-03-02T02:30:00Z'));
    // It started again by itself (the wait between emails stays as the send was made with).
    await vi.waitFor(() => {
      expect(delivered).toHaveLength(2);
    });
    await app.handlers['sends:stop']({ id: started.id });
    await until(started.id, (send) => send.status === 'stopped');
    expect(sentTo()).toEqual(PEOPLE.slice(0, 2));
  });

  it('a list longer than the day allows can be scheduled: the limit is not a mistake', async () => {
    const { account, sender } = await newAccount();
    await app.handlers['accounts:update']({ id: account.id, dailyLimit: 2 });
    const input = await choices(sender.id, PEOPLE);
    const check = await app.handlers['recipients:check'](input);
    expect(check.problems.find((problem) => problem.id === 'overDailyLimit')).toMatchObject({
      severity: 'worthALook',
      rows: [4],
      values: { count: 3, remaining: 2, perDay: 2, days: 2 },
    });
    const made = await app.handlers['sends:schedule']({ ...input, when: AT_NINE, carryOn: true });
    await at(NINE);
    await until(made.id, (send) => send.status === 'paused');
    await at(NINE + DAY);
    await until(made.id, (send) => send.status === 'finished');
    expect(sentTo()).toEqual(PEOPLE);
  });
});
