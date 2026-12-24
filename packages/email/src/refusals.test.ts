import { EMAIL_REFUSALS, type EmailRefusal } from '@postloom/core';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { SMTPServer, type SMTPServerOptions } from 'smtp-server';
import { afterEach, describe, expect, it } from 'vitest';
import { classifyFailure, openMailer, type FailureKind, type Mailer } from './mailer';
import { recogniseGmailApiRefusal, recogniseRefusal } from './refusals';
import {
  sendEmail,
  toEmailError,
  verifySmtpAccount,
  type OutgoingEmail,
  type SmtpAccountConfig,
} from './smtp';

/** A failure shaped the way Nodemailer reports a server's reply. */
const reply = (response: string, code = 'EENVELOPE') => ({
  code,
  response,
  responseCode: Number(response.slice(0, 3)),
});

/**
 * Replies as the providers document or users quote them (see refusals.ts for
 * where each was checked); where a rule goes by the code alone, the words
 * after it are made up. `null`: not recognised, so handled as before.
 */
const REPLIES: [string, EmailRefusal | null][] = [
  // Microsoft: sending from apps switched off, for the organisation or the mailbox.
  [
    '535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant. Visit https://aka.ms/smtp_auth_disabled for more information.',
    'smtpOff',
  ],
  [
    '535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Mailbox.',
    'smtpOff',
  ],
  [
    '535 Authentication unsuccessful - SmtpClientAuthentication is disabled for the Mailbox.',
    'smtpOff',
  ],
  // Microsoft: the organisation's settings refuse the sign-in.
  ['535 5.7.139 Authentication unsuccessful, basic authentication is disabled.', 'signInBlocked'],
  [
    "535 5.7.139 Authentication unsuccessful, user is locked by your organization's security defaults policy. Contact your administrator.",
    'signInBlocked',
  ],
  [
    "535 5.7.139 Authentication unsuccessful, the organization configuration doesn't allow this authentication request.",
    'signInBlocked',
  ],
  // Other 5.7.139 causes and plain wrong passwords stay ordinary failed sign-ins.
  ['535 5.7.139 Authentication unsuccessful, federated STS service was unreachable.', null],
  ['535 5.7.3 Authentication unsuccessful', null],
  ['535-5.7.8 Username and Password not accepted.\n535 5.7.8 Learn more', null],
  // Gmail: an app password is needed (a reply over two lines).
  [
    '534-5.7.9 Application-specific password required. Learn more at\n534 5.7.9 https://support.google.com/mail/?p=InvalidSecondFactor',
    'appPassword',
  ],
  ['534 5.7.9 Authentication mechanism is too weak', null],

  // The account is blocked from sending.
  ['550 5.1.8 Access denied, bad outbound sender', 'accountBlocked'],
  ['550 5.7.501 Access denied, spam abuse detected', 'accountBlocked'],
  ['550 5.7.708 Access denied, traffic not accepted from this IP', 'accountBlocked'],
  [
    '550 5.7.750 Service unavailable. Client blocked from sending from unregistered domains',
    'accountBlocked',
  ],

  // The From address isn't allowed.
  ['554 5.7.60 SMTP; Client does not have permissions to send as this sender', 'senderRefused'],
  [
    '554 5.2.252 SendAsDenied; asha@example.com not allowed to send as other@example.org',
    'senderRefused',
  ],
  ['550 The from address does not match a verified Sender Identity.', 'senderRefused'],
  [
    '553 5.7.1 <other@example.org>: Sender address rejected: not owned by user asha@example.com',
    'senderRefused',
  ],
  ['501 5.1.7 The specified sender domain has not been linked.', 'senderRefused'],
  ['550 5.1.8 Sender address rejected: Domain not found', 'senderRefused'],

  // The provider's own limit, for the day or for now.
  ['550 5.4.5 Daily user sending limit exceeded. For more information on Gmail', 'providerLimit'],
  [
    "550 5.1.90 Your message can't be sent because you've reached your daily limit for message recipients",
    'providerLimit',
  ],
  [
    "550 5.7.233 Your message can't be sent because your tenant exceeded its daily limit for sending email to external recipients",
    'providerLimit',
  ],
  ['554 5.2.0 STOREDRV.Submission.Exception:SubmissionQuotaExceededException', 'providerLimit'],
  ['550 5.2.2 Submission quota exceeded', 'providerLimit'],
  ['454 Throttling failure: Daily message quota exceeded.', 'providerLimit'],
  ['451 Authentication failed: Maximum credits exceeded', 'providerLimit'],
  ['454 Throttling failure: Maximum sending rate exceeded.', 'providerRate'],
  ['432 4.3.2 Concurrent connections limit exceeded.', 'providerRate'],

  // A sending service in test mode. (The status of the last two is a guess; only the words are theirs.)
  [
    '554 Message rejected: Email address is not verified. The following identities failed the check in region US-EAST-1: pia@example.com',
    'sandbox',
  ],
  ['554 Sandbox subdomains are for test purposes only. Please add your own domain', 'sandbox'],
  ['550 You can only send testing emails to your own email address', 'sandbox'],

  // A full mailbox: the sender's own (Microsoft), or the other person's.
  [
    '554 5.2.2 mailbox full; STOREDRV.Submission.Exception:QuotaExceededException.MapiExceptionQuotaExceeded',
    'ownMailboxFull',
  ],
  ["452 4.2.2 The recipient's inbox is out of storage space.", 'mailboxFull'],
  ['552 5.2.2 Mailbox full', 'mailboxFull'],

  // No such person.
  ['550 5.1.1 The email account that you tried to reach does not exist.', 'noSuchPerson'],
  [
    '550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup',
    'noSuchPerson',
  ],
  ['553 5.1.2 The recipient domain could not be found', 'noSuchPerson'],
  ['550 5.2.1 The email account that you tried to reach is disabled.', 'noSuchPerson'],

  // Refused as spam or by the provider's rules; but not "relay" or "sign in first".
  ['550 5.7.1 This message violates example.com email policy.', 'policy'],
  ['550 5.7.1 Unable to relay', null],
  ['554 5.7.1 <pia@example.com>: Relay access denied', null],
  ['550 5.7.1 Client was not authenticated', null],

  // Replies nobody has a rule for.
  ['550 No such user here', null],
  ['421 4.7.0 Try again later, closing connection.', null],
  ['451 4.3.0 Temporary problem', null],
  ['554 5.7.0 Rejected', null],
  ['552 5.3.4 Message too big', null],
  // An enhanced code is only read at the start of a line, never out of the words.
  ['550 Rejected, see section 5.1.1 of our rules', null],
  ['550 5.1.100 Something else entirely', null],
];

