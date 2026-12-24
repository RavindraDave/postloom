import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { listBackups, restoreBackup } from './backups';
import { openDatabase } from './open';
import { createRepositories } from './repositories';
import { tempDir } from './test-helpers';

let cleanup = () => {};
afterEach(() => cleanup());

async function setup() {
  const tmp = tempDir();
  cleanup = tmp.cleanup;
  const file = join(tmp.dir, 'postloom.sqlite');
  const backupDir = join(tmp.dir, 'backups');
  let clock = new Date('2026-09-24T09:00:00Z');
  const opened = await openDatabase({ file, backupDir, now: () => clock });
  const repos = createRepositories(opened.db);
  return {
    file,
    backupDir,
    opened,
    repos,
    setClock: (iso: string) => {
      clock = new Date(iso);
    },
  };
}

/** One send to one person; `status` null leaves it not started. */
async function insertSend(
  repos: ReturnType<typeof createRepositories>,
  accountId: string,
  status: 'finished' | 'paused' | null,
  who: string,
) {
  const sender = await repos.senders.create({
    name: 'Office',
    emailAccountId: accountId,
    fromName: 'A',
    fromAddress: 'a@example.com',
    replyTo: null,
    defaultCc: null,
    defaultBcc: null,
    brandKitId: null,
    delayMs: null,
    signature: null,
  });
  const template = await repos.templates.create({
    name: 'T',
    subject: 'S',
    category: null,
    editorMode: 'write',
    document: { type: 'doc', content: [] },
    documentVersion: 1,
    defaultSenderProfileId: null,
  });
  const version = await repos.templates.snapshot(template.id, 'Sent');
  const send = await repos.sends.create({
    templateId: template.id,
    templateVersionId: version.id,
    senderProfileId: sender.id,
    emailAccountId: accountId,
    settings: { delayMs: 0, dailyLimit: 10 },
    sourceFileName: 'list.csv',
    sourceFileSha256: 'x',
    mapping: {},
    recipients: [{ rowNo: 2, to: [who], cc: [], bcc: [], values: {}, attachments: [] }],
  });
  if (status) await repos.sends.setStatus(send.id, 'sending');
  if (status) await repos.sends.setStatus(send.id, status);
  return send.id;
}

describe('backups', () => {
  it('takes one daily backup per day and keeps the last 7', async () => {
    const { opened, backupDir, setClock } = await setup();

    expect(opened.ensureDailyBackup()).not.toBeNull();
    expect(opened.ensureDailyBackup()).toBeNull();

    for (let day = 25; day <= 34; day++) {
      const date = new Date(Date.UTC(2026, 8, day, 9));
      setClock(date.toISOString());
      opened.ensureDailyBackup();
    }

    const daily = listBackups(backupDir).filter((b) => b.kind === 'daily');
    expect(daily).toHaveLength(7);
    expect(daily[0]!.createdAt.toISOString()).toBe('2026-10-04T09:00:00.000Z');
    await opened.close();
  });

  it('lists backups newest first with their kind', async () => {
    const { opened, backupDir, setClock } = await setup();
    opened.backupNow('manual');
    setClock('2026-09-24T10:00:00Z');
    opened.backupNow('daily');

    const backups = listBackups(backupDir);
    expect(backups.map((b) => b.kind)).toEqual(['daily', 'manual']);
    expect(backups[0]!.sizeBytes).toBeGreaterThan(0);
    await opened.close();
  });

  it('ignores unrelated files in the backup folder', async () => {
    const { opened, backupDir } = await setup();
    opened.backupNow('manual');
    writeFileSync(join(backupDir, 'notes.txt'), 'hello');
    writeFileSync(join(backupDir, 'postloom-oops.sqlite'), 'x');

    expect(listBackups(backupDir)).toHaveLength(1);
    await opened.close();
  });

  it('restores a backup and keeps the replaced file', async () => {
    const { opened, repos, file } = await setup();
    await repos.settings.set('theme', 'light');
    const backup = opened.backupNow('manual');
    await repos.settings.set('theme', 'dark');
    await opened.close();

    const kept = restoreBackup(file, backup, new Date('2026-09-24T12:00:00Z'));
    expect(existsSync(kept)).toBe(true);

    const reopened = await openDatabase({ file, backupDir: join(file, '..', 'backups') });
    expect(await createRepositories(reopened.db).settings.get('theme', 'none')).toBe('light');
    await reopened.close();
  });

  it('brings back the "Do not email" list on restore, and forgets nobody added since', async () => {
    const { opened, repos, file } = await setup();
    await repos.suppression.add('Ben@Example.com', 'Asked to stop');
    const backup = opened.backupNow('manual');
    await repos.suppression.remove('ben@example.com');
    await repos.suppression.add('later@example.com', '');
    await opened.close();

    restoreBackup(file, backup, new Date('2026-09-24T12:00:00Z'));
    const reopened = await openDatabase({ file, backupDir: join(file, '..', 'backups') });
    expect(await createRepositories(reopened.db).suppression.list()).toEqual([
      expect.objectContaining({ email: 'ben@example.com', reason: 'Asked to stop' }),
      expect.objectContaining({ email: 'later@example.com' }),
    ]);
    await reopened.close();
  });

  it('refuses to restore a damaged backup', async () => {
    const { opened, file, backupDir } = await setup();
    await opened.close();
    mkdirSync(backupDir, { recursive: true });
    const bad = join(backupDir, 'postloom-manual-2026-09-24T09-00-00-000Z.sqlite');
    writeFileSync(bad, 'garbage'.repeat(100));
    const before = readFileSync(file);

    expect(() => restoreBackup(file, bad, new Date())).toThrow();
    expect(readFileSync(file).equals(before)).toBe(true);
  });
});

