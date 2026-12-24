import { AppError } from '@postloom/core';
import { createRepositories, openDatabase, type OpenedDatabase } from '@postloom/db';
import type { OutgoingEmail, SmtpAccountConfig } from '@postloom/email';
import { STARTER_GALLERY } from '@postloom/editor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHandlers } from './handlers';
import type { IpcHandlers } from './ipc-router';
import { fakeVault } from './test-fakes';

let opened: OpenedDatabase;
let handlers: IpcHandlers;
let repos: ReturnType<typeof createRepositories>;
let picked: { name: string; bytes: Uint8Array; path?: string } | null;
let onDisk: Map<string, string>;
let send: ReturnType<
  typeof vi.fn<
    (
      config: SmtpAccountConfig,
      email: OutgoingEmail,
    ) => Promise<{ messageId: string; accepted: string[]; rejected: string[] }>
  >
>;

const TODAY = '2026-09-25';
const csv = (text: string) => ({ name: 'invoices.csv', bytes: new TextEncoder().encode(text) });

const LIST = [
  'Email,First Name,Invoice No,Amount,Due Date',
  'asha@example.com,Asha,INV-1,£120,1 Oct',
  'ben@example.com,Ben,INV-2,£80,',
  'not-an-address,Cara,INV-3,£10,3 Oct',
  'Ben@Example.com,Ben,INV-4,£5,4 Oct',
  'dan@example.com,Dan,INV-5,£1,5 Oct',
].join('\n');

beforeEach(async () => {
  picked = csv(LIST);
  onDisk = new Map();
  opened = await openDatabase({ file: ':memory:' });
  send = vi.fn(() => Promise.resolve({ messageId: '<1@test>', accepted: [], rejected: [] }));
  repos = createRepositories(opened.db);
  handlers = createHandlers({
    appInfo: { name: 'Postloom', version: '0.1.0', platform: 'linux' },
    repos,
    vault: fakeVault(),
    smtp: { verify: () => Promise.resolve(), send },
    pickSpreadsheetFile: () => Promise.resolve(picked),
    readSpreadsheetFile: (path) => {
      const text = onDisk.get(path);
      return text === undefined
        ? Promise.reject(new AppError({ code: 'NOT_FOUND', messageKey: 'errors.savedListMissing' }))
        : Promise.resolve({ ...csv(text), path });
    },
    todayUtc: () => TODAY,
  });
});
afterEach(async () => {
  await opened.close();
});

async function setUp(dailyLimit?: number) {
  const account = await handlers['accounts:create']({
    name: 'Office',
    provider: 'other',
    host: 'smtp.example.com',
    port: 587,
    security: 'starttls',
    username: 'office@example.com',
    address: 'office@example.com',
    password: 'secret',
    ...(dailyLimit !== undefined && { dailyLimit }),
  });
  const sender = await handlers['senders:create']({
    name: 'Accounts',
    emailAccountId: account.id,
    fromName: 'Asha Kapoor',
    fromAddress: 'office@example.com',
  });
  const reminder = STARTER_GALLERY.find((starter) => starter.id === 'paymentReminder');
  const template = await handlers['templates:create']({
    name: 'Payment reminder',
    subject: 'Invoice {{Invoice No}} is due',
    document: reminder?.document,
  });
  const list = await handlers['recipients:pick'](undefined);
  if (!list) throw new Error('no list');
  const ref = { token: list.token, sheet: list.sheets[0]?.name ?? '', templateId: template.id };
  return { account, sender, template, list, ref };
}