describe('recogniseRefusal', () => {
  it.each(REPLIES)('%s is %s', (response, refusal) => {
    expect(recogniseRefusal(reply(response))).toBe(refusal);
  });

  it('has a reply for every refusal', () => {
    const covered = new Set(REPLIES.map(([, refusal]) => refusal));
    expect(EMAIL_REFUSALS.filter((refusal) => !covered.has(refusal))).toEqual([]);
  });

  it('never takes a refused sign-in for something about the person being emailed', () => {
    expect(
      recogniseRefusal(reply('535 5.7.1 Username and Password not accepted', 'EAUTH')),
    ).toBeNull();
    expect(recogniseRefusal(reply('454 5.1.1 odd reply while signing in', 'EAUTH'))).toBeNull();
    expect(recogniseRefusal(reply('530 5.7.1 Authentication required'))).toBeNull();
  });

  it('only recognises a reply the server actually gave', () => {
    expect(recogniseRefusal({ code: 'EENVELOPE', responseCode: 550 })).toBeNull();
    expect(
      recogniseRefusal({ response: '550 5.4.5 Daily user sending limit exceeded' }),
    ).toBeNull();
    expect(recogniseRefusal(reply('250 5.4.5 Daily user sending limit exceeded'))).toBeNull();
    expect(recogniseRefusal({ code: 'ETIMEDOUT' })).toBeNull();
    expect(recogniseRefusal(new Error('550 5.4.5 Daily user sending limit exceeded'))).toBeNull();
    expect(recogniseRefusal(null)).toBeNull();
    expect(recogniseRefusal('550 5.4.5')).toBeNull();
    expect(recogniseRefusal({ refusal: 'made up' })).toBeNull();
  });

  it('keeps a refusal the Gmail API transport already named', () => {
    expect(recogniseRefusal({ refusal: 'providerLimit' })).toBe('providerLimit');
  });
});

