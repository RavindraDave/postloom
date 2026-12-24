import { AppError } from '@postloom/core';
import { ApiSendError, post, rawMessage } from './api-send';
import { graphErrorCode, recogniseGraphRefusal } from './refusals';
import type { OutgoingEmail, RenewAccessToken, SendResult, SmtpAccountConfig } from './smtp';

/**
 * Sending through Microsoft Graph, for accounts that signed in with Microsoft
 * (ADR 0012). Many workplaces switch SMTP off, and Graph's send-only
 * permission (`Mail.Send`) works without it. The email is built exactly as
 * for SMTP and handed over whole; it appears in Outlook's Sent Items.
 */

export const GRAPH_API_BASE = 'https://graph.microsoft.com';

/**
 * Graph takes requests of up to 4 MB, and the email travels as base64 (a
 * third bigger). Anything over this goes over SMTP instead.
 */
export const MAX_GRAPH_EMAIL_BYTES = 2_900_000;

const TOO_BIG = 'EGRAPHTOOBIG';

/** The email is too big for Graph; nothing was sent, and SMTP may still take it. */
export const tooBigForGraph = (error: unknown): boolean =>
  error instanceof ApiSendError && error.code === TOO_BIG;

const sendUrl = (config: SmtpAccountConfig) =>
  `${config.graphApiBase ?? GRAPH_API_BASE}/v1.0/me/sendMail`;

const NO_MAILBOX = new Set([
  'MailboxNotEnabledForRESTAPI',
  'MailboxNotSupportedForRESTAPI',
  'MailboxNotHostedInExchangeOnline',
  'ErrorNonExistentMailbox',
]);

/** What an HTTP answer means, in SMTP terms. `body` is read only for its error code. */
function failureFor(status: number, body: unknown): ApiSendError {
  if (status === 413) return new ApiSendError('The email is too big for Graph', TOO_BIG, 552);
  const refusal = recogniseGraphRefusal(status, body) ?? undefined;
  if (refusal === 'providerRate') {
    return new ApiSendError('Microsoft is busy', 'EGRAPHBUSY', 421, refusal);
  }
  if (refusal) return new ApiSendError('Microsoft refused', 'EGRAPHREFUSED', 550, refusal);
  // No mailbox is about the account, so the send pauses; signing in again says why.
  if (status === 401 || status === 403 || NO_MAILBOX.has(graphErrorCode(body))) {
    return new ApiSendError('Microsoft refused the sign-in', 'EAUTH', 535);
  }
  if (status >= 400 && status < 500) {
    return new ApiSendError('Microsoft refused the email', 'EGRAPHREJECTED', 550);
  }
  // A server error after the upload: Microsoft may or may not have sent it.
  return new ApiSendError('Microsoft had a problem', 'EGRAPHUNCERTAIN');
}

/**
 * Sends one email with Graph. A refused token is renewed once (a refusal
 * means nothing was sent) when `renew` is given.
 */
export async function sendWithGraph(
  config: SmtpAccountConfig,
  email: OutgoingEmail,
  renew?: RenewAccessToken,
): Promise<SendResult> {
  if (!config.oauth) throw new ApiSendError('Not signed in with Microsoft', 'EAUTH', 535);
  const { raw, messageId } = await rawMessage(email);
  if (raw.byteLength > MAX_GRAPH_EMAIL_BYTES) throw failureFor(413, undefined);
  const body = raw.toString('base64');
  let response = await post(sendUrl(config), config.oauth.accessToken, 'text/plain', body);
  if (response.status === 401 && renew) {
    config.oauth = await renew(true);
    response = await post(sendUrl(config), config.oauth.accessToken, 'text/plain', body);
  }
  if (!response.ok) {
    throw failureFor(response.status, await response.json().catch(() => undefined));
  }
  // Graph answers 202 with no body, so the Message-ID is the one Postloom wrote.
  return {
    messageId,
    accepted: [...email.to, ...(email.cc ?? []), ...(email.bcc ?? [])],
    rejected: [],
  };
}

/**
 * Checks that the account may send, without sending. The send-only permission
 * can't look at anything, so this offers an email that isn't one ("!" isn't
 * base64): Microsoft can only refuse it, and says so differently when the
 * sign-in or the mailbox is the problem.
 */
export async function checkGraphAccess(config: SmtpAccountConfig): Promise<void> {
  if (!config.oauth) throw new ApiSendError('Not signed in with Microsoft', 'EAUTH', 535);
  const response = await post(sendUrl(config), config.oauth.accessToken, 'text/plain', '!');
  const body: unknown = await response.json().catch(() => undefined);
  if (NO_MAILBOX.has(graphErrorCode(body))) {
    throw new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.noMailbox' });
  }
  // Only a complaint about the email itself (400) shows that the account is fine.
  if (response.status === 400) return;
  if (response.status >= 500) throw new ApiSendError('Microsoft had a problem', 'ECONNECTION');
  throw failureFor(response.status, body);
}
