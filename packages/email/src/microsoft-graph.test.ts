import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { SMTPServer } from 'smtp-server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openMailer, SendFailure } from './mailer';
import {
  sendEmail,
  verifySmtpAccount,
  type OutgoingEmail,
  type RenewAccessToken,
  type SmtpAccountConfig,
} from './smtp';

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../test/fixtures/${name}`, import.meta.url)), 'utf8');
const cert = fixture('localhost-test-only.crt');
const key = fixture('localhost-test-only.key');
const USER = 'asha@example.com';

const email = (extra: Partial<OutgoingEmail> = {}): OutgoingEmail => ({
  from: { name: 'Asha', address: USER },
  to: ['pia@example.com'],
  subject: 'Your invoice',
  html: '<p>Hello</p>',
  text: 'Hello',
  ...extra,
});
const big = email({
  attachments: [{ filename: 'big.pdf', content: new Uint8Array(2_500_000) }],
});

const closing: (() => void)[] = [];
afterEach(() => {
  for (const close of closing.splice(0)) close();
});

interface Answer {
  status: number;
  code?: string;
}

/** A fake Graph: gives `answers` in turn, then accepts. */
async function startGraph(...answers: Answer[]) {
  const requests: { url: string; type: string; token: string; body: string }[] = [];
  const http: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({
        url: request.url ?? '',
        type: request.headers['content-type'] ?? '',
        token: request.headers.authorization ?? '',
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const { status, code } = answers.shift() ?? { status: 202 };
      response.writeHead(status).end(code ? JSON.stringify({ error: { code } }) : '');
    });
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  closing.push(() => http.close());
  return { base: `http://127.0.0.1:${String((http.address() as AddressInfo).port)}`, requests };
}

