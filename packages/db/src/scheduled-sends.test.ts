import { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS } from './migrations';
import { nodeSqliteDialect } from './node-sqlite-dialect';
import { openDatabase, type OpenedDatabase } from './open';
import { createRepositories, type Repositories } from './repositories';
import type { NewSend } from './sends';
import { steppingClock, tempDir } from './test-helpers';

const NINE = '2027-03-01T09:00:00.000Z';
const BEFORE = '2027-03-01T08:59:59.999Z';
const AFTER = '2027-03-01T09:00:30.000Z';
const KOLKATA = 'Asia/Kolkata';

let cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

async function seed(repos: Repositories, people = 3): Promise<NewSend> {
  const account = await repos.accounts.create({
    name: 'Office',
    provider: 'gmail',
    host: 'smtp.gmail.com',
    port: 587,
    security: 'starttls',
    username: 'asha@example.com',
    dailyLimit: null,
    delayMs: null,
  });
  const sender = await repos.senders.create({
    name: 'Asha',
    emailAccountId: account.id,
    fromName: 'Asha',
    fromAddress: 'asha@example.com',
    replyTo: null,
    defaultCc: null,
    defaultBcc: null,
    brandKitId: null,
    delayMs: null,
    signature: null,
  });
  const template = await repos.templates.create({
    name: 'Reminder',
    subject: 'Hello',
    category: null,
    editorMode: 'write',
    document: { type: 'doc', content: [{ type: 'paragraph' }] },
    documentVersion: 1,
    defaultSenderProfileId: null,
  });
  const version = await repos.templates.snapshot(template.id, 'Sent');
  return {
    templateId: template.id,
    templateVersionId: version.id,
    senderProfileId: sender.id,
    emailAccountId: account.id,
    settings: { delayMs: 2000, dailyLimit: 450 },
    sourceFileName: 'list.csv',
    sourceFileSha256: 'abc',
    mapping: { to: 'Email' },
    recipients: Array.from({ length: people }, (_, i) => ({
      rowNo: i + 2,
      to: [`person${String(i + 1)}@example.com`],
      cc: [],
      bcc: [],
      values: {},
    })),
  };
}

