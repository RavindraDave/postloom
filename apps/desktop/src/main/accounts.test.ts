import { createRepositories, openDatabase, type OpenedDatabase } from '@postloom/db';
import type { OutgoingEmail, SmtpAccountConfig } from '@postloom/email';
import { AppError } from '@postloom/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountHandlers } from './accounts';
import { fakeVault } from './test-fakes';

let opened: OpenedDatabase;
let repos: ReturnType<typeof createRepositories>;
let verify: ReturnType<typeof vi.fn<(config: SmtpAccountConfig) => Promise<void>>>;
let send: ReturnType<
  typeof vi.fn<
    (
      config: SmtpAccountConfig,
      email: OutgoingEmail,
    ) => Promise<{
      messageId: string;
      accepted: string[];
      rejected: string[];
    }>
  >
>;
let handlers: ReturnType<typeof createAccountHandlers>;

const gmail = {
  name: 'Office Gmail',
  provider: 'gmail' as const,
  host: 'smtp.gmail.com',
  port: 587,
  security: 'starttls' as const,
  username: 'office@example.com',
  address: 'office@example.com',
  password: 'abcd efgh ijkl mnop',
};

beforeEach(async () => {
  opened = await openDatabase({ file: ':memory:' });
  repos = createRepositories(opened.db);
  verify = vi.fn(() => Promise.resolve());
  send = vi.fn(() => Promise.resolve({ messageId: '<1@test>', accepted: [], rejected: [] }));
  handlers = createAccountHandlers({
    repos,
    vault: fakeVault(),
    extraCa: 'TEST-CA',
    smtp: { verify, send },
  });
});
afterEach(async () => {
  await opened.close();
});

