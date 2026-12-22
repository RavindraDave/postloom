import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
} from '@postloom/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECKED_VERSION_KEY, checkSavedPasswords } from './saved-password-check';
import type { SecretVault } from './secrets';
import { fakeVault } from './test-fakes';

let opened: OpenedDatabase;
let repos: Repositories;
const notify = vi.fn();
const now = () => new Date('2026-12-22T08:00:00.000Z');
/** A Keychain that refuses, as macOS does when the person says "Deny" after an update. */
const refusing: SecretVault = {
  ...fakeVault(),
  decrypt: () => {
    throw new Error('denied');
  },
};

beforeEach(async () => {
  opened = await openDatabase({ file: ':memory:' });
  repos = createRepositories(opened.db);
  notify.mockReset();
});
afterEach(async () => {
  await opened.close();
});

/** An account with a saved password, and one send scheduled from it. */
async function scheduleOne(vault = fakeVault()) {
  const account = await repos.accounts.create({
    name: 'Office',
    provider: 'other',
    host: 'smtp.example.com',
    port: 587,
    security: 'starttls',
    username: 'office@example.com',
    address: 'office@example.com',
    dailyLimit: null,
    delayMs: null,
  });
  await repos.accounts.setSecret(account.id, vault.encrypt('app password'));
  const sender = await repos.senders.create({
    name: 'Accounts',
    emailAccountId: account.id,
    fromName: 'Asha',
    fromAddress: 'office@example.com',
    replyTo: null,
    defaultCc: null,
    defaultBcc: null,
    brandKitId: null,
    delayMs: null,
    signature: null,
  });
  const template = await repos.templates.create({
    name: 'Letter',
    subject: 'Hello',
    category: null,
    editorMode: 'write',
    document: { type: 'doc', content: [{ type: 'paragraph' }] },
    documentVersion: 1,
    defaultSenderProfileId: null,
  });
  const version = await repos.templates.snapshot(template.id, 'Sent');
  const send = await repos.sends.create({
    templateId: template.id,
    templateVersionId: version.id,
    senderProfileId: sender.id,
    emailAccountId: account.id,
    settings: { delayMs: 0, dailyLimit: 450 },
    sourceFileName: 'people.csv',
    sourceFileSha256: 'abc',
    mapping: { to: 'Email' },
    recipients: [{ rowNo: 2, to: ['asha@example.com'], cc: [], bcc: [], values: {} }],
  });
  await repos.sends.schedule(
    send.id,
    { scheduledFor: '2026-12-23T09:00:00.000Z', zone: 'Europe/London' },
    { carryOn: false, fromAddress: 'office@example.com', startLocalTime: { hour: 9, minute: 0 } },
  );
  return send.id;
}

const check = (vault: SecretVault, version = '1.2.0') =>
  checkSavedPasswords({ repos, vault, version, now, notify });

describe('checking the saved passwords after an update', () => {
  it('asks for nothing when nothing is scheduled', async () => {
    const decrypt = vi.fn();
    expect(await check({ ...fakeVault(), decrypt })).toBe('notNeeded');
    expect(decrypt).not.toHaveBeenCalled();
    // Not ticked off: a schedule made later in this version is still checked once.
    expect(await repos.settings.get(CHECKED_VERSION_KEY, null)).toBeNull();
  });

  it('reads one saved password once per version, and leaves the schedules alone', async () => {
    const id = await scheduleOne();
    const vault = fakeVault();
    const decrypt = vi.spyOn(vault, 'decrypt');
    expect(await check(vault)).toBe('ok');
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect((await repos.sends.get(id)).missedAt).toBeNull();

    expect(await check(vault)).toBe('notNeeded');
    expect(decrypt).toHaveBeenCalledTimes(1);
    // The next version checks again.
    expect(await check(vault, '1.3.0')).toBe('ok');
    expect(decrypt).toHaveBeenCalledTimes(2);
    expect(notify).not.toHaveBeenCalled();
  });

  it('holds every schedule and says why when the passwords can not be read', async () => {
    const id = await scheduleOne();
    expect(await check(refusing)).toBe('held');
    const held = await repos.sends.get(id);
    // Still there, but it asks before going out: it will not start by itself.
    expect(held.missedAt).toBe('2026-12-22T08:00:00.000Z');
    expect(held.scheduledFor).toBe('2026-12-23T09:00:00.000Z');
    expect(await repos.sends.dueSends('2026-12-23T09:05:00.000Z')).toEqual([]);
    expect(notify).toHaveBeenCalledWith(
      'Scheduled sends are on hold',
      expect.stringContaining("couldn't read your saved passwords"),
    );
    // Checked again at the next start, in case access was allowed meanwhile.
    expect(await repos.settings.get(CHECKED_VERSION_KEY, null)).toBeNull();
  });

  it('does not count a send that is already waiting for an answer', async () => {
    const id = await scheduleOne();
    await repos.sends.markMissed(id, '2026-12-22T07:00:00.000Z');
    const decrypt = vi.fn();
    expect(await check({ ...fakeVault(), decrypt })).toBe('notNeeded');
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('has nothing to read when no account saved a password', async () => {
    const id = await scheduleOne();
    const account = (await repos.accounts.list())[0]!;
    await repos.accounts.setSecret(account.id, null);
    expect(await check(refusing)).toBe('ok');
    expect((await repos.sends.get(id)).missedAt).toBeNull();
  });
});
