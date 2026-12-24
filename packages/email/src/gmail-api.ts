import { ApiSendError, post, rawMessage } from './api-send';
import { recogniseGmailApiRefusal } from './refusals';
import type { OutgoingEmail, RenewAccessToken, SendResult, SmtpAccountConfig } from './smtp';

/**
 * Sending through the Gmail API, for accounts that signed in with Google.
 * Google only lets apps send over SMTP with a "restricted" permission that
 * needs a yearly security audit; the Gmail API's send-only permission
 * (`gmail.send`) doesn't. The email is built exactly as for SMTP and handed
 * over whole, so it arrives the same way (and appears in Gmail's Sent).
 */

export const GMAIL_API_BASE = 'https://gmail.googleapis.com';

/** Emails over this size are refused by the Gmail API's simple upload. */
const MAX_UPLOAD_BYTES = 35 * 1024 * 1024;

const upload = (base: string, accessToken: string, raw: Buffer) =>
  post(
    `${base}/upload/gmail/v1/users/me/messages/send?uploadType=media`,
    accessToken,
    'message/rfc822',
    new Uint8Array(raw),
  );

/**
 * What an HTTP answer means, in SMTP terms. `body` is Google's explanation
 * (JSON), read only for its reason code: any error answer means nothing was sent.
 */
function failureFor(status: number, body: unknown): ApiSendError {
  const refusal = recogniseGmailApiRefusal(status, body) ?? undefined;
  // Google's own limit: used up for the day, or too many emails too fast (try again later).
  if (refusal === 'providerLimit') {
    return new ApiSendError('Gmail limit reached', 'EGMAILLIMIT', 550, refusal);
  }
  if (refusal === 'providerRate') {
    return new ApiSendError('Gmail is busy', 'EGMAILBUSY', 421, refusal);
  }
  if (status === 401 || status === 403) {
    return new ApiSendError('Google refused the sign-in', 'EAUTH', 535, refusal);
  }
  // The email itself was refused (e.g. a bad address).
  if (status >= 400 && status < 500) {
    return new ApiSendError('Gmail refused the email', 'EGMAILREJECTED', 550);
  }
  // A server error after the upload: Gmail may or may not have sent it.
  return new ApiSendError('Gmail had a problem', 'EGMAILUNCERTAIN');
}

/**
 * Sends one email with the Gmail API. A refused token is renewed once (a
 * refusal means nothing was sent) when `renew` is given.
 */
export async function sendWithGmailApi(
  config: SmtpAccountConfig,
  email: OutgoingEmail,
  renew?: RenewAccessToken,
): Promise<SendResult> {
  if (!config.oauth) throw new ApiSendError('Not signed in with Google', 'EAUTH', 535);
  const { raw } = await rawMessage(email);
  if (raw.byteLength > MAX_UPLOAD_BYTES) {
    throw new ApiSendError('The email is too big for Gmail', 'EGMAILREJECTED', 552);
  }
  const base = config.gmailApiBase ?? GMAIL_API_BASE;
  let response = await upload(base, config.oauth.accessToken, raw);
  if (response.status === 401 && renew) {
    const token = await renew(true);
    config.oauth = token;
    response = await upload(base, token.accessToken, raw);
  }
  if (!response.ok) {
    throw failureFor(response.status, await response.json().catch(() => undefined));
  }
  const body = (await response.json().catch(() => ({}))) as { id?: unknown };
  return {
    messageId: typeof body.id === 'string' ? body.id : '',
    accepted: [...email.to, ...(email.cc ?? []), ...(email.bcc ?? [])],
    rejected: [],
  };
}