describe('picking a list', () => {
  it('reads the file in the main process and hands back only a token and sheet names', async () => {
    const { list } = await setUp();
    expect(list).toEqual({
      token: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
      fileName: 'invoices.csv',
      sheets: [{ name: 'invoices', rowCount: 5 }],
    });
  });

  it('returns null when the person cancels', async () => {
    picked = null;
    expect(await handlers['recipients:pick'](undefined)).toBeNull();
  });

  it('refuses a spreadsheet with nothing in it', async () => {
    picked = csv('\n\n');
    await expect(handlers['recipients:pick'](undefined)).rejects.toMatchObject({
      messageKey: 'errors.spreadsheetEmpty',
    });
  });

  it('asks for the file again once the list has been forgotten', async () => {
    const { ref } = await setUp();
    await expect(
      handlers['recipients:inspect']({ ...ref, token: '00000000-0000-4000-8000-000000000000' }),
    ).rejects.toMatchObject({ messageKey: 'errors.listGone' });
  });
});

describe('a follow-up', () => {
  const mapping = { to: 'Email', cc: null, bcc: null, enabled: null, attachments: 'Amount' };

  it('waits until the send is over, and leaves the usual columns as they were', async () => {
    const { account, sender, template, ref } = await setUp();
    const check = { senderId: sender.id, fieldMap: {}, skipRows: [], sendDuplicatesOnce: false };
    await handlers['recipients:check']({ ...ref, ...check, mapping });
    const version = await repos.templates.snapshot(template.id, 'Sent');
    const { id } = await repos.sends.create({
      templateId: template.id,
      templateVersionId: version.id,
      senderProfileId: sender.id,
      emailAccountId: account.id,
      settings: { delayMs: 0, dailyLimit: 10 },
      sourceFileName: 'invoices.csv',
      sourceFileSha256: 'x',
      mapping: { sheet: 'invoices', columns: mapping, fields: {} },
      recipients: [
        { rowNo: 2, to: ['asha@example.com'], cc: [], bcc: [], values: { Email: 'x', Name: 'A' } },
      ],
    });
    const open = () => handlers['recipients:openFollowUp']({ id });
    await repos.sends.setStatus(id, 'sending');
    await expect(open()).rejects.toMatchObject({ messageKey: 'errors.followUpNotDone' });
    await repos.sends.setStatus(id, 'stopped');
    await expect(open()).rejects.toMatchObject({ messageKey: 'errors.followUpNobody' });

    await opened.db.updateTable('send_recipients').set({ status: 'sent' }).execute();
    const { list, sheet, mapping: again, ...rest } = await open();
    expect(rest).toMatchObject({ senderId: sender.id, templateName: 'Payment reminder' });
    const checked = await handlers['recipients:check']({
      ...check,
      token: list.token,
      sheet,
      templateId: template.id,
      mapping: again,
    });
    expect(checked.toSendRows).toEqual([2]);
    expect(await repos.settings.get('send:mapping', null)).toEqual(mapping);
  });

  it('writes nothing to someone taken out: not in a shared row, nor as a copy', async () => {
    const { account, sender, template } = await setUp();
    await handlers['senders:update']({ id: sender.id, defaultBcc: ['pia@example.com'] });
    const version = await repos.templates.snapshot(template.id, 'Sent');
    const row = (rowNo: number, to: string[], cc: string[] = []) => ({
      rowNo,
      to,
      cc,
      bcc: [],
      values: { Email: to.join(';') },
    });
    const { id } = await repos.sends.create({
      templateId: template.id,
      templateVersionId: version.id,
      senderProfileId: sender.id,
      emailAccountId: account.id,
      settings: { delayMs: 0, dailyLimit: 10 },
      sourceFileName: 'invoices.csv',
      sourceFileSha256: 'x',
      mapping: { sheet: 'invoices', columns: mapping, fields: {} },
      recipients: [
        row(2, ['pia@example.com']),
        row(3, ['pia@example.com', 'raj@example.com']),
        row(4, ['sam@example.com'], ['pia@example.com', 'boss@example.com']),
      ],
    });
    await repos.sends.setStatus(id, 'finished');
    await opened.db.updateTable('send_recipients').set({ status: 'sent' }).execute();
    const followUp = await handlers['recipients:openFollowUp']({ id });
    expect(followUp.people.map((person) => person.to)).toEqual([
      'pia@example.com',
      'raj@example.com',
      'sam@example.com',
    ]);
    const choices = {
      token: followUp.list.token,
      sheet: followUp.sheet,
      mapping: followUp.mapping,
      fieldMap: {},
      senderId: sender.id,
      leaveOut: ['Pia@example.com'],
    };
    const checked = await handlers['recipients:check']({
      ...choices,
      templateId: template.id,
      skipRows: [],
      sendDuplicatesOnce: false,
    });
    expect(checked.toSendRows).toEqual([3, 4]);
    expect(checked.leftOut.skipped).toBe(1);
    expect(await handlers['recipients:row']({ ...choices, rowNo: 3 })).toMatchObject({
      to: ['raj@example.com'],
      bcc: [],
    });
    expect(await handlers['recipients:row']({ ...choices, rowNo: 4 })).toMatchObject({
      to: ['sam@example.com'],
      cc: ['boss@example.com'],
      bcc: [],
    });
  });
});

