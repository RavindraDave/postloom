import { createRepositories, listBackups, openDatabase, type OpenedDatabase } from '@postloom/db';
import type { OutgoingEmail, SmtpAccountConfig } from '@postloom/email';
import { AppError } from '@postloom/core';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSmtpConfig } from './accounts';
import { createHandlers } from './handlers';
import type { IpcHandlers } from './ipc-router';
import type { SecretVault } from './secrets';

/**
 * Postmark signs in with one Server API Token as both name and password.
 * The token is a secret: it may exist only encrypted, never as the account's
 * sign-in name, which is plain text, shown in the app and kept in backups.
 */
const TOKEN = 'pm-7f3c9a1e-server-token';
const NEW_TOKEN = 'pm-0b5d2e88-newer-token';

/** Hides its text the way the keychain would, so plain text in a file means a leak. */
const scramblingVault: SecretVault = {
  protection: () => 'keychain',
  encrypt: (text) => new TextEncoder().encode(text).map((byte) => byte ^ 0x5a),
  decrypt: (cipher) => new TextDecoder().decode(cipher.map((byte) => byte ^ 0x5a)),
};

const postmark = {
  name: 'Receipts',
  provider: 'postmark' as const,
  host: 'smtp.postmarkapp.com',
  port: 587,
  security: 'starttls' as const,
  address: 'hello@brightlane.example',
};

let dir: string;
let backupDir: string;
let opened: OpenedDatabase;
let repos: ReturnType<typeof createRepositories>;
let handlers: IpcHandlers;
let verify: ReturnType<typeof vi.fn<(config: SmtpAccountConfig) => Promise<void>>>;
let send: ReturnType<
  typeof vi.fn<
    (
      config: SmtpAccountConfig,
      email: OutgoingEmail,
    ) => Promise<{ messageId: string; accepted: string[]; rejected: string[] }>
  >
>;
let saved: string;
const responses: unknown[] = [];

/** Calls a handler and keeps what it returned or threw: everything the screen could see. */
async function call<T>(result: Promise<T>): Promise<T> {
  try {
    const value = await result;
    responses.push(value);
    return value;
  } catch (error) {
    responses.push(error instanceof AppError ? error.toShape() : String(error));
    throw error;
  }
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'postloom-key-'));
  backupDir = join(dir, 'backups');
  opened = await openDatabase({ file: join(dir, 'postloom.sqlite'), backupDir });
  repos = createRepositories(opened.db);
  verify = vi.fn(() => Promise.resolve());
  send = vi.fn(() => Promise.resolve({ messageId: '<1@test>', accepted: [], rejected: [] }));
  saved = '';
  responses.length = 0;
  handlers = createHandlers({
    appInfo: { name: 'Postloom', version: '0.1.0', platform: 'linux' },
    repos,
    vault: scramblingVault,
    smtp: { verify, send },
    saveFile: (name, content) => {
      saved = content;
      return Promise.resolve(name);
    },
  });
});
afterEach(async () => {
  await opened.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Every byte Postloom has on disk: the database, its journal files and all backups. */
function everythingOnDisk(): Buffer {
  const files = [
    ...readdirSync(dir)
      .filter((name) => name.startsWith('postloom.sqlite'))
      .map((name) => join(dir, name)),
    ...readdirSync(backupDir).map((name) => join(backupDir, name)),
  ];
  expect(files.length).toBeGreaterThan(1);
  return Buffer.concat(files.map((file) => readFileSync(file)));
}

describe('Postmark: a token that is both sign-in name and password', () => {
  it('signs in with the token as both, and keeps it only as the encrypted secret', async () => {
    // Even if the screen sent the token as the sign-in name, it is not kept as one.
    const account = await call(
      handlers['accounts:create']({ ...postmark, username: TOKEN, password: TOKEN }),
    );
    expect(verify).toHaveBeenLastCalledWith(
      expect.objectContaining({ username: TOKEN, password: TOKEN }),
    );
    expect(account).toMatchObject({ username: 'key', address: 'hello@brightlane.example' });
    expect((await repos.accounts.get(account.id)).username).toBe('key');

    // Sending: the test email, a template test and real sends all read this one config.
    await call(handlers['accounts:sendTestEmail']({ id: account.id }));
    expect(send.mock.calls[0]?.[0]).toMatchObject({ username: TOKEN, password: TOKEN });
    expect(send.mock.calls[0]?.[1]).toMatchObject({
      from: { address: 'hello@brightlane.example' },
      to: ['hello@brightlane.example'],
    });
    const stored = await repos.accounts.get(account.id);
    expect(await loadSmtpConfig(stored, { repos, vault: scramblingVault })).toMatchObject({
      username: TOKEN,
      password: TOKEN,
    });
    await call(handlers['accounts:test']({ id: account.id }));
    expect(verify).toHaveBeenLastCalledWith(
      expect.objectContaining({ username: TOKEN, password: TOKEN }),
    );

    // Editing: a sign-in name sent by the screen is ignored, and other details re-check with the token.
    await call(
      handlers['accounts:update']({ id: account.id, username: TOKEN, name: 'Renamed', port: 2525 }),
    );
    expect((await repos.accounts.get(account.id)).username).toBe('key');
    expect(verify).toHaveBeenLastCalledWith(
      expect.objectContaining({ port: 2525, username: TOKEN, password: TOKEN }),
    );

    // A new token replaces both at once.
    await call(handlers['accounts:update']({ id: account.id, password: NEW_TOKEN }));
    expect(verify).toHaveBeenLastCalledWith(
      expect.objectContaining({ username: NEW_TOKEN, password: NEW_TOKEN }),
    );
    await call(handlers['accounts:sendTestEmail']({ id: account.id }));
    expect(send.mock.calls[1]?.[0]).toMatchObject({ username: NEW_TOKEN, password: NEW_TOKEN });

    // A refused token is not echoed back either.
    verify.mockRejectedValueOnce(
      new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.emailAuthFailed' }),
    );
    await expect(
      call(handlers['accounts:update']({ id: account.id, password: TOKEN })),
    ).rejects.toMatchObject({ code: 'EMAIL_AUTH_FAILED' });

    await call(handlers['accounts:list'](undefined));
    await call(handlers['app:exportDiagnostics'](undefined));
    opened.backupNow('manual');
    expect(listBackups(backupDir).length).toBeGreaterThan(0);

    // Nothing the screen was sent, nothing in diagnostics...
    const seen = JSON.stringify(responses) + saved;
    expect(saved).not.toBe('');
    // ...and nothing on disk holds either token in the clear.
    const disk = everythingOnDisk();
    for (const token of [TOKEN, NEW_TOKEN]) {
      expect(seen).not.toContain(token);
      expect(disk.includes(token)).toBe(false);
    }
    // The check is real: the address, which is not a secret, is found the same way.
    expect(disk.includes('hello@brightlane.example')).toBe(true);
  });
});
