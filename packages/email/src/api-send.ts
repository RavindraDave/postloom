import type { EmailRefusal } from '@postloom/core';
import MailComposer from 'nodemailer/lib/mail-composer';
import { toMailOptions, type OutgoingEmail } from './smtp';

/** What sending with a provider's own web service (Gmail API, Microsoft Graph) has in common. */

const TIMEOUT_MS = 120_000;
const NOTHING_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNECTION']);

/**
 * A provider's web service failing, shaped like a Nodemailer error (`code`,
 * `responseCode`) so the same rules decide what it means for the person
 * being emailed.
 */
export class ApiSendError extends Error {
  readonly code: string;
  readonly responseCode: number | undefined;
  /** The known refusal this is (e.g. the provider's own sending limit), if any. */
  readonly refusal: EmailRefusal | undefined;

  constructor(message: string, code: string, responseCode?: number, refusal?: EmailRefusal) {
    super(message);
    this.name = 'ApiSendError';
    this.code = code;
    this.responseCode = responseCode;
    this.refusal = refusal;
  }
}

/** The whole email as it would go over SMTP, Bcc included (the provider removes it before delivery). */
export async function rawMessage(
  email: OutgoingEmail,
): Promise<{ raw: Buffer; messageId: string }> {
  const node = new MailComposer(toMailOptions(email)).compile();
  node.keepBcc = true;
  const raw = await node.build();
  return { raw, messageId: node.messageId() };
}

export async function post(
  url: string,
  accessToken: string,
  contentType: string,
  body: string | Uint8Array<ArrayBuffer>,
): Promise<Response> {
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': contentType },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    // Couldn't connect: nothing was sent. Anything else (a timeout, a dropped
    // connection) happened after the provider may have taken the email.
    const cause = (error as { cause?: { code?: unknown } }).cause;
    const code = typeof cause?.code === 'string' ? cause.code : '';
    throw new ApiSendError(
      'The request failed',
      NOTHING_SENT.has(code) ? 'ECONNREFUSED' : 'ETIMEDOUT',
    );
  }
}