describe('scheduled sends', () => {
  let opened: OpenedDatabase;
  let repos: Repositories;
  let input: NewSend;

  beforeEach(async () => {
    opened = await openDatabase({ file: ':memory:' });
    cleanups.push(() => opened.close());
    let n = 0;
    repos = createRepositories(opened.db, { now: steppingClock(), newId: () => `id-${++n}` });
    input = await seed(repos);
  });

  const scheduledSend = async (scheduledFor = NINE) => {
    const send = await repos.sends.create(input);
    expect(
      await repos.sends.schedule(
        send.id,
        { scheduledFor, zone: KOLKATA },
        {
          carryOn: true,
          fromAddress: 'asha@example.com',
          startLocalTime: { hour: 14, minute: 30 },
        },
      ),
    ).toBe(true);
    return send;
  };

  it('has nothing scheduled on a new send', async () => {
    const send = await repos.sends.create(input);
    expect(send).toMatchObject({ scheduledFor: null, scheduledZone: null, missedAt: null });
    expect(send.settings.carryOn).toBeUndefined();
    expect(await repos.sends.dueSends('2099-01-01T00:00:00Z')).toEqual([]);
    expect(await repos.sends.scheduled()).toEqual([]);
  });

  it('makes a send already scheduled, in one go with its people', async () => {
    const send = await repos.sends.create({
      ...input,
      settings: { ...input.settings, carryOn: true, startLocalTime: { hour: 14, minute: 30 } },
      schedule: { scheduledFor: '2027-03-01T14:30:00+05:30', zone: KOLKATA },
    });
    expect(send).toMatchObject({
      status: 'ready',
      scheduledFor: NINE,
      scheduledZone: KOLKATA,
      missedAt: null,
      settings: { carryOn: true },
    });
    expect(await repos.sends.counts(send.id)).toMatchObject({ pending: 3 });
    expect((await repos.sends.dueSends(AFTER)).map((found) => found.id)).toEqual([send.id]);

    // A time that isn't one: nothing at all is made.
    await expect(
      repos.sends.create({ ...input, schedule: { scheduledFor: 'whenever', zone: KOLKATA } }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    // Nor when the people can't be stored: no send without its people, scheduled or not.
    await expect(
      repos.sends.create({
        ...input,
        schedule: { scheduledFor: NINE, zone: KOLKATA },
        recipients: [{ ...input.recipients[0]!, values: { loop: 1n as unknown as string } }],
      }),
    ).rejects.toThrow();
    expect((await repos.sends.list()).map((found) => found.id)).toEqual([send.id]);
  });

  it('schedules a send that has not started, with the choices made for it', async () => {
    const send = await scheduledSend('2027-03-01T14:30:00+05:30');
    expect(await repos.sends.get(send.id)).toMatchObject({
      status: 'ready',
      scheduledFor: NINE,
      scheduledZone: KOLKATA,
      missedAt: null,
      settings: {
        delayMs: 2000,
        dailyLimit: 450,
        carryOn: true,
        fromAddress: 'asha@example.com',
        startLocalTime: { hour: 14, minute: 30 },
      },
    });
    expect((await repos.sends.scheduled()).map((found) => found.id)).toEqual([send.id]);
  });

  it('does not schedule twice, or once the send has started, stopped or finished', async () => {
    const send = await scheduledSend();
    expect(await repos.sends.schedule(send.id, { scheduledFor: AFTER, zone: 'UTC' })).toBe(false);
    expect((await repos.sends.get(send.id)).scheduledFor).toBe(NINE);

    for (const status of ['sending', 'paused', 'stopped', 'finished'] as const) {
      const other = await repos.sends.create(input);
      await repos.sends.setStatus(other.id, status, 'user');
      expect(await repos.sends.schedule(other.id, { scheduledFor: NINE, zone: 'UTC' })).toBe(false);
      expect((await repos.sends.get(other.id)).scheduledFor).toBeNull();
    }
    await expect(
      repos.sends.schedule('nope', { scheduledFor: NINE, zone: 'UTC' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses a time that is not a time', async () => {
    const send = await repos.sends.create(input);
    await expect(
      repos.sends.schedule(send.id, { scheduledFor: 'tomorrow-ish', zone: 'UTC' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(repos.sends.claimDue(send.id, '')).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('lists what is due, earliest first, and nothing before its time', async () => {
    const later = await scheduledSend('2027-03-01T09:00:20.000Z');
    const first = await scheduledSend(NINE);
    expect(await repos.sends.dueSends(BEFORE)).toEqual([]);
    expect((await repos.sends.dueSends(NINE)).map((send) => send.id)).toEqual([first.id]);
    expect((await repos.sends.dueSends(AFTER)).map((send) => send.id)).toEqual([
      first.id,
      later.id,
    ]);
  });

  it('claims a due send once: it is then sending, with nothing scheduled', async () => {
    const send = await scheduledSend();
    expect(await repos.sends.claimDue(send.id, BEFORE)).toBe(false);
    expect((await repos.sends.get(send.id)).status).toBe('ready');

    expect(await repos.sends.claimDue(send.id, AFTER)).toBe(true);
    expect(await repos.sends.get(send.id)).toMatchObject({
      status: 'sending',
      pauseReason: null,
      scheduledFor: null,
      // Kept, to show and to carry on in the zone the person chose.
      scheduledZone: KOLKATA,
      startedAt: AFTER,
    });
    expect(await repos.sends.claimDue(send.id, AFTER)).toBe(false);
    expect(await repos.sends.dueSends(AFTER)).toEqual([]);
  });

  it('gives a start to exactly one of many claims made at once', async () => {
    const send = await scheduledSend();
    const answers = await Promise.all(
      Array.from({ length: 25 }, () => repos.sends.claimDue(send.id, AFTER)),
    );
    expect(answers.filter(Boolean)).toHaveLength(1);
  });

  it('gives a start to exactly one of two connections to the same file', async () => {
    const tmp = tempDir();
    cleanups.push(tmp.cleanup);
    const file = join(tmp.dir, 'postloom.sqlite');
    const one = await openDatabase({ file, backupDir: join(tmp.dir, 'backups') });
    const two = await openDatabase({ file, backupDir: join(tmp.dir, 'backups') });
    cleanups.push(
      () => one.close(),
      () => two.close(),
    );
    const first = createRepositories(one.db);
    const second = createRepositories(two.db);

    const shared = await seed(first, 1);
    for (let round = 0; round < 20; round += 1) {
      const send = await first.sends.create(shared);
      await first.sends.schedule(send.id, { scheduledFor: NINE, zone: 'UTC' });
      const answers = await Promise.all([
        first.sends.claimDue(send.id, AFTER),
        second.sends.claimDue(send.id, AFTER),
        second.sends.claimDue(send.id, AFTER),
        first.sends.claimDue(send.id, AFTER),
      ]);
      expect(answers.filter(Boolean)).toHaveLength(1);
      expect((await second.sends.get(send.id)).status).toBe('sending');
    }
  });

  it('never claims a send that is missed, cancelled, held or already going', async () => {
    const missed = await scheduledSend();
    expect(await repos.sends.markMissed(missed.id, AFTER)).toBe(true);
    expect(await repos.sends.markMissed(missed.id, AFTER)).toBe(false);
    expect(await repos.sends.claimDue(missed.id, AFTER)).toBe(false);
    expect(await repos.sends.dueSends(AFTER)).toEqual([]);
    expect(await repos.sends.get(missed.id)).toMatchObject({
      status: 'ready',
      scheduledFor: NINE,
      missedAt: AFTER,
    });

    const cancelled = await scheduledSend();
    expect(await repos.sends.cancel(cancelled.id)).toBe(true);
    expect(await repos.sends.claimDue(cancelled.id, AFTER)).toBe(false);

    const held = await scheduledSend();
    await repos.sends.setStatus(held.id, 'paused', 'changed');
    expect(await repos.sends.get(held.id)).toMatchObject({ scheduledFor: null });
    expect(await repos.sends.claimDue(held.id, AFTER)).toBe(false);

    const going = await scheduledSend();
    await repos.sends.setStatus(going.id, 'sending');
    expect(await repos.sends.claimDue(going.id, AFTER)).toBe(false);
    expect(await repos.sends.markMissed(going.id, AFTER)).toBe(false);
  });

  it('moves a scheduled or missed send to a new time', async () => {
    const send = await scheduledSend();
    await repos.sends.markMissed(send.id, AFTER);
    expect(
      await repos.sends.reschedule(
        send.id,
        { scheduledFor: '2027-03-02T03:30:00Z', zone: 'Europe/London' },
        { hour: 3, minute: 30 },
      ),
    ).toBe(true);
    expect(await repos.sends.get(send.id)).toMatchObject({
      status: 'ready',
      scheduledFor: '2027-03-02T03:30:00.000Z',
      scheduledZone: 'Europe/London',
      missedAt: null,
      settings: { carryOn: true, startLocalTime: { hour: 3, minute: 30 }, dailyLimit: 450 },
    });
    // Without a new time of day, the one recorded stays.
    await repos.sends.reschedule(send.id, { scheduledFor: NINE, zone: KOLKATA });
    expect((await repos.sends.get(send.id)).settings.startLocalTime).toEqual({
      hour: 3,
      minute: 30,
    });

    // Nothing to move once it started or was cancelled.
    await repos.sends.claimDue(send.id, AFTER);
    expect(await repos.sends.reschedule(send.id, { scheduledFor: AFTER, zone: 'UTC' })).toBe(false);
    const plain = await repos.sends.create(input);
    expect(await repos.sends.reschedule(plain.id, { scheduledFor: AFTER, zone: 'UTC' })).toBe(
      false,
    );
  });

  it('cancelling stops a send that never started, and leaves a paused one paused', async () => {
    const fresh = await scheduledSend();
    expect(await repos.sends.cancel(fresh.id)).toBe(true);
    expect(await repos.sends.get(fresh.id)).toMatchObject({
      status: 'stopped',
      scheduledFor: null,
      missedAt: null,
    });
    expect(await repos.sends.cancel(fresh.id)).toBe(false);

    const carrying = await scheduledSend();
    await repos.sends.claimDue(carrying.id, AFTER);
    await repos.sends.setStatus(carrying.id, 'paused', 'dailyLimit');
    await repos.sends.carryOnAt(carrying.id, {
      scheduledFor: '2027-03-02T09:00:00Z',
      zone: KOLKATA,
    });
    expect(await repos.sends.cancel(carrying.id)).toBe(true);
    expect(await repos.sends.get(carrying.id)).toMatchObject({
      status: 'paused',
      pauseReason: 'dailyLimit',
      scheduledFor: null,
    });
  });

  describe('carrying on after the daily limit', () => {
    const tomorrow = { scheduledFor: '2027-03-02T09:00:00.000Z', zone: KOLKATA };

    it('is set only for a send whose person chose it', async () => {
      const chosen = await scheduledSend();
      await repos.sends.claimDue(chosen.id, AFTER);
      await repos.sends.setStatus(chosen.id, 'paused', 'dailyLimit');
      expect(await repos.sends.carryOnAt(chosen.id, tomorrow)).toBe(true);
      expect(await repos.sends.get(chosen.id)).toMatchObject({
        status: 'paused',
        pauseReason: 'dailyLimit',
        scheduledFor: tomorrow.scheduledFor,
      });
      // Already set: not moved by a second call.
      expect(await repos.sends.carryOnAt(chosen.id, { scheduledFor: AFTER, zone: 'UTC' })).toBe(
        false,
      );

      // Never by default: a send made without the choice.
      const plain = await repos.sends.create(input);
      await repos.sends.setStatus(plain.id, 'sending');
      await repos.sends.setStatus(plain.id, 'paused', 'dailyLimit');
      expect(await repos.sends.carryOnAt(plain.id, tomorrow)).toBe(false);
      expect((await repos.sends.get(plain.id)).scheduledFor).toBeNull();

      // Nor once the person said "Don't carry on".
      const changedMind = await scheduledSend();
      await repos.sends.claimDue(changedMind.id, AFTER);
      await repos.sends.setStatus(changedMind.id, 'paused', 'dailyLimit');
      await repos.sends.setCarryOn(changedMind.id, false);
      expect(await repos.sends.carryOnAt(changedMind.id, tomorrow)).toBe(false);
      await repos.sends.setCarryOn(changedMind.id, true);
      expect(await repos.sends.carryOnAt(changedMind.id, tomorrow)).toBe(true);
      await expect(repos.sends.setCarryOn('nope', true)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });

    it.each([
      'user',
      'auth',
      'connection',
      'interrupted',
      'sleep',
      'providerLimit',
      'smtpOff',
      'signInBlocked',
      'senderRefused',
      'sandbox',
      'accountBlocked',
      'ownMailboxFull',
      'refused',
      'changed',
    ] as const)('is never set for a send paused for another reason (%s)', async (reason) => {
      const send = await scheduledSend();
      await repos.sends.claimDue(send.id, AFTER);
      await repos.sends.setStatus(send.id, 'paused', reason);
      expect(await repos.sends.carryOnAt(send.id, tomorrow)).toBe(false);
      expect(await repos.sends.dueSends('2099-01-01T00:00:00Z')).toEqual([]);
    });

    it('starts again by the same claim, keeping when it first started', async () => {
      const send = await scheduledSend();
      await repos.sends.claimDue(send.id, AFTER);
      await repos.sends.setStatus(send.id, 'paused', 'dailyLimit');
      await repos.sends.carryOnAt(send.id, tomorrow);
      expect(await repos.sends.claimDue(send.id, '2027-03-02T09:00:05Z')).toBe(true);
      expect(await repos.sends.get(send.id)).toMatchObject({
        status: 'sending',
        pauseReason: null,
        scheduledFor: null,
        startedAt: AFTER,
      });
    });
  });

  it('ends what was scheduled when the send is started, paused or stopped by hand', async () => {
    for (const status of ['sending', 'paused', 'stopped', 'finished'] as const) {
      const send = await scheduledSend();
      await repos.sends.markMissed(send.id, AFTER);
      await repos.sends.setStatus(send.id, status, 'user');
      expect(await repos.sends.get(send.id)).toMatchObject({ scheduledFor: null, missedAt: null });
    }
  });

  it('after a crash between the claim and the first email, the send waits to be asked', async () => {
    const send = await scheduledSend();
    await repos.sends.claimDue(send.id, AFTER);
    // The app died here. At the next start:
    expect(await repos.sends.recoverInterrupted()).toEqual([send.id]);
    expect(await repos.sends.get(send.id)).toMatchObject({
      status: 'paused',
      pauseReason: 'interrupted',
      scheduledFor: null,
    });
    expect(await repos.sends.dueSends('2099-01-01T00:00:00Z')).toEqual([]);
    expect(await repos.sends.claimDue(send.id, '2099-01-01T00:00:00Z')).toBe(false);
    expect(await repos.sends.counts(send.id)).toMatchObject({ pending: 3, uncertain: 0 });
  });

  it('treats every schedule as missed after a backup is restored', async () => {
    const due = await scheduledSend();
    const future = await scheduledSend('2027-03-20T09:00:00Z');
    const carrying = await scheduledSend();
    await repos.sends.claimDue(carrying.id, AFTER);
    await repos.sends.setStatus(carrying.id, 'paused', 'dailyLimit');
    await repos.sends.carryOnAt(carrying.id, {
      scheduledFor: '2027-03-02T09:00:00Z',
      zone: KOLKATA,
    });
    const alreadyMissed = await scheduledSend();
    await repos.sends.markMissed(alreadyMissed.id, BEFORE);
    const plain = await repos.sends.create(input);

    const restoredAt = '2027-03-05T12:00:00.000Z';
    expect(await repos.sends.markAllMissed(restoredAt)).toEqual([due.id, carrying.id, future.id]);
    for (const id of [due.id, future.id, carrying.id]) {
      expect((await repos.sends.get(id)).missedAt).toBe(restoredAt);
      expect(await repos.sends.claimDue(id, '2099-01-01T00:00:00Z')).toBe(false);
    }
    expect((await repos.sends.get(alreadyMissed.id)).missedAt).toBe(BEFORE);
    expect((await repos.sends.get(plain.id)).missedAt).toBeNull();
    expect(await repos.sends.dueSends('2099-01-01T00:00:00Z')).toEqual([]);
    expect(await repos.sends.markAllMissed(restoredAt)).toEqual([]);
  });

  it('is never deleted with History, however old', async () => {
    const scheduled = await scheduledSend();
    const missed = await scheduledSend();
    await repos.sends.markMissed(missed.id, AFTER);
    const carrying = await scheduledSend();
    await repos.sends.claimDue(carrying.id, AFTER);
    await repos.sends.setStatus(carrying.id, 'paused', 'dailyLimit');
    await repos.sends.carryOnAt(carrying.id, {
      scheduledFor: '2027-03-02T09:00:00Z',
      zone: KOLKATA,
    });
    const held = await scheduledSend();
    await repos.sends.claimDue(held.id, AFTER);
    await repos.sends.setStatus(held.id, 'paused', 'changed');
    const done = await repos.sends.create(input);
    await repos.sends.setStatus(done.id, 'finished');
    const cancelled = await scheduledSend();
    await repos.sends.cancel(cancelled.id);

    // "Clear History" and a retention date far in the future.
    expect(await repos.sends.deleteFinished('2999-01-01T00:00:00.000Z')).toHaveLength(2);
    expect(await repos.sends.deleteFinished(null)).toEqual([]);
    const left = (await repos.sends.list()).map((send) => send.id).sort();
    expect(left).toEqual([scheduled.id, missed.id, carrying.id, held.id].sort());
    expect(await repos.sends.counts(scheduled.id)).toMatchObject({ pending: 3 });
  });
});

/** A database as the previous version of the app left it: migrated up to 0007, with sends in it. */
async function databaseBeforeSchedules(file: string): Promise<void> {
  const raw = new DatabaseSync(file);
  const db = new Kysely<unknown>({ dialect: nodeSqliteDialect(raw) });
  const before = Object.fromEntries(
    Object.entries(MIGRATIONS).filter(([name]) => name < '0008-scheduled-sends'),
  );
  const migrator = new Migrator({ db, provider: { getMigrations: () => Promise.resolve(before) } });
  const { error } = await migrator.migrateToLatest();
  if (error) throw error as Error;
  expect(
    (raw.prepare('PRAGMA table_info(sends)').all() as { name: string }[]).map((c) => c.name),
  ).not.toContain('scheduled_for');

  raw.exec(`
    insert into email_accounts (id, name, provider, auth, host, port, security, username, address, created_at, updated_at)
      values ('a1', 'Office', 'gmail', 'password', 'smtp.gmail.com', 587, 'starttls', 'asha@example.com', 'asha@example.com', 'then', 'then');
    insert into sender_profiles (id, name, email_account_id, from_name, from_address, created_at, updated_at)
      values ('s1', 'Asha', 'a1', 'Asha', 'asha@example.com', 'then', 'then');
    insert into templates (id, name, subject, editor_mode, document_json, document_version, created_at, updated_at)
      values ('t1', 'Reminder', 'Hello', 'write', '{}', 1, 'then', 'then');
    insert into template_versions (id, template_id, version_no, document_json, subject, created_at)
      values ('v1', 't1', 1, '{}', 'Hello', 'then');
  `);
  const insert = raw.prepare(
    `insert into sends
       (id, template_id, template_version_id, sender_profile_id, email_account_id, resolved_settings_json,
        source_file_name, source_file_sha256, column_mapping_json, status, pause_reason, created_at, started_at, finished_at)
     values (?, 't1', 'v1', 's1', 'a1', '{"delayMs":2000,"dailyLimit":450}', 'list.csv', 'abc', '{}', ?, ?, ?, ?, ?)`,
  );
  insert.run('ready-1', 'ready', null, '2026-12-01T09:00:00.000Z', null, null);
  insert.run(
    'limit-1',
    'paused',
    'dailyLimit',
    '2026-12-02T09:00:00.000Z',
    '2026-12-02T09:00:01.000Z',
    null,
  );
  insert.run(
    'done-1',
    'finished',
    null,
    '2026-12-03T09:00:00.000Z',
    '2026-12-03T09:00:01.000Z',
    '2026-12-03T09:05:00.000Z',
  );
  const person = raw.prepare(
    `insert into send_recipients (id, send_id, row_no, to_address, data_json, status, updated_at)
     values (?, ?, ?, ?, '{}', ?, 'then')`,
  );
  person.run('p1', 'ready-1', 2, 'one@example.com', 'pending');
  person.run('p2', 'limit-1', 2, 'two@example.com', 'sent');
  person.run('p3', 'limit-1', 3, 'three@example.com', 'pending');
  person.run('p4', 'done-1', 2, 'four@example.com', 'sent');
  await db.destroy();
}

describe('migration 0008: scheduled sends', () => {
  it('upgrades a database from the previous version, keeping every send as it was', async () => {
    const tmp = tempDir();
    cleanups.push(tmp.cleanup);
    const file = join(tmp.dir, 'postloom.sqlite');
    await databaseBeforeSchedules(file);

    const opened = await openDatabase({ file, backupDir: join(tmp.dir, 'backups') });
    cleanups.push(() => opened.close());
    expect(opened.applied).toEqual(['0008-scheduled-sends', '0009-prepared-sends', '0010-ai-apps']);
    expect(opened.backupPath).toMatch(/before-0008-scheduled-sends/);

    const repos = createRepositories(opened.db);
    const sends = new Map((await repos.sends.list()).map((send) => [send.id, send]));
    expect([...sends.keys()].sort()).toEqual(['done-1', 'limit-1', 'ready-1']);
    for (const send of sends.values()) {
      expect(send).toMatchObject({ scheduledFor: null, scheduledZone: null, missedAt: null });
      expect(send.settings).toEqual({ delayMs: 2000, dailyLimit: 450 });
    }
    expect(sends.get('limit-1')).toMatchObject({ status: 'paused', pauseReason: 'dailyLimit' });
    expect(await repos.sends.counts('limit-1')).toMatchObject({ sent: 1, pending: 1 });

    // Nothing starts by itself, and an old send paused at the limit doesn't carry on unasked.
    expect(await repos.sends.dueSends('2099-01-01T00:00:00Z')).toEqual([]);
    expect(await repos.sends.claimDue('ready-1', '2099-01-01T00:00:00Z')).toBe(false);
    expect(await repos.sends.carryOnAt('limit-1', { scheduledFor: NINE, zone: 'UTC' })).toBe(false);

    // And the new calls work on the old rows.
    expect(await repos.sends.schedule('ready-1', { scheduledFor: NINE, zone: KOLKATA })).toBe(true);
    expect((await repos.sends.dueSends(AFTER)).map((send) => send.id)).toEqual(['ready-1']);
    const indexes = await opened.db
      .selectFrom('sqlite_master' as never)
      .select('name' as never)
      .where('tbl_name' as never, '=', 'sends' as never)
      .where('type' as never, '=', 'index' as never)
      .execute();
    expect(indexes.map((index) => (index as { name: string }).name)).toContain(
      'sends_scheduled_for',
    );
  });
});