describe('saved lists', () => {
  const PATH = '/home/asha/Private/invoices.csv';
  const mapping = { to: 'Email', cc: null, bcc: null, enabled: null, attachments: null };

  async function save(name = 'Customers', path = PATH) {
    onDisk.set(path, LIST);
    picked = { ...csv(LIST), path };
    const { list } = await setUp();
    await handlers['recipients:save']({ token: list.token, sheet: 'invoices', name, mapping });
    const saved = await handlers['recipients:saved'](undefined);
    return { list, saved, id: saved.find((one) => one.name === name)?.id ?? '' };
  }

  it('reads the file again each time, and keeps nobody’s details', async () => {
    const { saved, id } = await save();
    expect(saved).toEqual([
      {
        id: expect.any(String) as string,
        name: 'Customers',
        fileName: 'invoices.csv',
        sheet: 'invoices',
      },
    ]);
    expect(JSON.stringify(await repos.settings.get('send:savedLists', null))).not.toContain(
      'asha@',
    );

    onDisk.set(PATH, `${LIST}\neve@example.com,Eve,INV-6,£2,6 Oct`);
    const opened = await handlers['recipients:openSaved']({ id });
    expect(opened).toMatchObject({
      name: 'Customers',
      sheet: 'invoices',
      mapping,
      columnsChanged: false,
      list: { sheets: [{ name: 'invoices', rowCount: 6 }] },
    });
    // The screen never learns which folder it is in.
    expect(JSON.stringify([saved, opened])).not.toContain('Private');
  });

  it('says when the columns it used have changed', async () => {
    const { id } = await save();
    onDisk.set(PATH, 'Mail,Email address,Send?\nx,asha@example.com,no');
    expect(await handlers['recipients:openSaved']({ id })).toMatchObject({
      columnsChanged: true,
      mapping: { to: null, enabled: 'Send?' },
    });
    // A new column that changes nothing is no reason to ask.
    onDisk.set(PATH, 'Email,First Name,Notes\nasha@example.com,Asha,x');
    expect(await handlers['recipients:openSaved']({ id })).toMatchObject({
      columnsChanged: false,
      mapping,
    });
  });

  it('keeps the choices made, even where Postloom would guess differently', async () => {
    const text = 'Email,Bcc,Send?\nasha@example.com,ben@example.com,no';
    onDisk.set(PATH, text);
    picked = { ...csv(text), path: PATH };
    const list = await handlers['recipients:pick'](undefined);
    await handlers['recipients:save']({
      token: list?.token ?? '',
      sheet: 'invoices',
      name: 'All',
      mapping,
    });
    const [saved] = await handlers['recipients:saved'](undefined);
    const open = () => handlers['recipients:openSaved']({ id: saved?.id ?? '' });
    expect(await open()).toMatchObject({ columnsChanged: false, mapping });
    // Something added elsewhere doesn't bring back what was turned off.
    onDisk.set(PATH, 'Email,Bcc,Send?,Notes\nasha@example.com,ben@example.com,no,x');
    expect(await open()).toMatchObject({ columnsChanged: false, mapping });
  });

  it('never moves to another column with the same heading', async () => {
    const text = 'Email,Email,Name\ncustomer@example.com,manager@example.com,Asha';
    onDisk.set(PATH, text);
    picked = { ...csv(text), path: PATH };
    const list = await handlers['recipients:pick'](undefined);
    const token = list?.token ?? '';
    await handlers['recipients:save']({ token, sheet: 'invoices', name: 'All', mapping });
    const [saved] = await handlers['recipients:saved'](undefined);
    onDisk.set(PATH, 'Email,Name\nmanager@example.com,Asha');
    // Nobody can be sent to until the column is chosen again.
    expect(await handlers['recipients:openSaved']({ id: saved?.id ?? '' })).toMatchObject({
      columnsChanged: true,
      mapping: { to: null },
    });
  });

  it('explains a file or a sheet that has gone, and keeps the list', async () => {
    const { id } = await save();
    const all = await repos.settings.get<object[]>('send:savedLists', []);
    await repos.settings.set('send:savedLists', [{ ...all[0], sheet: 'Old' }]);
    await expect(handlers['recipients:openSaved']({ id })).rejects.toMatchObject({
      messageKey: 'errors.savedListSheet',
    });
    onDisk.clear();
    await expect(handlers['recipients:openSaved']({ id })).rejects.toMatchObject({
      messageKey: 'errors.savedListMissing',
    });
    expect(await handlers['recipients:saved'](undefined)).toHaveLength(1);
  });

  it('replaces one with the same name or the same sheet, and removes one', async () => {
    const { list } = await save('Customers');
    const names = async () =>
      (await handlers['recipients:saved'](undefined)).map((one) => one.name);
    const again = { token: list.token, sheet: 'invoices', mapping };
    await handlers['recipients:save']({ ...again, name: 'Clients' });
    expect(await names()).toEqual(['Clients']);

    onDisk.set('/b/invoices.csv', LIST);
    picked = { ...csv(LIST), path: '/b/invoices.csv' };
    const other = await handlers['recipients:pick'](undefined);
    await handlers['recipients:save']({ ...again, token: other?.token ?? '', name: 'Bills' });
    expect(await names()).toEqual(['Bills', 'Clients']);
    await handlers['recipients:save']({ ...again, token: other?.token ?? '', name: 'clients' });
    expect(await names()).toEqual(['clients']);

    const [left] = await handlers['recipients:saved'](undefined);
    await handlers['recipients:forgetSaved']({ id: left?.id ?? '' });
    expect(await names()).toEqual([]);
  });
});

