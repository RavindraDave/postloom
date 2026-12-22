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
});
