import { createRepositories, openDatabase, type OpenedDatabase } from '@postloom/db';
import type { Mailer, OutgoingEmail } from '@postloom/email';
import { STARTER_GALLERY } from '@postloom/editor';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMainServices } from './handlers';
import { PREPARED_DAYS } from './prepared-sends';
import { fakeVault } from './test-fakes';

const DAY = 24 * 60 * 60_000;

let opened: OpenedDatabase;
let repos: ReturnType<typeof createRepositories>;
let services: ReturnType<typeof createMainServices>;
let folder: string;
let nowMs: number;
let delivered: string[];
let tests: OutgoingEmail[];
let canSignIn: boolean;
/** Runs as each email is delivered. */
let onDelivered: () => void;

beforeEach(async () => {
  opened = await openDatabase({ file: ':memory:' });
  repos = createRepositories(opened.db);
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'postloom-prepared-')));
  writeFileSync(join(folder, 'one.pdf'), 'invoice one');
  writeFileSync(join(folder, 'two.pdf'), 'invoice two');
  nowMs = Date.now();
  delivered = [];
  tests = [];
  canSignIn = true;
  onDelivered = () => undefined;
  const vault = fakeVault();
  const mailer: Mailer = {
    send: (email) => {
      delivered.push(...email.to);
      onDelivered();
      return Promise.resolve({ messageId: '<1@test>', accepted: [], rejected: [] });
    },
    close: () => undefined,
  };
  services = createMainServices({
    appInfo: { name: 'Postloom', version: '0.1.0', platform: 'linux' },
    repos,
    vault: {
      ...vault,
      decrypt: (cipher) => {
        if (!canSignIn) throw new Error('locked');
        return vault.decrypt(cipher);
      },
    },
    smtp: {
      verify: () => Promise.resolve(),
      send: (_config, email) => {
        tests.push(email);
        return Promise.resolve({ messageId: '<test@test>', accepted: [], rejected: [] });
      },
    },
    pickSpreadsheetFile: () =>
      Promise.resolve({
        name: 'invoices.csv',
        bytes: new TextEncoder().encode(
          [
            'Email,First Name,Invoice No,Amount,Due Date,Attachment',
            'asha@example.com,Asha,INV-1,£120,1 Oct,one.pdf',
            'ben@example.com,Ben,INV-2,£80,2 Oct,two.pdf',
          ].join('\n'),
        ),
        folder,
      }),
    openMailer: () => mailer,
    clock: { now: () => nowMs, every: () => () => undefined },
  });
});
afterEach(async () => {
  await settled();
  await opened.close();
  rmSync(folder, { recursive: true, force: true });
});

const settled = () =>
  vi.waitFor(() => {
    expect(services.sends.isSending()).toBe(false);
  });

/** A send an AI app prepared, waiting for approval. */
async function prepare() {
  const { handlers } = services;
  const account = await handlers['accounts:create']({
    name: 'Office',
    provider: 'other',
    host: 'smtp.example.com',
    port: 587,
    security: 'starttls',
    username: 'office@example.com',
    address: 'office@example.com',
    password: 'app password',
  });
  const sender = await handlers['senders:create']({
    name: 'Accounts',
    emailAccountId: account.id,
    fromName: 'Asha Kapoor',
    fromAddress: 'office@example.com',
    delayMs: 0,
  });
  const template = await handlers['templates:create']({
    name: 'Payment reminder',
    subject: 'Invoice {{Invoice No}}',
    document: STARTER_GALLERY.find((starter) => starter.id === 'paymentReminder')?.document,
  });
  const list = await handlers['recipients:pick'](undefined);
  const ref = { token: list!.token, sheet: 'invoices', templateId: template.id };
  const { mapping, fieldMap } = await handlers['recipients:inspect'](ref);
  const input = {
    ...ref,
    mapping,
    fieldMap,
    senderId: sender.id,
    skipRows: [],
    sendDuplicatesOnce: false,
    carryOn: true,
  };
  const id = await services.sends.prepared.create(input, {
    clientId: 'app-1',
    by: 'Helper',
    note: 'October reminders',
  });
  return { id, account, sender, template, input };
}