describe('email accounts', () => {
  it('signs in before saving, and never returns the password', async () => {
    const account = await handlers['accounts:create'](gmail);

    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({ password: gmail.password, extraCa: 'TEST-CA' }),
    );
    expect(account).toMatchObject({
      name: 'Office Gmail',
      hasPassword: true,
      senderCount: 0,
      lastTestOk: true,
    });
    expect(JSON.stringify(account)).not.toContain('abcd');
    expect(JSON.stringify(await handlers['accounts:list'](undefined))).not.toContain('abcd');
    // Stored encrypted, not as plain text.
    const cipher = await repos.accounts.getSecret(account.id);
    expect(new TextDecoder().decode(cipher ?? new Uint8Array())).toBe(`sealed:${gmail.password}`);
  });

  it('tests a connection before saving, trusting the extra CA', async () => {
    const { host, port, security, username, password } = gmail;
    const connection = { host, port, security, username, password };
    await handlers['accounts:testConnection'](connection);
    expect(verify).toHaveBeenCalledWith({ ...connection, extraCa: 'TEST-CA' });
  });

  it('records the result of testing a saved account', async () => {
    const { id } = await handlers['accounts:create'](gmail);

    const ok = await handlers['accounts:test']({ id });
    expect(ok.lastTestOk).toBe(true);
    expect(verify).toHaveBeenLastCalledWith(
      expect.objectContaining({ password: gmail.password, extraCa: 'TEST-CA' }),
    );

    verify.mockRejectedValueOnce(
      new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.emailAuthFailed' }),
    );
    await expect(handlers['accounts:test']({ id })).rejects.toMatchObject({
      code: 'EMAIL_AUTH_FAILED',
    });
    expect((await repos.accounts.get(id)).lastTestOk).toBe(false);
  });

  it('does not save an account whose sign-in fails', async () => {
    verify.mockRejectedValueOnce(
      new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.emailAuthFailed' }),
    );
    await expect(handlers['accounts:create'](gmail)).rejects.toMatchObject({
      code: 'EMAIL_AUTH_FAILED',
    });
    expect(await handlers['accounts:list'](undefined)).toEqual([]);
  });

  it('keeps the old password when a new one does not work', async () => {
    const { id } = await handlers['accounts:create'](gmail);
    verify.mockRejectedValueOnce(
      new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.emailAuthFailed' }),
    );
    await expect(handlers['accounts:update']({ id, password: 'wrong' })).rejects.toMatchObject({
      code: 'EMAIL_AUTH_FAILED',
    });
    await handlers['accounts:test']({ id });
    expect(verify).toHaveBeenLastCalledWith(expect.objectContaining({ password: gmail.password }));
  });

  it('re-checks the sign-in when server details change', async () => {
    const { id } = await handlers['accounts:create'](gmail);
    verify.mockClear();
    await handlers['accounts:update']({ id, port: 465, security: 'tls' });
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({ port: 465, security: 'tls', password: gmail.password }),
    );
  });

  it('changes the password only when a new one is given', async () => {
    const { id } = await handlers['accounts:create'](gmail);
    await handlers['accounts:update']({ id, name: 'Main Gmail' });
    await handlers['accounts:test']({ id });
    expect(verify).toHaveBeenLastCalledWith(expect.objectContaining({ password: gmail.password }));

    const updated = await handlers['accounts:update']({ id, password: 'new pass' });
    expect(updated.name).toBe('Main Gmail');
    await handlers['accounts:test']({ id });
    expect(verify).toHaveBeenLastCalledWith(expect.objectContaining({ password: 'new pass' }));
  });

  it('sends a test email to the account itself by default', async () => {
    const { id } = await handlers['accounts:create'](gmail);

    expect(await handlers['accounts:sendTestEmail']({ id })).toEqual({
      sentTo: 'office@example.com',
    });
    const [, email] = send.mock.calls[0] ?? [];
    expect(email).toMatchObject({
      to: ['office@example.com'],
      subject: 'Postloom test email',
      from: { address: 'office@example.com' },
    });
    expect(email?.html).toContain('It works!');
    expect(email?.text).toContain('It works!');

    await handlers['accounts:sendTestEmail']({ id, to: 'friend@example.com' });
    expect(send.mock.calls[1]?.[1].to).toEqual(['friend@example.com']);
  });

  it('keeps to the daily limit when many test emails are asked for at once', async () => {
    const { id } = await handlers['accounts:create'](gmail);
    await handlers['accounts:update']({ id, dailyLimit: 2 });
    const asked = Array.from({ length: 6 }, () => handlers['accounts:sendTestEmail']({ id }));
    const results = await Promise.allSettled(asked);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('counts test emails towards the daily limit, and stops at it', async () => {
    const { id } = await handlers['accounts:create'](gmail);
    await handlers['accounts:update']({ id, dailyLimit: 2 });
    await handlers['accounts:sendTestEmail']({ id });
    send.mockRejectedValueOnce(new Error('refused'));
    await expect(handlers['accounts:sendTestEmail']({ id })).rejects.toThrow();
    // The refused one didn't count.
    await handlers['accounts:sendTestEmail']({ id });
    await expect(handlers['accounts:sendTestEmail']({ id })).rejects.toMatchObject({
      messageKey: 'errors.testOverDailyLimit',
    });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('keeps the sending address apart from a sign-in name like "apikey"', async () => {
    const account = await handlers['accounts:create']({
      name: 'Newsletters',
      provider: 'sendgrid',
      host: 'smtp.sendgrid.net',
      port: 587,
      security: 'starttls',
      username: 'apikey',
      address: 'hello@brightlane.example',
      password: 'a-secret-key',
    });
    expect(account).toMatchObject({ username: 'apikey', address: 'hello@brightlane.example' });
    // Signs in with the name, and stores the key exactly as a password is stored.
    expect(verify).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'apikey', password: 'a-secret-key' }),
    );
    const cipher = await repos.accounts.getSecret(account.id);
    expect(new TextDecoder().decode(cipher ?? new Uint8Array())).toBe('sealed:a-secret-key');
    expect(JSON.stringify(await handlers['accounts:list'](undefined))).not.toContain(
      'a-secret-key',
    );

    expect(await handlers['accounts:sendTestEmail']({ id: account.id })).toEqual({
      sentTo: 'hello@brightlane.example',
    });
    const [config, email] = send.mock.calls[0] ?? [];
    expect(config).toMatchObject({ username: 'apikey', password: 'a-secret-key' });
    expect(email).toMatchObject({
      to: ['hello@brightlane.example'],
      from: { address: 'hello@brightlane.example' },
    });
  });

  it('sends from the sign-in name on an account saved before addresses were kept', async () => {
    // What migration 0007 leaves for an older account: no address of its own.
    const old = await repos.accounts.create({
      name: 'Older account',
      provider: 'other',
      host: 'mail.example.com',
      port: 465,
      security: 'tls',
      username: 'me@example.com',
      dailyLimit: null,
      delayMs: null,
    });
    await repos.accounts.setSecret(old.id, new TextEncoder().encode('sealed:pw'));
    const [listed] = await handlers['accounts:list'](undefined);
    expect(listed).toMatchObject({ username: 'me@example.com', address: 'me@example.com' });
    expect(await handlers['accounts:sendTestEmail']({ id: old.id })).toEqual({
      sentTo: 'me@example.com',
    });
  });

  describe('editing', () => {
    it('changes the name, limit and wait without signing in again', async () => {
      const { id } = await handlers['accounts:create'](gmail);
      verify.mockClear();
      const edited = await handlers['accounts:update']({
        id,
        name: 'Front desk',
        dailyLimit: 200,
        delayMs: 5000,
      });
      expect(edited).toMatchObject({ name: 'Front desk', dailyLimit: 200, delayMs: 5000 });
      expect(verify).not.toHaveBeenCalled();
      // Emptied again: back to the setting from Settings.
      expect(
        await handlers['accounts:update']({ id, dailyLimit: null, delayMs: null }),
      ).toMatchObject({ dailyLimit: null, delayMs: null });
    });

    it('never sends the saved password to a different server', async () => {
      const { id } = await handlers['accounts:create'](gmail);
      verify.mockClear();
      await expect(
        handlers['accounts:update']({ id, host: 'smtp.elsewhere.example' }),
      ).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        messageKey: 'errors.passwordNeededForNewServer',
      });
      expect(verify).not.toHaveBeenCalled();
      expect((await repos.accounts.get(id)).host).toBe('smtp.gmail.com');

      // Typed again, it is checked against the new server before anything is saved.
      verify.mockRejectedValueOnce(
        new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.emailAuthFailed' }),
      );
      await expect(
        handlers['accounts:update']({
          id,
          host: 'smtp.elsewhere.example',
          password: 'typed again',
        }),
      ).rejects.toMatchObject({ code: 'EMAIL_AUTH_FAILED' });
      expect((await repos.accounts.get(id)).host).toBe('smtp.gmail.com');

      await handlers['accounts:update']({
        id,
        host: 'smtp.elsewhere.example',
        password: 'typed again',
      });
      expect(verify).toHaveBeenLastCalledWith(
        expect.objectContaining({ host: 'smtp.elsewhere.example', password: 'typed again' }),
      );
      expect((await repos.accounts.get(id)).host).toBe('smtp.elsewhere.example');
      // The same server written differently is not a different server.
      verify.mockClear();
      await handlers['accounts:update']({ id, host: 'SMTP.Elsewhere.Example', name: 'Same' });
      expect(verify).not.toHaveBeenCalled();
    });

    it('changes nothing when the account was signed in while the server was being checked', async () => {
      const { id } = await handlers['accounts:create'](gmail);
      verify.mockImplementationOnce(async () => {
        // Signing in with Microsoft finishes in the meantime.
        await repos.accounts.update(id, { auth: 'microsoft', host: 'smtp.office365.com' });
      });
      await expect(
        handlers['accounts:update']({ id, host: 'smtp.elsewhere.example', password: 'new' }),
      ).rejects.toMatchObject({ messageKey: 'errors.accountChangedMeanwhile' });
      expect(await repos.accounts.get(id)).toMatchObject({
        auth: 'microsoft',
        host: 'smtp.office365.com',
      });
    });

    it('changes nothing when the keychain refuses the new password', async () => {
      const { id } = await handlers['accounts:create'](gmail);
      const locked = createAccountHandlers({
        repos,
        vault: {
          ...fakeVault(),
          encrypt: () => {
            throw new AppError({ code: 'UNEXPECTED', messageKey: 'errors.secretsUnavailable' });
          },
        },
        smtp: { verify, send },
      });
      await expect(
        locked['accounts:update']({ id, host: 'smtp.elsewhere.example', password: 'new one' }),
      ).rejects.toMatchObject({ messageKey: 'errors.secretsUnavailable' });
      // The old password is still only paired with the server it was saved for.
      expect((await repos.accounts.get(id)).host).toBe('smtp.gmail.com');
      await expect(locked['accounts:create']({ ...gmail, name: 'Another' })).rejects.toMatchObject({
        messageKey: 'errors.secretsUnavailable',
      });
      expect(await repos.accounts.list()).toHaveLength(1);
    });

    it('checks a new sign-in name on the same server with the saved password', async () => {
      const { id } = await handlers['accounts:create'](gmail);
      verify.mockClear();
      verify.mockRejectedValueOnce(
        new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.emailAuthFailed' }),
      );
      await expect(
        handlers['accounts:update']({ id, username: 'wrong@example.com' }),
      ).rejects.toMatchObject({ code: 'EMAIL_AUTH_FAILED' });
      expect((await repos.accounts.get(id)).username).toBe('office@example.com');

      await handlers['accounts:update']({ id, username: 'frontdesk@example.com' });
      expect(verify).toHaveBeenLastCalledWith(
        expect.objectContaining({
          host: 'smtp.gmail.com',
          username: 'frontdesk@example.com',
          password: gmail.password,
        }),
      );
    });

    it('moves the senders on the old address when asked, and leaves the others', async () => {
      const { id } = await handlers['accounts:create'](gmail);
      const sender = (fromAddress: string) =>
        handlers['senders:create']({
          name: fromAddress,
          emailAccountId: id,
          fromName: 'Asha',
          fromAddress,
        });
      const main = await sender('office@example.com');
      const alias = await sender('billing@example.com');
      verify.mockClear();

      // Left unticked: the senders keep the old address.
      await handlers['accounts:update']({ id, address: 'hello@example.com' });
      expect((await repos.senders.get(main.id)).fromAddress).toBe('office@example.com');
      await handlers['accounts:update']({ id, address: 'office@example.com' });

      const edited = await handlers['accounts:update']({
        id,
        address: 'hello@example.com',
        updateSenderAddresses: true,
      });
      expect(edited.address).toBe('hello@example.com');
      expect((await repos.senders.get(main.id)).fromAddress).toBe('hello@example.com');
      expect((await repos.senders.get(alias.id)).fromAddress).toBe('billing@example.com');
      // The address is not part of signing in.
      expect(verify).not.toHaveBeenCalled();
      expect(await handlers['accounts:sendTestEmail']({ id })).toEqual({
        sentTo: 'hello@example.com',
      });
    });

    it('lets a limit pass the provider’s figure only once that is confirmed', async () => {
      const { id } = await handlers['accounts:create'](gmail);
      const sender = await handlers['senders:create']({
        name: 'Office',
        emailAccountId: id,
        fromName: 'Asha',
        fromAddress: 'office@example.com',
      });
      const effective = async () =>
        (await handlers['senders:list'](undefined)).find((s) => s.id === sender.id)?.effective
          .dailyLimit;

      // Gmail's figure is 500. Asking for more without confirming is refused, and nothing changes.
      await expect(handlers['accounts:update']({ id, dailyLimit: 2000 })).rejects.toMatchObject({
        code: 'VALIDATION_FAILED',
        messageKey: 'errors.limitNeedsConfirmation',
      });
      expect((await repos.accounts.get(id)).dailyLimit).toBeNull();
      expect(await effective()).toEqual({ value: 450, source: 'app' });

      // Up to the figure needs no confirmation.
      await handlers['accounts:update']({ id, dailyLimit: 500 });
      expect(await effective()).toEqual({ value: 500, source: 'account' });

      const raised = await handlers['accounts:update']({
        id,
        dailyLimit: 2000,
        confirmLimitAboveProvider: true,
      });
      expect(raised).toMatchObject({ dailyLimit: 2000, limitAboveProviderConfirmed: true });
      expect(await effective()).toEqual({ value: 2000, source: 'account' });

      // Lower again is covered by what was confirmed; higher still asks again.
      await handlers['accounts:update']({ id, dailyLimit: 1500 });
      expect(await effective()).toEqual({ value: 1500, source: 'account' });
      await expect(handlers['accounts:update']({ id, dailyLimit: 5000 })).rejects.toMatchObject({
        messageKey: 'errors.limitNeedsConfirmation',
      });
      expect(await effective()).toEqual({ value: 1500, source: 'account' });
    });

    it('keeps the provider’s figure as the ceiling for a high limit nobody confirmed', async () => {
      // Written straight to the database (a restored backup, an older version): no confirmation recorded.
      const account = await repos.accounts.create({
        name: 'Unconfirmed',
        provider: 'gmail',
        host: 'smtp.gmail.com',
        port: 587,
        security: 'starttls',
        username: 'x@example.com',
        dailyLimit: 9000,
        delayMs: null,
      });
      await handlers['senders:create']({
        name: 'X',
        emailAccountId: account.id,
        fromName: 'X',
        fromAddress: 'x@example.com',
      });
      const [listed] = await handlers['accounts:list'](undefined);
      expect(listed).toMatchObject({ dailyLimit: 9000, limitAboveProviderConfirmed: false });
      const [sender] = await handlers['senders:list'](undefined);
      expect(sender?.effective.dailyLimit).toEqual({ value: 500, source: 'provider' });
      // Connecting can't sneak one in either.
      const created = await handlers['accounts:create']({ ...gmail, dailyLimit: 9000 });
      expect(created.limitAboveProviderConfirmed).toBe(false);
    });

    it('forgets a confirmation when the account is removed', async () => {
      const { id } = await handlers['accounts:create'](gmail);
      await handlers['accounts:update']({ id, dailyLimit: 2000, confirmLimitAboveProvider: true });
      expect(JSON.stringify(await repos.settings.all())).toContain(id);
      await handlers['accounts:delete']({ id });
      expect(JSON.stringify(await repos.settings.all())).not.toContain(id);
    });

    it('needs no confirmation where the provider has no figure', async () => {
      const { id } = await handlers['accounts:create']({ ...gmail, provider: 'other' });
      const edited = await handlers['accounts:update']({ id, dailyLimit: 20_000 });
      expect(edited).toMatchObject({ dailyLimit: 20_000, limitAboveProviderConfirmed: false });
    });
  });

  it('never sends what is saved now to a server the account has just moved away from', async () => {
    const account = await handlers['accounts:create'](gmail);
    verify.mockClear();
    const getSecret = repos.accounts.getSecret.bind(repos.accounts);
    vi.spyOn(repos.accounts, 'getSecret').mockImplementation(async (id) => {
      await repos.accounts.update(
        id,
        { host: 'smtp.new.example.com' },
        new TextEncoder().encode('sealed:for the new server'),
      );
      return getSecret(id);
    });
    await handlers['accounts:test']({ id: account.id }).catch(() => undefined);
    expect(verify).not.toHaveBeenCalled();
  });

  it('explains when the saved password is missing', async () => {
    const account = await repos.accounts.create({
      name: 'No password',
      provider: 'other',
      host: 'mail.example.com',
      port: 465,
      security: 'tls',
      username: 'me@example.com',
      dailyLimit: null,
      delayMs: null,
    });
    await expect(handlers['accounts:test']({ id: account.id })).rejects.toMatchObject({
      messageKey: 'errors.passwordMissing',
    });
  });

  it('reports how passwords are protected', async () => {
    expect(await handlers['app:getSecurity'](undefined)).toEqual({ secretProtection: 'keychain' });
  });

  it('refuses to delete an account that senders still use', async () => {
    const { id } = await handlers['accounts:create'](gmail);
    await handlers['senders:create']({
      name: 'Ravi at the office',
      emailAccountId: id,
      fromName: 'Ravi',
      fromAddress: 'office@example.com',
    });
    expect((await handlers['accounts:list'](undefined))[0]?.senderCount).toBe(1);
    await expect(handlers['accounts:delete']({ id })).rejects.toMatchObject({ code: 'IN_USE' });
  });
});

