import { MAX_DO_NOT_EMAIL_TEXT, type IpcResult } from '@postloom/contracts';
import { createRepositories, openDatabase, type OpenedDatabase } from '@postloom/db';
import type { OutgoingEmail, SendResult, SmtpAccountConfig } from '@postloom/email';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandlers } from './handlers';
import { registerIpcHandlers, type InvokeEvent, type IpcMainLike } from './ipc-router';
import { fakeVault } from './test-fakes';

type Listener = (event: InvokeEvent, ...args: unknown[]) => unknown;

let opened: OpenedDatabase;
let repos: ReturnType<typeof createRepositories>;
let listeners: Map<string, Listener>;
const onError = vi.fn();
const send = vi.fn<(config: SmtpAccountConfig, email: OutgoingEmail) => Promise<SendResult>>(() =>
  Promise.resolve({ messageId: '<1@test>', accepted: [], rejected: [] }),
);

beforeEach(async () => {
  opened = await openDatabase({ file: ':memory:' });
  let tick = 0;
  repos = createRepositories(opened.db, {
    now: () => new Date(Date.UTC(2026, 8, 25, 9, 0, tick++)),
  });
  listeners = new Map();
  onError.mockReset();
  send.mockClear();
  const ipcMain: IpcMainLike = { handle: (channel, listener) => listeners.set(channel, listener) };
  registerIpcHandlers(
    ipcMain,
    createHandlers({
      appInfo: { name: 'Postloom', version: '0.1.0', platform: 'linux' },
      repos,
      vault: fakeVault(),
      smtp: { verify: () => Promise.resolve(), send },
    }),
    { isTrustedUrl: (url) => url.startsWith('app://postloom/'), onError },
  );
});
afterEach(async () => {
  await opened.close();
});

/** Calls a channel the way the screen does: through the router and its checks. */
const call = async <T>(channel: string, input?: unknown): Promise<T> => {
  const result = (await listeners.get(channel)!(
    { senderFrame: { url: 'app://postloom/index.html', parent: null } },
    input,
  )) as IpcResult<T>;
  if (!result.ok) throw Object.assign(new Error(result.error.messageKey), result.error);
  return result.data;
};

interface Page {
  entries: { email: string; reason: string; addedAt: string }[];
  matching: number;
  total: number;
}
const list = (search = '', offset = 0, limit = 50) =>
  call<Page>('suppression:list', { search, offset, limit });