describe('private data in copies', () => {
  const account = {
    name: 'Office',
    provider: 'other' as const,
    host: 'smtp.example.com',
    port: 587,
    security: 'starttls' as const,
    username: 'a@example.com',
    dailyLimit: null,
    delayMs: null,
  };

  it('never leaves a backup that still has passwords in it', async () => {
    const { opened, backupDir } = await setup();
    mkdirSync(backupDir, { recursive: true });
    // Left behind by a crash half-way through a backup.
    const left = join(backupDir, 'postloom-manual-2026-09-23T09-00-00-000Z.sqlite.unfinished');
    writeFileSync(left, 'secret');
    expect(listBackups(backupDir)).toEqual([]);

    opened.backupNow('manual');
    expect(existsSync(left)).toBe(false);
    expect(readdirSync(backupDir)).toEqual(['postloom-manual-2026-09-24T09-00-00-000Z.sqlite']);
    await opened.close();
  });

  it('removes cleared sends from backups, kept databases and the files themselves', async () => {
    const { opened, repos, file } = await setup();
    const saved = await repos.accounts.create(account);
    const insert = (status: 'finished' | 'paused', who: string) =>
      insertSend(repos, saved.id, status, who);
    await insert('finished', 'cleared-person@example.com');
    await insert('paused', 'waiting-person@example.com');
    const later = await insert('paused', 'finished-later@example.com');
    const backup = opened.backupNow('manual');
    // The copies still have this one as unfinished.
    await repos.sends.setStatus(later, 'finished');
    if (process.platform !== 'win32') {
      for (const path of [file, backup, dirname(backup)]) {
        expect(statSync(path).mode & 0o077, path).toBe(0);
      }
    }
    const kept = `${file}.replaced-2026-09-20T09-00-00-000Z`;
    copyFileSync(backup, kept);

    const cleared = await repos.sends.deleteFinished(null);
    expect(cleared).toHaveLength(2);
    expect(opened.finishClearingHistory(null, cleared)).toEqual([]);

    for (const path of [backup, kept, file, `${file}-wal`]) {
      const bytes = existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
      expect(bytes.includes('cleared-person@example.com'), path).toBe(false);
    }
    expect(readFileSync(backup).includes('waiting-person@example.com')).toBe(true);
    await opened.close();
  });

  it('never treats people as not emailed yet after going back to a backup', async () => {
    const { opened, repos, file, backupDir } = await setup();
    const saved = await repos.accounts.create(account, Buffer.from('the-encrypted-password'));
    const going = await insertSend(repos, saved.id, 'paused', 'emailed-since@example.com');
    const waiting = await insertSend(repos, saved.id, null, 'never-started@example.com');
    await repos.usage.add(saved.id, '2026-09-24');
    const backup = opened.backupNow('manual');
    // The send carries on after the backup, and more goes out today.
    for (let n = 0; n < 4; n += 1) await repos.usage.add(saved.id, '2026-09-24');
    await opened.close();

    const kept = restoreBackup(file, backup, new Date('2026-09-24T12:00:00Z'));
    expect(readFileSync(kept).includes('the-encrypted-password')).toBe(false);
    expect(existsSync(`${file}.restoring`)).toBe(false);
    const reopened = await openDatabase({ file, backupDir });
    const after = createRepositories(reopened.db);
    expect(await after.sends.recipients(going)).toMatchObject([
      { status: 'uncertain', errorCode: 'restored' },
    ]);
    expect(await after.sends.recipients(waiting)).toMatchObject([{ status: 'pending' }]);
    expect(await after.usage.sentOn(saved.id, '2026-09-24')).toBe(5);
    await reopened.close();
  });

  it('says which copies it could not change', async () => {
    const { opened, backupDir } = await setup();
    mkdirSync(backupDir, { recursive: true });
    const bad = 'postloom-manual-2026-09-24T09-00-00-000Z.sqlite';
    writeFileSync(join(backupDir, bad), 'garbage'.repeat(100));
    expect(opened.finishClearingHistory(null, [])).toEqual([bad]);
    await opened.close();
  });
});