describe('senders', () => {
  it('inherits delay and daily limit, and says where they come from', async () => {
    const account = await handlers['accounts:create'](gmail);
    const sender = await handlers['senders:create']({
      name: 'Newsletter',
      emailAccountId: account.id,
      fromName: 'Club News',
      fromAddress: 'office@example.com',
    });

    expect(sender.effective).toEqual({
      delayMs: { value: 2000, source: 'app' },
      dailyLimit: { value: 450, source: 'app' },
    });

    await handlers['accounts:update']({ id: account.id, delayMs: 5000, dailyLimit: 100 });
    const [fromAccount] = await handlers['senders:list'](undefined);
    expect(fromAccount?.effective).toEqual({
      delayMs: { value: 5000, source: 'account' },
      dailyLimit: { value: 100, source: 'account' },
    });

    const own = await handlers['senders:update']({ id: sender.id, delayMs: 8000 });
    expect(own.effective.delayMs).toEqual({ value: 8000, source: 'sender' });
    expect(own.templateCount).toBe(0);
  });

  it('keeps a formatted sender signature, and forgets an emptied one', async () => {
    const signature = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph' as const,
          content: [
            { type: 'text' as const, text: 'Asha Kapoor', marks: [{ type: 'bold' as const }] },
          ],
        },
      ],
    };
    const account = await handlers['accounts:create'](gmail);
    const sender = await handlers['senders:create']({
      name: 'Accounts',
      emailAccountId: account.id,
      fromName: 'Asha Kapoor',
      fromAddress: 'asha@example.com',
      signature,
    });
    expect(sender.signature).toEqual(signature);

    const cleared = await handlers['senders:update']({
      id: sender.id,
      signature: { type: 'doc', content: [{ type: 'paragraph' }] },
    });
    expect(cleared.signature).toBeNull();
  });

  it('reads a signature saved as plain text', async () => {
    const account = await handlers['accounts:create'](gmail);
    const created = await handlers['senders:create']({
      name: 'Old',
      emailAccountId: account.id,
      fromName: 'Asha Kapoor',
      fromAddress: 'asha@example.com',
    });
    await repos.senders.update(created.id, { signature: 'Asha Kapoor\nAccounts' });
    const [sender] = (await handlers['senders:list'](undefined)).filter((s) => s.id === created.id);
    expect(sender?.signature?.content).toHaveLength(2);
  });

  it('uses the pace and limit from Settings when nothing closer sets them', async () => {
    await repos.settings.set('preferences', { delayMs: 4000, dailyLimit: 120 });
    const account = await handlers['accounts:create'](gmail);
    const sender = await handlers['senders:create']({
      name: 'Newsletter',
      emailAccountId: account.id,
      fromName: 'Club News',
      fromAddress: 'office@example.com',
    });
    expect(sender.effective).toEqual({
      delayMs: { value: 4000, source: 'app' },
      dailyLimit: { value: 120, source: 'app' },
    });
  });

  it('uses a stricter provider limit over the app default', async () => {
    const account = await handlers['accounts:create']({
      ...gmail,
      provider: 'outlook',
      host: 'smtp-mail.outlook.com',
    });
    const sender = await handlers['senders:create']({
      name: 'Outlook',
      emailAccountId: account.id,
      fromName: 'Me',
      fromAddress: 'office@example.com',
      replyTo: 'replies@example.com',
    });
    expect(sender.effective.dailyLimit).toEqual({ value: 300, source: 'provider' });
    expect(sender.replyTo).toBe('replies@example.com');
  });

  it('deletes a sender', async () => {
    const account = await handlers['accounts:create'](gmail);
    const sender = await handlers['senders:create']({
      name: 'Temp',
      emailAccountId: account.id,
      fromName: 'Me',
      fromAddress: 'office@example.com',
    });
    await handlers['senders:delete']({ id: sender.id });
    expect(await handlers['senders:list'](undefined)).toEqual([]);
    await handlers['accounts:delete']({ id: account.id });
    expect(await handlers['accounts:list'](undefined)).toEqual([]);
  });
});