describe('recogniseGmailApiRefusal', () => {
  const body = (reason: string) => ({ error: { code: 403, errors: [{ domain: 'x', reason }] } });
  it.each<[number, unknown, EmailRefusal | null]>([
    [403, body('dailyLimitExceeded'), 'providerLimit'],
    [403, body('userRateLimitExceeded'), 'providerRate'],
    [429, body('userRateLimitExceeded'), 'providerRate'],
    [429, body('rateLimitExceeded'), 'providerRate'],
    [403, body('domainPolicy'), 'signInBlocked'],
    // Sending limits are answered with 429, whatever else is said.
    [429, {}, 'providerRate'],
    [429, undefined, 'providerRate'],
    [429, 'not json', 'providerRate'],
    // Anything else is handled as before.
    [403, body('insufficientPermissions'), null],
    [403, {}, null],
    [403, { error: { errors: 'odd' } }, null],
    [403, { error: { errors: [{ reason: 7 }] } }, null],
    [401, body('dailyLimitExceeded'), null],
    [400, body('invalidArgument'), null],
    [500, body('userRateLimitExceeded'), null],
  ])('%i %o is %s', (status, answer, refusal) => {
    expect(recogniseGmailApiRefusal(status, answer)).toBe(refusal);
  });
});

describe('what a refusal means for a send', () => {
  it.each<[EmailRefusal, FailureKind]>([
    // Would stop every email: wait, with nothing sent and nobody failed.
    ['smtpOff', 'blocked'],
    ['signInBlocked', 'blocked'],
    ['providerLimit', 'blocked'],
    ['senderRefused', 'blocked'],
    ['sandbox', 'blocked'],
    ['accountBlocked', 'blocked'],
    ['ownMailboxFull', 'blocked'],
    // Fixed like any password problem.
    ['appPassword', 'auth'],
    // "Too fast": worth another try.
    ['providerRate', 'retry'],
    // About one person: failed for good, never tried again.
    ['policy', 'rejected'],
    ['mailboxFull', 'rejected'],
    ['noSuchPerson', 'rejected'],
  ])('%s is %s', (refusal, kind) => {
    const [response] = REPLIES.find(([, name]) => name === refusal)!;
    const failure = classifyFailure(reply(response));
    expect(failure).toMatchObject({ kind, refusal, reason: response.slice(0, 3) });
  });

  it('never tries again after a full mailbox, even one reported as "for now" (4xx)', () => {
    expect(
      classifyFailure(reply("452 4.2.2 The recipient's inbox is out of storage space.")),
    ).toMatchObject({
      kind: 'rejected',
      refusal: 'mailboxFull',
    });
  });

  it('handles replies it does not recognise exactly as before', () => {
    expect(classifyFailure(reply('550 No such user here'))).toMatchObject({
      kind: 'rejected',
      reason: '550',
      refusal: undefined,
    });
    expect(classifyFailure(reply('451 4.3.0 Temporary problem'))).toMatchObject({
      kind: 'retry',
      refusal: undefined,
    });
    expect(classifyFailure(reply('535 5.7.3 Authentication unsuccessful', 'EAUTH'))).toMatchObject({
      kind: 'auth',
      refusal: undefined,
    });
  });

  it('keeps what the server said (which can name people) out of the failure', () => {
    const failure = classifyFailure(
      reply(
        '554 Message rejected: Email address is not verified. The following identities failed the check in region US-EAST-1: pia@example.com',
      ),
    );
    expect(`${failure.message} ${failure.reason} ${String(failure.refusal)}`).not.toContain('pia@');
  });
});

