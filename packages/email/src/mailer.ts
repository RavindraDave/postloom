import type { Readable } from 'node:stream';
import { AppError, type EmailRefusal } from '@postloom/core';
import {
  assertNoHeaderInjection,
  createSmtpTransport,
  toMailOptions,
  type OutgoingEmail,
  type RenewAccessToken,
  type SendResult,
  type SmtpAccountConfig,
} from './smtp';
import { sendWithGmailApi } from './gmail-api';
import { sendWithGraph, tooBigForGraph } from './microsoft-graph';
import { recogniseRefusal } from './refusals';

/**
 * What a failed send means for the person being emailed (PLAN.md §9):
 * - `retry`: the server said "not now" (4xx) and took nothing; safe to try again.
 * - `offline`: couldn't connect at all; nothing was sent; safe to try again.
 * - `auth`: the password stopped working; nothing was sent.
 * - `rejected`: the server refused this email for good (5xx, e.g. no such mailbox).
 * - `blocked`: the server refused, and would refuse everyone else the same way
 *   (its own daily limit is used up, the From address isn't allowed, ...).
 *   Nothing was sent; the send should wait until it's put right.
 * - `invalid`: the email itself can't be sent (e.g. a line break in a header).
 * - `uncertain`: the connection failed part-way; the server may have taken it.
 *   Never retried automatically, so nobody gets the same email twice.
 */
export type FailureKind =
  'retry' | 'offline' | 'auth' | 'rejected' | 'blocked' | 'invalid' | 'uncertain';

export class SendFailure extends Error {
  readonly kind: FailureKind;
  /** A short, non-secret reason for reports (e.g. `550`, `ECONNREFUSED`). */
  readonly reason: string;
  /** The known refusal behind it (see refusals.ts), for a plain-words explanation. */
  readonly refusal: EmailRefusal | undefined;