describe('matching columns', () => {
  it('guesses the address column and matches details by name', async () => {
    const { ref } = await setUp();
    const inspected = await handlers['recipients:inspect'](ref);
    expect(inspected.headers).toEqual(['Email', 'First Name', 'Invoice No', 'Amount', 'Due Date']);
    expect(inspected.rowCount).toBe(5);
    expect(inspected.sample[0]).toEqual({
      rowNo: 2,
      cells: ['asha@example.com', 'Asha', 'INV-1', '£120', '1 Oct'],
    });
    expect(inspected.mapping).toEqual({
      to: 'Email',
      cc: null,
      bcc: null,
      enabled: null,
      attachments: null,
    });
    expect(inspected.fieldMap).toMatchObject({
      'Invoice No': 'Invoice No',
      Amount: 'Amount',
      'Due Date': 'Due Date',
    });
    // The subject's detail must have a value; it has no "if empty" text.
    expect(inspected.fields).toContainEqual({ name: 'Invoice No', hasFallback: false });
  });

  it('matches only the address columns until a template is chosen', async () => {
    const { ref } = await setUp();
    const inspected = await handlers['recipients:inspect']({ token: ref.token, sheet: ref.sheet });
    expect(inspected.mapping.to).toBe('Email');
    expect(inspected.fields).toEqual([]);
    expect(inspected.fieldMap).toEqual({});
  });

  it('remembers the choices made for a template', async () => {
    const { ref, sender } = await setUp();
    const inspected = await handlers['recipients:inspect'](ref);
    await handlers['recipients:check']({
      ...ref,
      mapping: { ...inspected.mapping, cc: 'First Name' },
      fieldMap: { ...inspected.fieldMap, Amount: 'Invoice No' },
      senderId: sender.id,
      skipRows: [],
      sendDuplicatesOnce: false,
    });
    const again = await handlers['recipients:inspect'](ref);
    expect(again.mapping.cc).toBe('First Name');
    expect(again.fieldMap['Amount']).toBe('Invoice No');
  });
});

