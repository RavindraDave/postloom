import { describe, expect, it } from 'vitest';
import {
  IPC_CHANNELS,
  ipcContract,
  MAX_DO_NOT_EMAIL_PAGE,
  MAX_DO_NOT_EMAIL_REASON,
  MAX_DO_NOT_EMAIL_TEXT,
  MAX_TEMPLATE_SOURCE_LENGTH,
} from './ipc';

describe('ipcContract', () => {
  it('uses "<area>:<action>" channel names', () => {
    for (const channel of IPC_CHANNELS) {
      expect(channel).toMatch(/^[a-z]+:[a-zA-Z]+$/);
    }
  });

  it('rejects oversized or empty template sources', () => {
    const schema = ipcContract['templates:renderPreview'].input;

    expect(schema.safeParse({ mjml: '' }).success).toBe(false);
    expect(schema.safeParse({ mjml: 'x'.repeat(MAX_TEMPLATE_SOURCE_LENGTH + 1) }).success).toBe(
      false,
    );
    expect(schema.safeParse({ mjml: '<mjml></mjml>' }).success).toBe(true);
  });

  it('takes only a real-looking date, time and zone name for a scheduled send', () => {
    const when = ipcContract['sends:previewTime'].input;
    const local = { year: 2027, month: 3, day: 1, hour: 9, minute: 0 };
    expect(when.safeParse({ local }).success).toBe(true);
    expect(when.safeParse({ local, zone: 'America/Argentina/Buenos_Aires' }).success).toBe(true);
    expect(when.safeParse({ local, zone: 'Etc/GMT+5' }).success).toBe(true);
    // Not a place for free text, a path or a clock of the screen's own.
    for (const zone of ['', 'Asia/Kolkata; rm', '../etc/passwd', 'a b', 'x'.repeat(65)]) {
      expect(when.safeParse({ local, zone }).success).toBe(false);
    }
    for (const wrong of [
      { ...local, month: 13 },
      { ...local, day: 0 },
      { ...local, hour: 24 },
      { ...local, minute: 60 },
      { ...local, hour: 9.5 },
      { ...local, year: '2027' },
    ]) {
      expect(when.safeParse({ local: wrong }).success).toBe(false);
    }

    const id = '11111111-1111-4111-8111-111111111111';
    expect(ipcContract['sends:changeTime'].input.safeParse({ id }).success).toBe(false);
    expect(ipcContract['sends:setCarryOn'].input.safeParse({ id, carryOn: 'yes' }).success).toBe(
      false,
    );
    expect(ipcContract['sends:scheduleOptions'].input.safeParse({ zone: 'UTC' }).success).toBe(
      false,
    );
  });

  it('rejects unexpected input for channels without input', () => {
    expect(ipcContract['app:getInfo'].input.safeParse({ path: '/etc/passwd' }).success).toBe(false);
  });

  it('bounds what can be added to the "Do not email" list in one go', () => {
    const schema = ipcContract['suppression:add'].input;
    expect(schema.safeParse({ text: '' }).success).toBe(false);
    expect(schema.safeParse({ text: 'a'.repeat(MAX_DO_NOT_EMAIL_TEXT + 1) }).success).toBe(false);
    expect(schema.safeParse({ text: 'a'.repeat(MAX_DO_NOT_EMAIL_TEXT) }).success).toBe(true);
    expect(
      schema.safeParse({ text: 'a@example.com', reason: 'x'.repeat(MAX_DO_NOT_EMAIL_REASON + 1) })
        .success,
    ).toBe(false);
    // A reason is one line of text.
    expect(schema.parse({ text: 'a@example.com', reason: ' Asked\r\nto  stop ' }).reason).toBe(
      'Asked to stop',
    );
  });

  it('bounds how much of the "Do not email" list is read at a time', () => {
    const schema = ipcContract['suppression:list'].input;
    expect(schema.safeParse({ search: '', offset: 0, limit: MAX_DO_NOT_EMAIL_PAGE }).success).toBe(
      true,
    );
    expect(
      schema.safeParse({ search: '', offset: 0, limit: MAX_DO_NOT_EMAIL_PAGE + 1 }).success,
    ).toBe(false);
    expect(schema.safeParse({ search: '', offset: -1, limit: 10 }).success).toBe(false);
    expect(schema.safeParse({ search: 'x'.repeat(101), offset: 0, limit: 10 }).success).toBe(false);
    expect(ipcContract['suppression:remove'].input.safeParse({ email: '' }).success).toBe(false);
    expect(
      ipcContract['sends:findPeople'].input.safeParse({ id: 's1', search: '  ' }).success,
    ).toBe(false);
  });

  describe('connecting an account', () => {
    const create = ipcContract['accounts:create'].input;
    const account = {
      name: 'Newsletters',
      provider: 'sendgrid',
      host: 'smtp.sendgrid.net',
      port: 587,
      security: 'starttls',
      username: 'apikey',
      address: 'hello@brightlane.example',
      password: 'a-key',
    };

    it('needs the address emails come from, which need not be the sign-in name', () => {
      expect(create.safeParse(account).success).toBe(true);
      expect(create.safeParse({ ...account, address: undefined }).success).toBe(false);
      expect(create.safeParse({ ...account, address: 'apikey' }).success).toBe(false);
      expect(
        create.safeParse({ ...account, address: 'a@b.example\r\nBcc: x@y.example' }).success,
      ).toBe(false);
    });

    it('still accepts every provider saved by earlier versions, and no unknown one', () => {
      for (const provider of ['gmail', 'outlook', 'yahoo', 'zoho', 'icloud', 'other']) {
        expect(create.safeParse({ ...account, provider }).success).toBe(true);
      }
      expect(create.safeParse({ ...account, provider: 'made-up' }).success).toBe(false);
    });

    it('only lets a server name through, whatever was typed for the region', () => {
      for (const host of ['email-smtp.eu-west-1.amazonaws.com', 'smtp.eu.mailgun.org']) {
        expect(create.safeParse({ ...account, host }).success).toBe(true);
      }
      for (const host of [
        'evil.example/x',
        'user@evil.example',
        'a b',
        'smtp.example.com:25',
        '',
      ]) {
        expect(create.safeParse({ ...account, host }).success).toBe(false);
      }
    });

    it('edits only what is given, and never the provider', () => {
      const update = ipcContract['accounts:update'].input;
      expect(update.parse({ id: 'a1', name: 'Renamed' })).toEqual({ id: 'a1', name: 'Renamed' });
      expect(update.parse({ id: 'a1', provider: 'gmail', dailyLimit: null })).toEqual({
        id: 'a1',
        dailyLimit: null,
      });
      expect(
        update.safeParse({ id: 'a1', dailyLimit: 2000, confirmLimitAboveProvider: true }).success,
      ).toBe(true);
      for (const bad of [
        { dailyLimit: 0 },
        { dailyLimit: 100_001 },
        { delayMs: -1 },
        { address: 'not an address' },
        { host: 'evil.example/x' },
        { confirmLimitAboveProvider: 'yes' },
      ]) {
        expect(update.safeParse({ id: 'a1', ...bad }).success).toBe(false);
      }
    });

    it('shows an older account whose sign-in name stood in for its address', () => {
      const listed = ipcContract['accounts:list'].output.safeParse([
        {
          ...account,
          password: undefined,
          id: 'a1',
          address: 'apikey',
          auth: 'password',
          hasPassword: true,
          dailyLimit: null,
          delayMs: null,
          lastTestedAt: null,
          lastTestOk: null,
          senderCount: 0,
          limitAboveProviderConfirmed: false,
        },
      ]);
      expect(listed.success).toBe(true);
    });
  });
});