  constructor(
    kind: FailureKind,
    reason: string,
    options?: { cause?: unknown; refusal?: EmailRefusal | undefined },
  ) {
    super(
      `${kind}: ${reason}`,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'SendFailure';
    this.kind = kind;
    this.reason = reason;
    this.refusal = options?.refusal;
  }
}

/**
 * What each known refusal means for a send. Every one of them is the server
 * saying no, so nothing was sent:
 * - sign-in and whole-account refusals stop the send until they're put right;
 * - "too fast" is worth another try after a wait;
 * - the rest are about one person, who is marked as failed and never retried.
 */
const REFUSAL_KINDS: Record<EmailRefusal, FailureKind> = {
  smtpOff: 'blocked',
  signInBlocked: 'blocked',
  appPassword: 'auth',
  providerLimit: 'blocked',
  providerRate: 'retry',
  senderRefused: 'blocked',
  sandbox: 'blocked',
  accountBlocked: 'blocked',
  ownMailboxFull: 'blocked',
  policy: 'rejected',
  mailboxFull: 'rejected',
  noSuchPerson: 'rejected',
};

const BEFORE_SENDING = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EDNS', 'ETLS', 'EAI_AGAIN']);
const AUTH_CODES = new Set(['EAUTH', 'ENOAUTH', 'EOAUTH2']);

/**
 * Sorts a Nodemailer/Node error into what it means for the person being
 * emailed. `contentStarted` says whether any of the email itself had gone to
 * the server: Nodemailer reports a lost connection the same way (command
 * `CONN`) whether it never connected or lost the answer to a whole email.
 */
export function classifyFailure(error: unknown, contentStarted = false): SendFailure {
  if (error instanceof SendFailure) return error;
  if (error instanceof AppError && error.code === 'VALIDATION_FAILED') {
    return new SendFailure('invalid', error.messageKey, { cause: error });
  }
  const field = (name: string): unknown =>
    typeof error === 'object' && error !== null && name in error
      ? (error as Record<string, unknown>)[name]
      : undefined;
  const code = typeof field('code') === 'string' ? (field('code') as string) : '';
  const command = typeof field('command') === 'string' ? (field('command') as string) : '';
  const responseCode =
    typeof field('responseCode') === 'number' ? (field('responseCode') as number) : 0;

  const refusal = recogniseRefusal(error);
  if (refusal) {
    return new SendFailure(REFUSAL_KINDS[refusal], String(responseCode || code || refusal), {
      cause: error,
      refusal,
    });
  }
  if (
    AUTH_CODES.has(code) ||
    responseCode === 535 ||
    responseCode === 534 ||
    responseCode === 530
  ) {
    return new SendFailure('auth', String(responseCode || code), { cause: error });
  }
  if (responseCode >= 400 && responseCode < 500) {
    return new SendFailure('retry', String(responseCode), { cause: error });
  }
  if (responseCode >= 500) {
    return new SendFailure('rejected', String(responseCode), { cause: error });
  }
  if (!contentStarted && (BEFORE_SENDING.has(code) || command === 'CONN')) {
    return new SendFailure('offline', code || 'CONN', { cause: error });
  }
  return new SendFailure('uncertain', code || 'unknown', { cause: error });
}

export interface Mailer {
  /** Sends one email; throws a `SendFailure` saying what went wrong. */
  send(email: OutgoingEmail): Promise<SendResult>;
  close(): void;
}

/**
 * One connection kept open for a whole send (reconnecting if it drops). For
 * accounts that signed in with Google or Microsoft, `renewAccessToken` gets a
 * fresh token when the current one runs out part-way through a long send.
 */
export function openMailer(config: SmtpAccountConfig, renewAccessToken?: RenewAccessToken): Mailer {
  if (config.via === 'gmail-api') {
    return openApiMailer({ ...config }, sendWithGmailApi, renewAccessToken);
  }
  if (config.via === 'graph') return openGraphMailer({ ...config }, renewAccessToken);
  const transport = createSmtpTransport(config, {
    pool: true,
    ...(renewAccessToken ? { renewAccessToken } : {}),
  });
  // Whether any of the current email's content was handed to a connection
  // (Nodemailer reads the content only once the server has said "go ahead").
  // Emails go out one at a time, so there is only ever one to keep track of.
  let contents: Readable[] = [];
  transport.use('stream', (mail, done) => {
    const { message } = mail;
    const createReadStream = message.createReadStream.bind(message);
    message.createReadStream = (options) => {
      const content = createReadStream(options);
      contents.push(content);
      return content;
    };
    done();
  });
  return {
    async send(email) {
      contents = [];
      try {
        assertNoHeaderInjection(email);
        const info = await transport.sendMail(toMailOptions(email));
        return {
          messageId: info.messageId,
          accepted: info.accepted.map(String),
          rejected: info.rejected.map(String),
        };
      } catch (error) {
        throw classifyFailure(
          error,
          contents.some((content) => content.readableDidRead),
        );
      }
    },
    close: () => {
      transport.close();
    },
  };
}

/** A provider's web service has no connection to keep open; each email is one request. */
function openApiMailer(
  config: SmtpAccountConfig,
  sendOne: typeof sendWithGmailApi,
  renew?: RenewAccessToken,
): Mailer {
  return {
    async send(email) {
      try {
        assertNoHeaderInjection(email);
        // Renew a token that's about to run out before using it.
        if (renew && config.oauth && config.oauth.expiresAt - 60_000 < Date.now()) {
          config.oauth = await renew(false);
        }
        return await sendOne(config, email, renew);
      } catch (error) {
        throw classifyFailure(error);
      }
    },
    close: () => undefined,
  };
}

/** Microsoft Graph, with an SMTP connection opened for the first email that's too big for it. */
function openGraphMailer(config: SmtpAccountConfig, renew?: RenewAccessToken): Mailer {
  const graph = openApiMailer(config, sendWithGraph, renew);
  let smtp: Mailer | undefined;
  return {
    async send(email) {
      try {
        return await graph.send(email);
      } catch (error) {
        if (!renew || !(error instanceof SendFailure) || !tooBigForGraph(error.cause)) throw error;
      }
      if (!smtp) {
        let oauth: SmtpAccountConfig['oauth'];
        try {
          oauth = await renew(false, 'smtp');
        } catch (error) {
          throw classifyFailure(error);
        }
        smtp = openMailer({ ...config, via: 'smtp', oauth }, (again) => renew(again, 'smtp'));
      }
      return smtp.send(email);
    },
    close: () => {
      smtp?.close();
    },
  };
}