describe('toEmailError', () => {
  it.each<[EmailRefusal, string]>([
    ['smtpOff', 'EMAIL_AUTH_FAILED'],
    ['signInBlocked', 'EMAIL_AUTH_FAILED'],
    ['appPassword', 'EMAIL_AUTH_FAILED'],
    ['providerLimit', 'EMAIL_REFUSED'],
    ['providerRate', 'EMAIL_REFUSED'],
    ['senderRefused', 'EMAIL_REFUSED'],
    ['sandbox', 'EMAIL_REFUSED'],
    ['accountBlocked', 'EMAIL_REFUSED'],
    ['ownMailboxFull', 'EMAIL_REFUSED'],
    ['policy', 'EMAIL_REFUSED'],
    ['mailboxFull', 'EMAIL_REFUSED'],
    ['noSuchPerson', 'EMAIL_REFUSED'],
  ])('explains %s in its own words', (refusal, code) => {
    const [response] = REPLIES.find(([, name]) => name === refusal)!;
    const shape = toEmailError(reply(response)).toShape();
    expect(shape).toEqual({
      code,
      messageKey: `errors.refusal.${refusal}`,
      details: { refusal, responseCode: Number(response.slice(0, 3)) },
    });
    // Only the name and the status leave: never the server's own words.
    expect(JSON.stringify(shape)).not.toMatch(/@|example|Tenant|disabled|unsuccessful/i);
  });

  it('explains a refusal named by the Gmail API, which has no SMTP status', () => {
    expect(toEmailError({ refusal: 'signInBlocked' }).toShape()).toEqual({
      code: 'EMAIL_AUTH_FAILED',
      messageKey: 'errors.refusal.signInBlocked',
      details: { refusal: 'signInBlocked' },
    });
  });

  it('keeps the messages it had for everything else', () => {
    expect(toEmailError(reply('535 5.7.3 Authentication unsuccessful', 'EAUTH')).toShape()).toEqual(
      {
        code: 'EMAIL_AUTH_FAILED',
        messageKey: 'errors.emailAuthFailed',
      },
    );
    expect(toEmailError(reply('550 No such user here')).toShape()).toEqual({
      code: 'UNEXPECTED',
      messageKey: 'errors.emailSendFailed',
      details: { responseCode: 550 },
    });
  });
});

