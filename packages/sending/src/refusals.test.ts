import {
  createRepositories,
  openDatabase,
  type OpenedDatabase,
  type Repositories,
} from '@postloom/db';
import { SendFailure, type OutgoingEmail } from '@postloom/email';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runSend, type EngineOptions } from './engine';
import { createMessageBuilder } from './message';
import { createEngineStore } from './store';

/**
 * What the engine does with refusals Postloom recognises (packages/email,
 * refusals.ts): which ones make the whole send wait, and which fail one person.
 */

const TODAY = '2026-09-25';
let opened: OpenedDatabase;
let repos: Repositories;
let accountId: string;

beforeEach(async () => {
  opened = await openDatabase({ file: ':memory:' });
  repos = createRepositories(opened.db);
  const account = await repos.accounts.create({
    name: 'Office',
    provider: 'other',
    host: 'smtp.example.com',
    port: 587,
    security: 'starttls',
    username: 'asha@example.com',
    dailyLimit: null,
    delayMs: null,
  });
  accountId = account.id;
});
afterEach(async () => {
  await opened.close();
});

async function makeSend(people: number) {
  const sender = await repos.senders.create({
    name: 'Asha',
    emailAccountId: accountId,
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
    document: { type: 'doc', content: [] },
    documentVersion: 1,
    defaultSenderProfileId: null,
  });
  const version = await repos.templates.snapshot(template.id, 'Sent');
  return repos.sends.create({
    templateId: template.id,
    templateVersionId: version.id,
    senderProfileId: sender.id,
    emailAccountId: accountId,
    settings: { delayMs: 1000, dailyLimit: 500 },
    sourceFileName: 'list.csv',
    sourceFileSha256: 'x',
    mapping: {},
    recipients: Array.from({ length: people }, (_, i) => ({
      rowNo: i + 2,
      to: [`p${String(i + 1)}@example.com`],
      cc: [],
      bcc: [],
      values: { 'First Name': `P${String(i + 1)}` },
    })),
  });
}

const build = createMessageBuilder({
  template: {
    html: '<p>Dear {{ row["First Name"] }}</p>',
    subject: 'Hi',
    fallbackSubject: 'Hello',
  },
  from: { name: 'Asha', address: 'asha@example.com' },
  inlineImages: [],
});

/** A server's reply, shaped the way Nodemailer reports it. */
const reply = (response: string) =>
  Object.assign(new Error('smtp'), {
    code: 'EENVELOPE',
    response,
    responseCode: Number(response.slice(0, 3)),
  });

/**
 * Runs a send against a pretend server. `respond` answers each attempt (an
 * error to refuse, nothing to accept); `attempts` lists every address tried,
 * `delivered` the ones the server took.
 */
function harness(sendId: string, respond: (to: string, attempt: number) => Error | undefined) {
  const attempts: string[] = [];
  const delivered: string[] = [];
  const sleeps: number[] = [];
  const run = (overrides: Partial<EngineOptions> = {}) =>
    runSend({
      store: createEngineStore(repos, sendId, accountId, () => TODAY),
      send: (email: OutgoingEmail) => {
        const to = email.to[0] ?? '';
        attempts.push(to);
        const refused = respond(to, attempts.length);
        if (refused) return Promise.reject(refused);
        delivered.push(to);
        return Promise.resolve({
          messageId: `<${String(attempts.length)}@test>`,
          accepted: [],
          rejected: [],
        });
      },
      build,
      delayMs: 1000,
      dailyLimit: 500,
      requested: () => null,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      random: () => 0.5,
      ...overrides,
    });
  return { attempts, delivered, sleeps, run };
}

const failedReasons = async (sendId: string) =>
  (await repos.sends.recipients(sendId, 'failed')).map((person) => [
    person.rowNo,
    person.errorCode,
  ]);