/** Microsoft's mail server, which takes its own token only; `off` as many workplaces have it. */
async function startSmtp({ off = false } = {}) {
  const received: string[] = [];
  const server = new SMTPServer({
    key,
    cert,
    logger: false,
    authMethods: ['XOAUTH2'],
    size: 40_000_000,
    onAuth(auth, _session, callback) {
      if (off) {
        const error = new Error(
          '5.7.139 Authentication unsuccessful, SmtpClientAuthentication is disabled for the Tenant.',
        );
        callback(Object.assign(error, { responseCode: 535 }));
      } else if (auth.accessToken === 'smtp-token') callback(null, { user: USER });
      else callback(null, { data: { status: '401', schemes: 'bearer' } });
    },
    onData(stream, session, callback) {
      stream.resume();
      stream.on('end', () => {
        received.push(...session.envelope.rcptTo.map((to) => to.address));
        callback();
      });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closing.push(() => {
    server.close();
  });
  return { port: (server.server.address() as AddressInfo).port, received };
}

const account = (graphApiBase: string, port = 1): SmtpAccountConfig => ({
  host: 'localhost',
  port,
  security: 'starttls',
  username: USER,
  password: '',
  extraCa: cert,
  connectionTimeoutMs: 3000,
  via: 'graph',
  graphApiBase,
  oauth: { accessToken: 'graph-token', expiresAt: Date.now() + 3_600_000 },
});

const open = (config: SmtpAccountConfig, renew?: RenewAccessToken) => {
  const mailer = openMailer(config, renew);
  closing.push(() => {
    mailer.close();
  });
  return mailer;
};

const renewer = () =>
  vi.fn<RenewAccessToken>((_renew, service = 'api') =>
    Promise.resolve({
      accessToken: service === 'smtp' ? 'smtp-token' : 'fresh-graph-token',
      expiresAt: Date.now() + 3_600_000,
    }),
  );

const failureOf = async (sending: Promise<unknown>) => {
  const error = await sending.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(SendFailure);
  return error as SendFailure;
};

describe('sending with Microsoft Graph', () => {
  it('hands over the whole email, Bcc and unsubscribe header included', async () => {
    const graph = await startGraph();
    const result = await open(account(graph.base)).send(
      email({ cc: ['boss@example.com'], bcc: ['me@example.com'], unsubscribeTo: USER }),
    );
    expect(graph.requests).toHaveLength(1);
    const { url, type, token, body } = graph.requests[0]!;
    expect({ url, type, token }).toEqual({
      url: '/v1.0/me/sendMail',
      type: 'text/plain',
      token: 'Bearer graph-token',
    });
    const raw = Buffer.from(body, 'base64').toString('utf8');
    expect(raw).toContain('Subject: Your invoice');
    expect(raw).toContain('Cc: boss@example.com');
    expect(raw).toContain('Bcc: me@example.com');
    expect(raw).toContain('List-Unsubscribe: <mailto:asha@example.com');
    expect(raw).toContain(`Message-ID: ${result.messageId}`);
    expect(result.accepted).toEqual(['pia@example.com', 'boss@example.com', 'me@example.com']);
  });

  it('renews a refused token once, then asks to sign in again', async () => {
    const graph = await startGraph({ status: 401 });
    const renew = renewer();
    await open(account(graph.base), renew).send(email());
    expect(renew.mock.calls).toEqual([[true]]);
    expect(graph.requests[1]?.token).toBe('Bearer fresh-graph-token');

    const refused = await startGraph({ status: 401 }, { status: 401 });
    expect(await failureOf(open(account(refused.base), renewer()).send(email()))).toMatchObject({
      kind: 'auth',
    });
  });

  it.each([
    [{ status: 429, code: 'ApplicationThrottled' }, 'retry', 'providerRate'],
    [{ status: 403, code: 'ErrorSendAsDenied' }, 'blocked', 'senderRefused'],
    [{ status: 429, code: 'ErrorSubmissionQuotaExceeded' }, 'blocked', 'providerLimit'],
    [{ status: 403, code: 'ErrorAccessDenied' }, 'auth', undefined],
    // About the account, not the person: the send pauses with everyone still to go.
    [{ status: 404, code: 'MailboxNotEnabledForRESTAPI' }, 'auth', undefined],
    [{ status: 400, code: 'constructor' }, 'rejected', undefined],
    // Microsoft may have taken it: never sent again by itself.
    [{ status: 503 }, 'uncertain', undefined],
  ] as const)('reads %o as %s', async (answer, kind, refusal) => {
    const graph = await startGraph(answer);
    expect(await failureOf(open(account(graph.base)).send(email()))).toMatchObject({
      kind,
      refusal,
    });
  });

  it('is offline, not uncertain, when Microsoft cannot be reached', async () => {
    const { base } = await startGraph();
    closing.pop()?.();
    expect(await failureOf(open(account(base)).send(email()))).toMatchObject({
      kind: 'offline',
    });
  });
});

describe('emails too big for Graph', () => {
  it('go over SMTP with its own token, and the rest carry on with Graph', async () => {
    const graph = await startGraph();
    const smtp = await startSmtp();
    const renew = renewer();
    const mailer = open(account(graph.base, smtp.port), renew);
    await mailer.send(big);
    await mailer.send({ ...big, to: ['raj@example.com'] });
    await mailer.send(email());
    expect(smtp.received).toEqual(['pia@example.com', 'raj@example.com']);
    expect(graph.requests).toHaveLength(1);
    expect(renew.mock.calls).toEqual([[false, 'smtp']]);
  });

  it('also when Graph itself says so, and for a single test email', async () => {
    const graph = await startGraph({ status: 413 }, { status: 413 });
    const smtp = await startSmtp();
    await open(account(graph.base, smtp.port), renewer()).send(email());
    await sendEmail(account(graph.base, smtp.port), email(), renewer());
    expect(smtp.received).toHaveLength(2);
  });

  it('pause the send where SMTP is switched off', async () => {
    const graph = await startGraph();
    const smtp = await startSmtp({ off: true });
    const mailer = open(account(graph.base, smtp.port), renewer());
    expect(await failureOf(mailer.send(big))).toMatchObject({
      kind: 'blocked',
      refusal: 'smtpOff',
    });
  });
});

describe('checking a Microsoft account', () => {
  it('passes when Microsoft only minds the unreadable email', async () => {
    const graph = await startGraph({ status: 400, code: 'ErrorMimeContentInvalidBase64String' });
    await verifySmtpAccount(account(graph.base));
    // Nothing that could be sent.
    expect(graph.requests[0]?.body).toBe('!');
  });

  it('says when there is no mailbox, or no permission', async () => {
    const graph = await startGraph(
      { status: 404, code: 'MailboxNotEnabledForRESTAPI' },
      { status: 403, code: 'ErrorAccessDenied' },
    );
    await expect(verifySmtpAccount(account(graph.base))).rejects.toMatchObject({
      messageKey: 'errors.noMailbox',
    });
    await expect(verifySmtpAccount(account(graph.base))).rejects.toMatchObject({
      messageKey: 'errors.emailAuthFailed',
    });
  });

  it.each([
    [429, 'errors.refusal.providerRate'],
    [503, 'errors.emailConnectionFailed'],
    [404, 'errors.emailSendFailed'],
  ])('does not pass on an answer of %i', async (status, messageKey) => {
    const graph = await startGraph({ status });
    await expect(verifySmtpAccount(account(graph.base))).rejects.toMatchObject({ messageKey });
  });
});
