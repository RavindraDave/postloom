import { generate } from 'selfsigned';
import { SMTPServer } from 'smtp-server';
import type { AddressInfo } from 'node:net';

export interface ReceivedEmail {
  from: string | undefined;
  to: string[];
  raw: string;
}

export interface TestMailServer {
  port: number;
  /** PEM of the test CA that signed the server's certificate. */
  caPem: string;
  received: ReceivedEmail[];
  /** How many times the `limit` option has refused so far. */
  limitRefusals: () => number;
  /** Stops refusing for the `limit` option (the provider's limit has reset). */
  liftLimit(): void;
  close(): Promise<void>;
}

/** A refusal in a provider's own words, e.g. `{ status: 550, text: '5.4.5 Daily user sending limit exceeded.' }`. */
export interface Refusal {
  status: number;
  text: string;
}

export interface MailServerOptions {
  /** Waits this long before accepting each email (a slow provider). */
  acceptDelayMs?: number;
  /** Addresses refused with "550 no such user". */
  rejectRecipients?: string[];
  /** Sign-in tokens accepted (XOAUTH2), like Microsoft's servers with "Sign in with Microsoft". */
  oauthTokens?: Set<string>;
  /** Refuses every sign-in this way, even with the right password. */
  refuseSignIn?: Refusal;
  /** Addresses refused in the provider's own words. */
  refuseRecipients?: Record<string, Refusal>;
  /** After `after` emails, refuses every further one this way until `liftLimit()`. */
  limit?: Refusal & { after: number };
}

/**
 * A real SMTP server on localhost that requires STARTTLS and a password,
 * with a certificate from a throwaway CA. The app trusts that CA only
 * through POSTLOOM_TEST_EXTRA_CA_FILE, which packaged builds ignore.
 */
export async function startTestMailServer(
  credentials: { username: string; password: string },
  options: MailServerOptions = {},
): Promise<TestMailServer> {
  const ca = await generate([{ name: 'commonName', value: 'Postloom Test CA' }], {
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      { name: 'basicConstraints', cA: true, critical: true },
      { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    ],
  });
  const leaf = await generate([{ name: 'commonName', value: 'localhost' }], {
    keySize: 2048,
    algorithm: 'sha256',
    ca: { key: ca.private, cert: ca.cert },
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
          { type: 7, ip: '::1' },
        ],
      },
    ],
  });

  const received: ReceivedEmail[] = [];
  let limitLifted = false;
  let limitRefusals = 0;
  const refusal = ({ status, text }: Refusal) =>
    Object.assign(new Error(text), { responseCode: status });

  const server = new SMTPServer({
    secure: false,
    key: leaf.private,
    cert: leaf.cert,
    authMethods: options.oauthTokens ? ['PLAIN', 'LOGIN', 'XOAUTH2'] : ['PLAIN', 'LOGIN'],
    // Refuse to sign in over an unencrypted connection, like real providers.
    allowInsecureAuth: false,
    disabledCommands: [],
    logger: false,
    onAuth(auth, _session, callback) {
      if (options.refuseSignIn) {
        callback(refusal(options.refuseSignIn));
        return;
      }
      if (auth.method === 'XOAUTH2') {
        if (
          auth.username === credentials.username &&
          options.oauthTokens?.has(auth.accessToken ?? '')
        ) {
          callback(null, { user: auth.username });
        } else {
          callback(null, { data: { status: '401', schemes: 'bearer' } });
        }
        return;
      }
      if (auth.username === credentials.username && auth.password === credentials.password) {
        callback(null, { user: auth.username });
      } else {
        callback(new Error('Invalid username or password'));
      }
    },
    onRcptTo(address, _session, callback) {
      if (options.rejectRecipients?.includes(address.address)) {
        callback(Object.assign(new Error('No such user here'), { responseCode: 550 }));
        return;
      }
      const refused = options.refuseRecipients?.[address.address];
      if (refused) {
        callback(refusal(refused));
        return;
      }
      if (options.limit && !limitLifted && received.length >= options.limit.after) {
        limitRefusals += 1;
        callback(refusal(options.limit));
        return;
      }
      callback();
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        const from = session.envelope.mailFrom;
        received.push({
          from: from ? from.address : undefined,
          to: session.envelope.rcptTo.map((rcpt) => rcpt.address),
          raw: Buffer.concat(chunks).toString('utf8'),
        });
        setTimeout(() => {
          callback();
        }, options.acceptDelayMs ?? 0);
      });
    },
  });

  await new Promise<void>((resolve) => {
    server.listen(0, resolve);
  });
  const { port } = server.server.address() as AddressInfo;

  return {
    port,
    caPem: ca.cert,
    received,
    limitRefusals: () => limitRefusals,
    liftLimit: () => {
      limitLifted = true;
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}