describe('refusals that make the whole send wait', () => {
  it.each([
    ['550 5.4.5 Daily user sending limit exceeded.', 'providerLimit'],
    ['454 Throttling failure: Daily message quota exceeded.', 'providerLimit'],
    ['554 5.2.0 STOREDRV.Submission.Exception:SubmissionQuotaExceededException', 'providerLimit'],
    ['554 5.7.60 SMTP; Client does not have permissions to send as this sender', 'senderRefused'],
    ['550 5.1.8 Access denied, bad outbound sender', 'accountBlocked'],
    [
      '554 5.2.2 mailbox full; STOREDRV.Submission.Exception:QuotaExceededException',
      'ownMailboxFull',
    ],
    [
      '535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant.',
      'smtpOff',
    ],
    ['535 5.7.139 Authentication unsuccessful, basic authentication is disabled.', 'signInBlocked'],
  ] as const)('%s pauses (%s) with everyone still waiting', async (response, reason) => {
    const send = await makeSend(4);
    // The first person gets their email; then the provider starts refusing.
    const h = harness(send.id, (_to, attempt) => (attempt === 1 ? undefined : reply(response)));

    expect(await h.run()).toEqual({ status: 'paused', reason });
    // One attempt at the second person, no retries, and nobody after them was tried.
    expect(h.attempts).toEqual(['p1@example.com', 'p2@example.com']);
    expect(h.sleeps).toEqual([1000]);
    // Nobody is marked as failed: the list isn't burnt through.
    expect(await repos.sends.counts(send.id)).toMatchObject({
      sent: 1,
      pending: 3,
      failed: 0,
      sending: 0,
      uncertain: 0,
    });
    expect(await repos.sends.get(send.id)).toMatchObject({ status: 'paused', pauseReason: reason });
  });

  it('pauses for a sending service in test mode, failing only the person it refused', async () => {
    const send = await makeSend(4);
    // The service has confirmed everyone but the second person.
    const h = harness(send.id, (to) =>
      to === 'p2@example.com'
        ? reply('554 Message rejected: Email address is not verified.')
        : undefined,
    );
    expect(await h.run()).toEqual({ status: 'paused', reason: 'sandbox' });
    expect(h.attempts).toEqual(['p1@example.com', 'p2@example.com']);
    expect(await repos.sends.counts(send.id)).toMatchObject({ sent: 1, failed: 1, pending: 2 });
    expect(await failedReasons(send.id)).toEqual([[3, 'sandbox:554']]);

    // Carrying on isn't stuck on that person: the rest still get their emails, once.
    expect(await h.run()).toEqual({ status: 'finished' });
    expect(h.delivered).toEqual(['p1@example.com', 'p3@example.com', 'p4@example.com']);
    expect(h.attempts.filter((to) => to === 'p2@example.com')).toHaveLength(1);
  });

  it('carries on from the same person afterwards, and nobody gets two emails', async () => {
    const send = await makeSend(4);
    let limitReached = true;
    const h = harness(send.id, (to) =>
      limitReached && to !== 'p1@example.com'
        ? reply('550 5.4.5 Daily user sending limit exceeded.')
        : undefined,
    );
    expect(await h.run()).toEqual({ status: 'paused', reason: 'providerLimit' });

    // Still over the limit: carrying on pauses again at once, still without failing anyone.
    expect(await h.run()).toEqual({ status: 'paused', reason: 'providerLimit' });
    expect(await repos.sends.counts(send.id)).toMatchObject({ sent: 1, pending: 3, failed: 0 });

    limitReached = false;
    expect(await h.run()).toEqual({ status: 'finished' });
    expect(h.delivered).toEqual([
      'p1@example.com',
      'p2@example.com',
      'p3@example.com',
      'p4@example.com',
    ]);
    expect(await repos.sends.counts(send.id)).toMatchObject({ sent: 4, pending: 0, failed: 0 });
  });

  it('waits and tries again when told "too fast", then carries on', async () => {
    const send = await makeSend(2);
    const h = harness(send.id, (_to, attempt) =>
      attempt === 1 ? reply('454 Throttling failure: Maximum sending rate exceeded.') : undefined,
    );
    expect(await h.run()).toEqual({ status: 'finished' });
    expect(h.sleeps).toEqual([5000, 1000]);
    expect(h.delivered).toEqual(['p1@example.com', 'p2@example.com']);
  });

  it('pauses, rather than failing person after person, when "too fast" does not clear', async () => {
    const send = await makeSend(3);
    const h = harness(send.id, () =>
      reply('454 Throttling failure: Maximum sending rate exceeded.'),
    );
    expect(await h.run()).toEqual({ status: 'paused', reason: 'providerLimit' });
    expect(h.attempts).toEqual(['p1@example.com', 'p1@example.com', 'p1@example.com']);
    expect(h.sleeps).toEqual([5000, 30000]);
    expect(await repos.sends.counts(send.id)).toMatchObject({ pending: 3, failed: 0, sending: 0 });
  });

  it('asks for the password to be fixed when an app password is needed', async () => {
    const send = await makeSend(2);
    const h = harness(send.id, () =>
      Object.assign(reply('534 5.7.9 Application-specific password required.'), { code: 'EAUTH' }),
    );
    expect(await h.run()).toEqual({ status: 'paused', reason: 'auth' });
    expect(await repos.sends.counts(send.id)).toMatchObject({ pending: 2, failed: 0 });
  });

  it('still pauses if a "blocked" failure arrives without saying why', async () => {
    const send = await makeSend(2);
    const h = harness(send.id, () => new SendFailure('blocked', '550'));
    expect(await h.run()).toEqual({ status: 'paused', reason: 'connection' });
    expect(await repos.sends.counts(send.id)).toMatchObject({ pending: 2, failed: 0 });
  });
});