const review = (id: string) => services.sends.prepared.review(id);
const status = async (id: string) => (await repos.sends.get(id)).status;

describe('a send an AI app prepared', () => {
  it('waits, then goes out once a person approves what they saw', async () => {
    const { id } = await prepare();
    const shown = await review(id);
    expect(shown.send).toMatchObject({
      status: 'draft',
      prepared: { by: 'Helper', note: 'October reminders', approval: null },
    });
    // Whether it carries on by itself tomorrow is the person's choice, not the app's.
    expect(shown.send.settings.carryOn).toBeUndefined();
    expect(JSON.stringify(shown)).not.toContain('app password');
    expect(delivered).toEqual([]);

    await services.sends.prepared.approve(id, shown.fingerprint);
    await settled();
    expect(delivered).toEqual(['asha@example.com', 'ben@example.com']);
    expect((await repos.sends.get(id)).prepared?.approval?.fingerprint).toBe(shown.fingerprint);
    await expect(services.sends.prepared.approve(id, shown.fingerprint)).rejects.toMatchObject({
      messageKey: 'errors.preparedNotWaiting',
    });
    expect(delivered).toHaveLength(2);
  });

  it('can’t be started any other way, declined or not', async () => {
    const { id } = await prepare();
    const { handlers } = services;
    const tryAll = async () => {
      for (const start of [
        () => handlers['sends:resume']({ id }),
        () => handlers['sends:retryFailed']({ id }),
        () => services.sends.schedules.sendNow(id),
        () => repos.sends.setStatus(id, 'sending'),
      ]) {
        await expect(start()).rejects.toMatchObject({ messageKey: 'errors.sendNeedsApproval' });
      }
      const when = { scheduledFor: '2026-01-01T00:00:00.000Z', zone: 'UTC' };
      expect(await repos.sends.schedule(id, when)).toBe(false);
      expect(await repos.sends.reschedule(id, when)).toBe(false);
      expect(await repos.sends.claimDue(id, '2099-01-01T00:00:00.000Z')).toBe(false);
      await services.sends.scheduler.check();
    };
    await handlers['sends:pause']({ id });
    await handlers['sends:setCarryOn']({ id, carryOn: true });
    await tryAll();
    expect(await status(id)).toBe('draft');

    await handlers['sends:stop']({ id });
    expect((await repos.sends.get(id)).prepared?.closedBecause).toBe('declined');
    await tryAll();
    expect(await status(id)).toBe('stopped');
    await expect(review(id)).rejects.toMatchObject({ messageKey: 'errors.preparedNotWaiting' });
    await settled();
    expect(delivered).toEqual([]);
  });

  it('has a different fingerprint when anything that goes out changes', async () => {
    const { id, account, sender, template } = await prepare();
    const seen = [(await review(id)).fingerprint];
    // Looking again, or changing the template afterwards, changes nothing: it was frozen.
    await repos.templates.update(template.id, { subject: 'Something else' });
    expect((await review(id)).fingerprint).toBe(seen[0]);

    const person = (changes: Record<string, unknown>) =>
      opened.db
        .updateTable('send_recipients')
        .set(changes)
        .where('send_id', '=', id)
        .where('row_no', '=', 2)
        .execute();
    const picture = JSON.stringify({ 'First Name': 'Someone' });
    const changes: Record<string, () => unknown> = {
      'From name': () => repos.senders.update(sender.id, { fromName: 'Someone Else' }),
      'From address': () => repos.senders.update(sender.id, { fromAddress: 'x@example.com' }),
      'reply address': () => repos.senders.update(sender.id, { replyTo: 'y@example.com' }),
      server: () => repos.accounts.update(account.id, { host: 'other.example.com' }),
      'account address': () => repos.accounts.update(account.id, { address: 'z@example.com' }),
      'daily limit': () => repos.accounts.update(account.id, { dailyLimit: 7 }),
      'template name, the subject when it is empty': () =>
        repos.templates.update(template.id, { name: 'Renamed' }),
      'template version': () =>
        opened.db.updateTable('template_versions').set({ subject: 'Changed' }).execute(),
      'someone’s address': () => person({ to_address: 'other@example.com' }),
      'a copy': () => person({ cc: 'copy@example.com' }),
      'a hidden copy': () => person({ bcc: 'hidden@example.com' }),
      'someone’s details': () => person({ data_json: picture }),
      'a file’s content': () => {
        writeFileSync(join(folder, 'one.pdf'), 'another invoice');
      },
      'a file that is gone': () => {
        rmSync(join(folder, 'one.pdf'));
      },
      'which file': () => person({ attachments_json: null }),
      'a person fewer': () =>
        opened.db
          .deleteFrom('send_recipients')
          .where('send_id', '=', id)
          .where('row_no', '=', 3)
          .execute(),
    };
    for (const [what, change] of Object.entries(changes)) {
      await change();
      const { fingerprint } = await review(id);
      expect(seen, what).not.toContain(fingerprint);
      seen.push(fingerprint);
    }
  });

  it('refuses an approval of something else, and waits on', async () => {
    const { id, sender } = await prepare();
    const shown = await review(id);
    await repos.senders.update(sender.id, { fromName: 'Someone Else' });
    await expect(services.sends.prepared.approve(id, shown.fingerprint)).rejects.toMatchObject({
      messageKey: 'errors.preparedChanged',
    });
    expect(await status(id)).toBe('draft');
    expect(delivered).toEqual([]);
  });

  it('takes the approval back when something changes before the first email', async () => {
    const { id, sender } = await prepare();
    const { fingerprint } = await review(id);
    // Approved, but it didn't get to start (e.g. Postloom closed at that moment).
    await repos.sends.approve(id, { fingerprint, files: {} });
    await repos.senders.update(sender.id, { fromName: 'Someone Else' });
    await expect(services.handlers['sends:resume']({ id })).rejects.toMatchObject({
      messageKey: 'errors.preparedChanged',
    });
    expect((await repos.sends.get(id)).prepared?.approval).toBeNull();
    expect(await status(id)).toBe('draft');
    expect(delivered).toEqual([]);
  });

  it('asks again when it couldn’t start', async () => {
    const { id } = await prepare();
    const { fingerprint } = await review(id);
    canSignIn = false;
    await expect(services.sends.prepared.approve(id, fingerprint)).rejects.toThrow();
    expect(await repos.sends.get(id)).toMatchObject({
      status: 'draft',
      startedAt: null,
      prepared: { approval: null },
    });
    canSignIn = true;
    await services.sends.prepared.approve(id, fingerprint);
    await settled();
    expect(delivered).toHaveLength(2);
  });

  it('starts once when approved twice at the same moment', async () => {
    const { id } = await prepare();
    const { fingerprint } = await review(id);
    const results = await Promise.allSettled([
      services.sends.prepared.approve(id, fingerprint),
      services.sends.prepared.approve(id, fingerprint),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    await settled();
    expect(delivered).toHaveLength(2);
    expect(await status(id)).toBe('finished');
  });

  it('can be withdrawn while it waits, not after', async () => {
    const { id } = await prepare();
    expect(await services.sends.prepared.close(id, 'withdrawn')).toBe(true);
    expect(await services.sends.prepared.close(id, 'withdrawn')).toBe(false);
    expect((await repos.sends.get(id)).prepared?.closedBecause).toBe('withdrawn');
  });

  it('ends unsent after a week', async () => {
    const { id } = await prepare();
    const { fingerprint } = await review(id);
    nowMs += PREPARED_DAYS * DAY - 60_000;
    expect((await review(id)).fingerprint).toBe(fingerprint);
    nowMs += 120_000;
    await expect(services.sends.prepared.approve(id, fingerprint)).rejects.toMatchObject({
      messageKey: 'errors.preparedNotWaiting',
    });
    expect((await repos.sends.get(id)).prepared?.closedBecause).toBe('expired');
    expect(delivered).toEqual([]);
  });

  it('shows the person exactly what goes out, and where links and files come from', async () => {
    const { id } = await prepare();
    const { handlers } = services;
    await opened.db
      .updateTable('send_recipients')
      .set({ bcc: 'hidden@example.com' })
      .where('row_no', '=', 2)
      .execute();
    const shown = await handlers['sends:review']({ id });
    expect(shown).toMatchObject({
      preparedBy: 'Helper',
      note: 'October reminders',
      templateName: 'Payment reminder',
      senderName: 'Accounts',
      from: { name: 'Asha Kapoor', address: 'office@example.com' },
      accountName: 'Office',
      toSendRows: [2, 3],
      leftOut: { skipped: 0, disabled: 0, doNotEmail: 0, duplicate: 0 },
    });
    const row = { id, fingerprint: shown.fingerprint, rowNo: 2 };
    const email = await handlers['sends:reviewEmail'](row);
    expect(email).toMatchObject({
      to: ['asha@example.com'],
      bcc: ['hidden@example.com'],
      subject: 'Invoice INV-1',
      attachments: [{ name: 'one.pdf', folder, usable: true }],
    });
    expect(email.html).toContain('Asha');

    // The test goes to the account's own address, and to nobody in the row.
    expect(await handlers['sends:reviewTest'](row)).toEqual({ sentTo: 'office@example.com' });
    expect(tests).toHaveLength(1);
    expect(tests[0]).toMatchObject({
      to: ['office@example.com'],
      cc: [],
      bcc: [],
      subject: '[Test] Invoice INV-1',
    });
    expect(await status(id)).toBe('draft');

    // Only the send as it was reviewed can be looked at or approved.
    const other = { ...row, fingerprint: '0'.repeat(64) };
    for (const refused of [
      () => handlers['sends:reviewEmail'](other),
      () => handlers['sends:reviewTest'](other),
      () => handlers['sends:approve'](other),
    ]) {
      await expect(refused()).rejects.toMatchObject({ messageKey: 'errors.preparedChanged' });
    }
    await handlers['sends:approve'](row);
    await settled();
    expect(delivered).toHaveLength(2);
  });

  it('never attaches a file changed after the approval, even once emails have gone', async () => {
    const { id } = await prepare();
    const { fingerprint } = await review(id);
    onDelivered = () => {
      writeFileSync(join(folder, 'two.pdf'), 'not what was approved');
    };
    await services.sends.prepared.approve(id, fingerprint);
    await settled();
    expect(delivered).toEqual(['asha@example.com']);
    expect(await services.handlers['sends:problems']({ id })).toMatchObject([
      { rowNo: 3, status: 'failed', errorCode: 'attachmentChanged' },
    ]);
    // Trying again holds it to the approval too; the approved file can still go.
    await services.handlers['sends:retryFailed']({ id });
    await settled();
    expect(delivered).toHaveLength(1);
    writeFileSync(join(folder, 'two.pdf'), 'invoice two');
    await services.handlers['sends:retryFailed']({ id });
    await settled();
    expect(delivered).toEqual(['asha@example.com', 'ben@example.com']);
  });

  it('ends what an AI app prepared when the person removes that app', async () => {
    const { id } = await prepare();
    const { handlers } = services;
    const app = await handlers['aiapps:connect']({ name: 'Helper' });
    const other = await handlers['aiapps:connect']({ name: 'Other' });
    await opened.db.updateTable('sends').set({ prepared_by_client_id: app.id }).execute();
    await handlers['aiapps:remove']({ id: other.id });
    expect(await status(id)).toBe('draft');
    await handlers['aiapps:remove']({ id: app.id });
    expect(await handlers['sends:get']({ id })).toMatchObject({
      status: 'stopped',
      closedBecause: 'withdrawn',
    });
    await expect(handlers['sends:review']({ id })).rejects.toMatchObject({
      messageKey: 'errors.preparedNotWaiting',
    });
  });
});