describe('checking everyone', () => {
  async function check(options: { skipRows?: number[]; dailyLimit?: number } = {}) {
    const { ref, sender, account } = await setUp(options.dailyLimit);
    const { mapping, fieldMap } = await handlers['recipients:inspect'](ref);
    const run = () =>
      handlers['recipients:check']({
        ...ref,
        mapping,
        fieldMap,
        senderId: sender.id,
        skipRows: options.skipRows ?? [],
        sendDuplicatesOnce: false,
      });
    return { run, account };
  }

  it('finds bad addresses, empty details and repeated addresses', async () => {
    const { run } = await check();
    const result = await run();
    const byId = Object.fromEntries(result.problems.map((p) => [p.id, p]));
    expect(byId['invalidAddress']).toMatchObject({ severity: 'mustFix', rows: [4] });
    expect(byId['emptyDetail']?.rows).toEqual([3]);
    // The later row repeats Ben's address (addresses match ignoring case).
    expect(byId['duplicate']?.rows).toEqual([5]);
  });

  it('leaves out skipped rows and people on the "Do not email" list', async () => {
    await repos.suppression.add('dan@example.com', 'unsubscribed');
    const { run } = await check({ skipRows: [4] });
    const result = await run();
    expect(result.toSendRows).toEqual([2, 3, 5]);
    expect(result.leftOut).toEqual({ skipped: 1, disabled: 0, doNotEmail: 1, duplicate: 0 });
    expect(result.problems.find((p) => p.id === 'invalidAddress')).toBeUndefined();
  });

  it('counts what was already sent today against the daily limit', async () => {
    const { run, account } = await check({ skipRows: [4], dailyLimit: 5 });
    await repos.usage.add(account.id, TODAY, 3);
    const result = await run();
    expect(result).toMatchObject({ dailyLimit: 5, remainingToday: 2 });
    expect(result.problems.find((p) => p.id === 'overDailyLimit')).toMatchObject({
      severity: 'worthALook',
      values: { remaining: 2, perDay: 5 },
    });
  });

  it('gives one person’s addresses and details for the preview', async () => {
    const { ref } = await setUp();
    const { mapping, fieldMap } = await handlers['recipients:inspect'](ref);
    const row = await handlers['recipients:row']({ ...ref, mapping, fieldMap, rowNo: 2 });
    expect(row).toMatchObject({
      rowNo: 2,
      to: ['asha@example.com'],
      values: { 'First Name': 'Asha', 'Invoice No': 'INV-1' },
    });
    await expect(
      handlers['recipients:row']({ ...ref, mapping, fieldMap, rowNo: 99 }),
    ).rejects.toMatchObject({ messageKey: 'errors.rowNotFound' });
  });
});

describe('a test with one person’s details', () => {
  it('fills in the real details instead of placeholders', async () => {
    const { sender, template } = await setUp();
    await handlers['templates:sendTest']({
      id: template.id,
      senderId: sender.id,
      values: { 'First Name': 'Asha', 'Invoice No': 'INV-1', Amount: '£120', 'Due Date': '1 Oct' },
    });
    const email = send.mock.calls[0]?.[1];
    expect(email?.subject).toBe('[Test] Invoice INV-1 is due');
    expect(email?.html).toContain('INV-1');
    expect(email?.html).toContain('£120');
    expect(email?.html).not.toContain('[Invoice No]');
  });
});