// ------------------------------------------------- Against real local servers

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../test/fixtures/${name}`, import.meta.url)), 'utf8');
const key = fixture('localhost-test-only.key');
const cert = fixture('localhost-test-only.crt');
const USER = 'asha@example.com';
const PASSWORD = 'correct-app-password';

let smtp: SMTPServer | undefined;
let http: Server | undefined;
let mailer: Mailer | undefined;
let received = 0;

/** Says no with a status and text of its own, the way a provider would. */
const refuse = (responseCode: number, message: string) =>
  Object.assign(new Error(message), { responseCode });

async function startServer(options: Partial<SMTPServerOptions> = {}): Promise<number> {
  received = 0;
  smtp = new SMTPServer({
    key,
    cert,
    logger: false,
    authMethods: ['PLAIN', 'LOGIN'],
    onAuth(auth, _session, callback) {
      if (auth.username === USER && auth.password === PASSWORD) callback(null, { user: USER });
      else callback(new Error('Invalid credentials'));
    },
    onData(stream, _session, callback) {
      stream.on('data', () => undefined);
      stream.on('end', () => {
        received += 1;
        callback();
      });
    },
    ...options,
  });
  await new Promise<void>((resolve) => smtp!.listen(0, '127.0.0.1', resolve));
  return (smtp.server.address() as AddressInfo).port;
}

afterEach(async () => {
  mailer?.close();
  mailer = undefined;
  await new Promise<void>((resolve) => (smtp ? smtp.close(() => resolve()) : resolve()));
  await new Promise<void>((resolve) => (http ? http.close(() => resolve()) : resolve()));
  smtp = undefined;
  http = undefined;
});

const account = (port: number, overrides: Partial<SmtpAccountConfig> = {}): SmtpAccountConfig => ({
  host: 'localhost',
  port,
  security: 'starttls',
  username: USER,
  password: PASSWORD,
  extraCa: cert,
  connectionTimeoutMs: 3000,
  ...overrides,
});

const email = (to: string): OutgoingEmail => ({
  from: { name: 'Asha', address: USER },
  to: [to],
  subject: 'Your invoice',
  html: '<p>Hello</p>',
  text: 'Hello',
});

const failureOf = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
};

describe('refusals from a real mail server', () => {
  it('explains "sending from apps is switched off" when connecting', async () => {
    const port = await startServer({
      onAuth(_auth, _session, callback) {
        callback(
          refuse(
            535,
            '5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Mailbox.',
          ),
        );
      },
    });
    await expect(verifySmtpAccount(account(port))).rejects.toMatchObject({
      code: 'EMAIL_AUTH_FAILED',
      messageKey: 'errors.refusal.smtpOff',
    });
    // While sending, it waits (nothing sent) rather than asking for the password.
    mailer = openMailer(account(port));
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'blocked',
      refusal: 'smtpOff',
      reason: '535',
    });
  });

  it('explains that an app password is needed', async () => {
    const port = await startServer({
      onAuth(_auth, _session, callback) {
        callback(refuse(534, '5.7.9 Application-specific password required.'));
      },
    });
    await expect(verifySmtpAccount(account(port))).rejects.toMatchObject({
      code: 'EMAIL_AUTH_FAILED',
      messageKey: 'errors.refusal.appPassword',
    });
  });

  it("stops for the provider's daily limit without taking the email", async () => {
    const port = await startServer({
      onRcptTo(_address, _session, callback) {
        callback(refuse(550, '5.4.5 Daily user sending limit exceeded.'));
      },
    });
    mailer = openMailer(account(port));
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'blocked',
      refusal: 'providerLimit',
      reason: '550',
    });
    expect(received).toBe(0);
    await expect(sendEmail(account(port), email('pia@example.com'))).rejects.toMatchObject({
      code: 'EMAIL_REFUSED',
      messageKey: 'errors.refusal.providerLimit',
    });
  });

  it('stops for a From address the provider will not send from', async () => {
    const port = await startServer({
      onMailFrom(_address, _session, callback) {
        callback(
          refuse(554, '5.7.60 SMTP; Client does not have permissions to send as this sender'),
        );
      },
    });
    mailer = openMailer(account(port));
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'blocked',
      refusal: 'senderRefused',
    });
  });

  it('stops for a sending service in test mode, refused after the email was handed over', async () => {
    const port = await startServer({
      onData(stream, _session, callback) {
        stream.on('data', () => undefined);
        stream.on('end', () => {
          callback(refuse(554, 'Message rejected: Email address is not verified.'));
        });
      },
    });
    mailer = openMailer(account(port));
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'blocked',
      refusal: 'sandbox',
      reason: '554',
    });
  });

  it('fails only that person for "no such person", a full mailbox, or spam', async () => {
    const replies: Record<string, Error> = {
      'nobody@example.com': refuse(
        550,
        '5.1.1 The email account that you tried to reach does not exist.',
      ),
      'full@example.com': refuse(552, '5.2.2 Mailbox full'),
      'strict@example.com': refuse(550, '5.7.1 This message violates example.com email policy.'),
    };
    const port = await startServer({
      onRcptTo(address, _session, callback) {
        callback(replies[address.address]);
      },
    });
    mailer = openMailer(account(port));
    expect(await failureOf(mailer.send(email('nobody@example.com')))).toMatchObject({
      kind: 'rejected',
      refusal: 'noSuchPerson',
    });
    expect(await failureOf(mailer.send(email('full@example.com')))).toMatchObject({
      kind: 'rejected',
      refusal: 'mailboxFull',
    });
    expect(await failureOf(mailer.send(email('strict@example.com')))).toMatchObject({
      kind: 'rejected',
      refusal: 'policy',
    });
    // The same connection still sends to everyone else.
    await mailer.send(email('pia@example.com'));
    expect(received).toBe(1);
  });

  it('asks for another try when the provider says "too fast"', async () => {
    const port = await startServer({
      onRcptTo(_address, _session, callback) {
        callback(refuse(454, 'Throttling failure: Maximum sending rate exceeded.'));
      },
    });
    mailer = openMailer(account(port));
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'retry',
      refusal: 'providerRate',
    });
  });
});

describe('refusals from the Gmail API', () => {
  /** A fake Gmail API that answers every upload with `status` and `body`. */
  async function startGmail(status: number, body: unknown) {
    http = createServer((request, response) => {
      request.on('data', () => undefined);
      request.on('end', () => {
        response
          .writeHead(status, { 'Content-Type': 'application/json' })
          .end(JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => http!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${String((http.address() as AddressInfo).port)}`;
  }
  const gmail = (base: string): SmtpAccountConfig => ({
    host: 'smtp.gmail.com',
    port: 465,
    security: 'tls',
    username: USER,
    password: '',
    via: 'gmail-api',
    gmailApiBase: base,
    oauth: { accessToken: 'token-1', expiresAt: Date.now() + 3_600_000 },
  });
  const because = (code: number, reason: string, message: string) => ({
    error: { code, message, errors: [{ domain: 'usageLimits', reason, message }] },
  });

  it("stops for Google's daily limit instead of asking to sign in again", async () => {
    const base = await startGmail(403, because(403, 'dailyLimitExceeded', 'Daily Limit Exceeded'));
    mailer = openMailer(gmail(base));
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'blocked',
      refusal: 'providerLimit',
    });
    await expect(sendEmail(gmail(base), email('pia@example.com'))).rejects.toMatchObject({
      code: 'EMAIL_REFUSED',
      messageKey: 'errors.refusal.providerLimit',
    });
  });

  it('asks for another try when Google says "too fast" (429, or 403 with that reason)', async () => {
    mailer = openMailer(gmail(await startGmail(429, {})));
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'retry',
      refusal: 'providerRate',
      reason: '421',
    });
    await new Promise<void>((resolve) => http!.close(() => resolve()));
    const base = await startGmail(
      403,
      because(403, 'userRateLimitExceeded', 'User Rate Limit Exceeded'),
    );
    mailer = openMailer(gmail(base));
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'retry',
      refusal: 'providerRate',
    });
  });

  it('explains a workplace that has switched Gmail apps off', async () => {
    const base = await startGmail(
      403,
      because(403, 'domainPolicy', 'The domain administrators have disabled Gmail apps.'),
    );
    mailer = openMailer(gmail(base));
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'blocked',
      refusal: 'signInBlocked',
    });
  });

  it('still reads any other 403 as a sign-in problem, and other refusals as before', async () => {
    mailer = openMailer(
      gmail(await startGmail(403, because(403, 'insufficientPermissions', 'No'))),
    );
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'auth',
      refusal: undefined,
    });
    await new Promise<void>((resolve) => http!.close(() => resolve()));
    mailer = openMailer(
      gmail(await startGmail(400, because(400, 'invalidArgument', 'Invalid To'))),
    );
    expect(await failureOf(mailer.send(email('pia@example.com')))).toMatchObject({
      kind: 'rejected',
      refusal: undefined,
    });
  });
});

describe("words in the person's own address", () => {
  it('are never read as what the provider means', () => {
    for (const address of [
      'SubmissionQuotaExceededException@example.com',
      'submissionquotaexceededexception@example.com',
    ]) {
      const error = reply(`550 5.1.1 <${address}>: Recipient address rejected: User unknown`);
      expect(recogniseRefusal(error)).toBe('noSuchPerson');
    }
  });
});