describe('the "Do not email" list', () => {
  it('starts empty', async () => {
    expect(await list()).toEqual({ entries: [], matching: 0, total: 0 });
  });

  it('adds one address with a reason, lower-cased, and shows it', async () => {
    expect(
      await call('suppression:add', { text: ' Ben@Example.com ', reason: ' Asked\nto stop ' }),
    ).toEqual({ added: 1, alreadyThere: 0, notValid: 0, notValidShown: [] });
    expect(await list()).toEqual({
      entries: [
        { email: 'ben@example.com', reason: 'Asked to stop', addedAt: '2026-09-25T09:00:00.000Z' },
      ],
      matching: 1,
      total: 1,
    });
  });

  it('adds several pasted at once and says what happened to each kind', async () => {
    await call('suppression:add', { text: 'cara@example.com' });
    const result = await call('suppression:add', {
      text: 'Ben Shah <ben@example.com>; CARA@example.com, dan@example.com\nnot-an-address eve@example.com ben@example.com',
    });
    expect(result).toEqual({
      added: 3,
      alreadyThere: 1,
      notValid: 1,
      notValidShown: ['not-an-address'],
    });
    expect((await list()).total).toBe(4);
    // No reason was given: it's kept empty, not made up.
    expect((await list('dan')).entries[0]).toMatchObject({ email: 'dan@example.com', reason: '' });
  });

  it('sends back only the first few pieces that were not addresses, shortened', async () => {
    const junk = Array.from({ length: 30 }, (_, i) => `word${String(i)}${'x'.repeat(150)}`);
    const result = await call<{ notValid: number; notValidShown: string[] }>('suppression:add', {
      text: junk.join(' '),
    });
    expect(result.notValid).toBe(30);
    expect(result.notValidShown).toHaveLength(20);
    expect(result.notValidShown.every((piece) => piece.length <= 100)).toBe(true);
  });

  it('refuses more text than the limit, an empty request, and extra fields it does not know', async () => {
    const refused = { code: 'VALIDATION_FAILED', messageKey: 'errors.validationFailed' };
    await expect(
      call('suppression:add', { text: 'a@example.com '.repeat(MAX_DO_NOT_EMAIL_TEXT / 10) }),
    ).rejects.toMatchObject(refused);
    await expect(call('suppression:add', { text: '' })).rejects.toMatchObject(refused);
    await expect(call('suppression:add', { text: ['a@example.com'] })).rejects.toMatchObject(
      refused,
    );
    await expect(list('', 0, 5_000)).rejects.toMatchObject(refused);
    await expect(call('suppression:remove', {})).rejects.toMatchObject(refused);
    expect((await list()).total).toBe(0);
  });

  it('takes the biggest paste allowed', async () => {
    const addresses = Array.from({ length: 4_000 }, (_, i) => `person${String(i)}@example.com`);
    const text = addresses.join('\n');
    expect(text.length).toBeLessThanOrEqual(MAX_DO_NOT_EMAIL_TEXT);
    expect(await call('suppression:add', { text })).toMatchObject({ added: 4_000, notValid: 0 });
    const page = await list('', 3_990, 50);
    expect(page).toMatchObject({ matching: 4_000, total: 4_000 });
    expect(page.entries).toHaveLength(10);
  });

  it('shows the newest first, a page at a time, and searches addresses and reasons', async () => {
    await call('suppression:add', { text: 'old@example.com', reason: 'Bounced' });
    await call('suppression:add', { text: 'mid@example.com' });
    await call('suppression:add', { text: 'new@example.org', reason: 'Asked to stop' });

    expect((await list('', 0, 2)).entries.map((entry) => entry.email)).toEqual([
      'new@example.org',
      'mid@example.com',
    ]);
    expect((await list('', 2, 2)).entries.map((entry) => entry.email)).toEqual(['old@example.com']);
    expect(await list('EXAMPLE.ORG')).toMatchObject({ matching: 1, total: 3 });
    expect((await list('bounced')).entries.map((entry) => entry.email)).toEqual([
      'old@example.com',
    ]);
    expect(await list('nobody')).toEqual({ entries: [], matching: 0, total: 3 });
  });

  it('removes an address, whatever the capitals, so the person can be emailed again', async () => {
    await call('suppression:add', { text: 'ben@example.com' });
    expect(await call('suppression:remove', { email: 'BEN@example.com' })).toEqual({ ok: true });
    expect(await repos.suppression.has('ben@example.com')).toBe(false);
    // Removing someone who isn't there is not an error.
    expect(await call('suppression:remove', { email: 'ben@example.com' })).toEqual({ ok: true });
  });

  it('never puts an address in an error or the log', async () => {
    await expect(
      call('suppression:add', { text: 'secret.person@example.com', reason: 'x'.repeat(500) }),
    ).rejects.toMatchObject({ messageKey: 'errors.validationFailed' });
    await opened.close();
    const failure = await call('suppression:add', { text: 'secret.person@example.com' }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(onError).toHaveBeenCalled();
    expect(JSON.stringify(failure)).not.toContain('secret.person');
    expect(JSON.stringify(onError.mock.calls.map(([, error]) => String(error)))).not.toContain(
      'secret.person',
    );
    // Reopen so the shared clean-up can close it.
    opened = await openDatabase({ file: ':memory:' });
  });
});

describe('test emails and the "Do not email" list', () => {
  const makeAccount = (changes: { username?: string } = {}) =>
    call<{ id: string }>('accounts:create', {
      name: 'Office',
      provider: 'other',
      host: 'smtp.example.com',
      port: 587,
      security: 'starttls',
      username: 'office@example.com',
      address: 'office@example.com',
      password: 'app password',
      ...changes,
    });

  it('refuses a test email to yourself by your address, not your sign-in name', async () => {
    const account = await makeAccount({ username: 'apikey' });
    await call('suppression:add', { text: 'office@example.com' });
    await expect(call('accounts:sendTestEmail', { id: account.id })).rejects.toMatchObject({
      messageKey: 'errors.onDoNotEmailList',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses a test email to someone on the list, and says why', async () => {
    const account = await makeAccount();
    await call('suppression:add', { text: 'ben@example.com' });
    await expect(
      call('accounts:sendTestEmail', { id: account.id, to: 'Ben@Example.com' }),
    ).rejects.toMatchObject({ messageKey: 'errors.onDoNotEmailList' });
    expect(send).not.toHaveBeenCalled();

    await call('accounts:sendTestEmail', { id: account.id, to: 'friend@example.com' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('refuses a test of a template to someone on the list, including yourself', async () => {
    const account = await makeAccount();
    const sender = await call<{ id: string }>('senders:create', {
      name: 'Accounts',
      emailAccountId: account.id,
      fromName: 'Asha Kapoor',
      fromAddress: 'office@example.com',
    });
    const template = await call<{ id: string }>('templates:create', {
      name: 'Reminder',
      subject: 'Hello',
    });
    await call('suppression:add', { text: 'office@example.com, ben@example.com' });
    for (const to of [undefined, 'ben@example.com']) {
      await expect(
        call('templates:sendTest', { id: template.id, senderId: sender.id, ...(to && { to }) }),
      ).rejects.toMatchObject({ messageKey: 'errors.onDoNotEmailList' });
    }
    expect(send).not.toHaveBeenCalled();
  });
});
