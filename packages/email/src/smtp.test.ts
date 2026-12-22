import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { SMTPServer, type SMTPServerOptions } from 'smtp-server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertNoHeaderInjection,
  listUnsubscribeHeader,
  sendEmail,
  toMailOptions,
  verifySmtpAccount,
  type OutgoingEmail,
  type SmtpAccountConfig,
} from './smtp';

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../test/fixtures/${name}`, import.meta.url)), 'utf8');
const key = fixture('localhost-test-only.key');
const cert = fixture('localhost-test-only.crt');

const USER = 'asha@example.com';
const PASSWORD = 'correct-app-password';

let server: SMTPServer | undefined;
let received: string[] = [];

async function startServer(options: Partial<SMTPServerOptions> = {}): Promise<number> {
  received = [];
  server = new SMTPServer({
    key,
    cert,
    logger: false,
    authMethods: ['PLAIN', 'LOGIN'],
    onAuth(auth, _session, callback) {
      if (auth.username === USER && auth.password === PASSWORD) {
        callback(null, { user: auth.username });
      } else {
        callback(new Error('Invalid credentials'));
      }
    },
    onData(stream, _session, callback) {
      let data = '';
      stream.on('data', (chunk: Buffer) => (data += chunk.toString('utf8')));
      stream.on('end', () => {
        received.push(data);
        callback();
      });
    },
    ...options,
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return (server.server.address() as AddressInfo).port;
}

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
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

const email: OutgoingEmail = {
  from: { name: 'Asha (Accounts)', address: USER },
  to: ['rahul@example.com'],
  subject: 'Your invoice',
  html: '<p>Hello <b>Rahul</b></p>',
  text: 'Hello Rahul',
};

describe('SMTP sending', () => {
  it('verifies an account over STARTTLS', async () => {
    const port = await startServer();

    await expect(verifySmtpAccount(account(port))).resolves.toBeUndefined();
  });

  it('delivers an email with HTML and plain-text parts', async () => {
    const port = await startServer();

    const result = await sendEmail(account(port), email);

    expect(result.accepted).toEqual(['rahul@example.com']);
    expect(received).toHaveLength(1);
    expect(received[0]).toContain('Subject: Your invoice');
    expect(received[0]).toContain('text/html');
    expect(received[0]).toContain('text/plain');
  });

  it('sends pictures inside the email, with reply-to', async () => {
    const port = await startServer();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    await sendEmail(account(port), {
      ...email,
      replyTo: 'accounts@example.com',
      html: '<p><img src="cid:logo1@postloom" alt="Logo"></p>',
      inlineImages: [
        { cid: 'logo1@postloom', contentType: 'image/png', content: png, filename: 'logo.png' },
      ],
    });

    const message = received[0] ?? '';
    expect(message).toContain('Reply-To: accounts@example.com');
    expect(message).toContain('multipart/related');
    expect(message).toContain('Content-ID: <logo1@postloom>');
    expect(message).toContain('Content-Disposition: inline; filename=logo.png');
  });

  it('refuses a reply-to address with a line break', async () => {
    await expect(
      sendEmail(account(1), { ...email, replyTo: 'a@example.com\r\nBcc: x@example.com' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('reports a wrong password as an authentication problem', async () => {
    const port = await startServer();

    await expect(verifySmtpAccount(account(port, { password: 'wrong' }))).rejects.toMatchObject({
      code: 'EMAIL_AUTH_FAILED',
    });
  });

  it('refuses servers whose certificate is not trusted', async () => {
    const port = await startServer();

    await expect(verifySmtpAccount(account(port, { extraCa: undefined }))).rejects.toMatchObject({
      code: 'EMAIL_CONNECTION_FAILED',
    });
  });

  it('refuses to sign in over an unencrypted connection', async () => {
    const port = await startServer({ disabledCommands: ['STARTTLS'], allowInsecureAuth: true });

    await expect(verifySmtpAccount(account(port))).rejects.toMatchObject({
      code: 'EMAIL_CONNECTION_FAILED',
    });
  });

  it('reports an unreachable server as a connection problem', async () => {
    const port = await startServer();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;

    await expect(verifySmtpAccount(account(port))).rejects.toMatchObject({
      code: 'EMAIL_CONNECTION_FAILED',
    });
  });
});

describe('the List-Unsubscribe header', () => {
  const headerOf = (message: string) =>
    /^List-Unsubscribe:\s*(.*)$/im.exec(message.replace(/\r\n[ \t]+/g, ' '))?.[1];

  it('asks mail programs to write to the address, with a clear subject', async () => {
    const port = await startServer();

    await sendEmail(account(port), { ...email, unsubscribeTo: 'accounts@example.com' });

    const message = received[0] ?? '';
    expect(headerOf(message)).toBe('<mailto:accounts@example.com?subject=Unsubscribe>');
    // Stopping is by email: nothing may promise one click.
    expect(message).not.toMatch(/List-Unsubscribe-Post/i);
    expect(message).not.toMatch(/https?:/i);
  });

  it('is left out unless asked for', async () => {
    const port = await startServer();

    await sendEmail(account(port), email);

    expect(received[0]).not.toMatch(/List-Unsubscribe/i);
    expect(toMailOptions(email)).not.toHaveProperty('headers');
  });

  it.each([
    ['plain', 'asha@example.com', '<mailto:asha@example.com?subject=Unsubscribe>'],
    [
      'plus and dots',
      'asha.k+billing@mail.example.co.in',
      '<mailto:asha.k%2Bbilling@mail.example.co.in?subject=Unsubscribe>',
    ],
    [
      'characters that mean something in a link',
      "a?b&c=d#e%f'g!h*i@example.com",
      '<mailto:a%3Fb%26c%3Dd%23e%25f%27g%21h%2Ai@example.com?subject=Unsubscribe>',
    ],
    [
      'letters outside English',
      'jörg@bücher.example',
      '<mailto:j%C3%B6rg@b%C3%BCcher.example?subject=Unsubscribe>',
    ],
  ])('encodes an address with %s', (_what, address, expected) => {
    expect(listUnsubscribeHeader(address)).toBe(expected);
  });

  it.each([
    ['nothing', ''],
    ['a line break', 'a@example.com\r\nBcc: x@example.com'],
    ['a second address', 'a@example.com,x@example.com'],
    ['an end to the link', 'a@example.com>,<https://evil.example/'],
    ['a name', 'Asha <a@example.com>'],
    ['spaces', 'a b@example.com'],
    ['two @', 'a@b@example.com'],
    ['no @', 'example.com'],
    ['far too many characters', `${'a'.repeat(250)}@example.com`],
  ])('adds no header for an address with %s', (_what, address) => {
    expect(listUnsubscribeHeader(address)).toBeUndefined();
  });

  it('is always one plain line, whatever the address', () => {
    const pieces = [
      'a',
      '@',
      '.',
      '\r',
      '\n',
      ' ',
      '<',
      '>',
      ',',
      '?',
      '&',
      '%',
      'é',
      '"',
      '\0',
      ':',
    ];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
    for (let i = 0; i < 2000; i += 1) {
      const length = 1 + (next() % 12);
      const address = Array.from({ length }, () => pieces[next() % pieces.length]).join('');
      const header = listUnsubscribeHeader(address);
      if (header === undefined) continue;
      expect(header).toMatch(/^<mailto:[A-Za-z0-9%._~-]+@[A-Za-z0-9%._~-]+\?subject=Unsubscribe>$/);
    }
  });

  it('refuses an email whose unsubscribe address has a line break', async () => {
    await expect(
      sendEmail(account(1), { ...email, unsubscribeTo: 'a@example.com\r\nBcc: x@example.com' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('assertNoHeaderInjection', () => {
  it.each([
    ['subject', { ...email, subject: 'Hi\r\nBcc: attacker@example.com' }],
    ['recipient', { ...email, to: ['a@example.com\nBcc: attacker@example.com'] }],
    ['sender name', { ...email, from: { name: 'Asha\r\nX-Evil: 1', address: USER } }],
  ])('rejects line breaks in the %s', (_field, message) => {
    expect(() => assertNoHeaderInjection(message)).toThrow(
      expect.objectContaining({ code: 'VALIDATION_FAILED' }),
    );
  });
});