describe('refusals about one person', () => {
  it('fails only that person, once, with a reason that says why', async () => {
    const send = await makeSend(5);
    const replies: Record<string, string> = {
      'p1@example.com': '550 5.1.1 The email account that you tried to reach does not exist.',
      'p2@example.com': "452 4.2.2 The recipient's inbox is out of storage space.",
      'p4@example.com': '550 5.7.1 This message violates example.com email policy.',
    };
    const h = harness(send.id, (to) => (replies[to] ? reply(replies[to]) : undefined));

    expect(await h.run()).toEqual({ status: 'finished' });
    // Each refused person was tried exactly once (a refusal for good is never retried).
    expect(h.attempts).toEqual([
      'p1@example.com',
      'p2@example.com',
      'p3@example.com',
      'p4@example.com',
      'p5@example.com',
    ]);
    expect(h.delivered).toEqual(['p3@example.com', 'p5@example.com']);
    expect(await failedReasons(send.id)).toEqual([
      [2, 'noSuchPerson:550'],
      [3, 'mailboxFull:452'],
      [5, 'policy:550'],
    ]);
  });

  it('keeps the reasons it had for replies it does not recognise', async () => {
    const send = await makeSend(2);
    const h = harness(send.id, (to) =>
      to === 'p1@example.com' ? reply('550 No such user here') : reply('451 4.3.0 Try later'),
    );
    expect(await h.run()).toEqual({ status: 'finished' });
    expect(await failedReasons(send.id)).toEqual([
      [2, 'rejected:550'],
      [3, 'temporary:451'],
    ]);
    // The "try later" person had the usual three tries.
    expect(h.attempts).toHaveLength(4);
  });

  it('pauses after three in a row refused as spam, before the account gets blocked', async () => {
    const send = await makeSend(6);
    const h = harness(send.id, () =>
      reply('550 5.7.1 This message violates example.com email policy.'),
    );
    expect(await h.run()).toEqual({ status: 'paused', reason: 'refused' });
    expect(h.attempts).toHaveLength(3);
    expect(await repos.sends.counts(send.id)).toMatchObject({ failed: 3, pending: 3 });
    expect((await failedReasons(send.id)).map(([, reason]) => reason)).toEqual([
      'policy:550',
      'policy:550',
      'policy:550',
    ]);
  });

  it('does not pause for spam refusals with successes or other failures in between', async () => {
    const send = await makeSend(7);
    const spam = '550 5.7.1 This message violates example.com email policy.';
    const replies: Record<string, string> = {
      'p1@example.com': spam,
      'p2@example.com': spam,
      // p3 is accepted
      'p4@example.com': spam,
      'p5@example.com': spam,
      'p6@example.com': '550 5.1.1 No such person',
      'p7@example.com': spam,
    };
    const h = harness(send.id, (to) => (replies[to] ? reply(replies[to]) : undefined));
    expect(await h.run()).toEqual({ status: 'finished' });
    expect(await repos.sends.counts(send.id)).toMatchObject({ sent: 1, failed: 6, pending: 0 });
  });
});

describe('never twice', () => {
  it('emails nobody twice and loses nobody, whatever the provider refuses (randomised)', async () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const refusals = [
      '550 5.4.5 Daily user sending limit exceeded.',
      '454 Throttling failure: Maximum sending rate exceeded.',
      '454 Throttling failure: Daily message quota exceeded.',
      '554 5.7.60 SMTP; Client does not have permissions to send as this sender',
      '554 Message rejected: Email address is not verified.',
      '535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant.',
      '550 5.1.1 The email account that you tried to reach does not exist.',
      "452 4.2.2 The recipient's inbox is out of storage space.",
      '550 5.7.1 This message violates example.com email policy.',
      '550 No such user here',
      '451 4.3.0 Try later',
    ];
    for (let round = 0; round < 20; round += 1) {
      const send = await makeSend(15);
      const h = harness(send.id, () =>
        random() < 0.6 ? undefined : reply(refusals[Math.floor(random() * refusals.length)]!),
      );
      let finished = false;
      for (let resume = 0; resume < 200 && !finished; resume += 1) {
        finished = (await h.run({ random })).status === 'finished';
      }
      expect(finished).toBe(true);

      // Every refusal here is the server saying no, so each email it took is one person, once.
      expect(new Set(h.delivered).size).toBe(h.delivered.length);
      const counts = await repos.sends.counts(send.id);
      expect(counts).toMatchObject({ pending: 0, sending: 0, uncertain: 0 });
      expect(counts.sent).toBe(h.delivered.length);
      expect(counts.sent + counts.failed).toBe(15);
    }
  });
});
