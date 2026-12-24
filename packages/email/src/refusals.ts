import { isEmailRefusal, type EmailRefusal } from '@postloom/core';

/**
 * Recognising what an email provider's refusal means, so Postloom can say it
 * in plain words and decide whether to stop the whole send or only fail one
 * person (see `classifyFailure` in mailer.ts and `toEmailError` in smtp.ts).
 *
 * Rules match on the SMTP status and the enhanced status code (RFC 3463)
 * first, and on the provider's wording only where the codes don't say
 * enough. A reply no rule matches is "not recognised" and is handled exactly
 * as before. The provider's text is only read here: it never leaves this
 * file, because it can contain addresses.
 *
 * How sure each rule is, from where it was checked in December 2026:
 * - [doc]     read on the provider's own documentation page;
 * - [snippet] the provider's page couldn't be opened; a search summary of it
 *             was read instead;
 * - [forum]   only seen quoted by users (Microsoft Q&A and the like);
 * - [rfc]     the standard meaning of the enhanced code (RFC 3463), not
 *             checked against the provider;
 * - [memory]  not checked at all this time.
 */

interface Rule {
  refusal: EmailRefusal;
  /** SMTP status codes; any when left out. */
  status?: number[];
  /** Enhanced status codes, e.g. `5.7.139`; any when left out. */
  enhanced?: string[];
  /** Wording that must be there (only where the codes aren't enough). */
  text?: RegExp;
  /** Wording that means something else, although the codes match. */
  unless?: RegExp;
}

const RULES: Rule[] = [
  // ---- Signing in
  // Microsoft: "535 5.7.139 Authentication unsuccessful, SmtpClientAuthentication is
  // disabled for the Tenant" (or "for the Mailbox"). [forum] for the wording; [doc] that
  // 5.7.139 is "Authentication unsuccessful" and the setting is SmtpClientAuthenticationDisabled.
  { refusal: 'smtpOff', status: [535], text: /SmtpClientAuthentication is disabled/i },
  // Microsoft, other 5.7.139 causes: "basic authentication is disabled" and "user is locked
  // by your organization's security defaults policy" [forum]; "the organization
  // configuration doesn't allow this authentication request" [doc]. Any other 5.7.139
  // (e.g. a wrong password) is left as an ordinary failed sign-in.
  {
    refusal: 'signInBlocked',
    enhanced: ['5.7.139'],
    text: /basic authentication is disabled|security defaults|organization configuration/i,
  },
  // Gmail: "534-5.7.9 Application-specific password required" [snippet]. The wording is
  // needed because 534 5.7.9 otherwise means "sign-in method too weak" (RFC 4954).
  { refusal: 'appPassword', enhanced: ['5.7.9'], text: /application-specific password/i },

  // ---- The account is blocked from sending
  // Microsoft: "550 5.1.8 Bad outbound sender" / "Access denied, bad outbound sender" [doc].
  { refusal: 'accountBlocked', enhanced: ['5.1.8'], text: /bad outbound sender/i },
  // Microsoft: 5.7.501-503 banned sender, 5.7.705 and 5.7.708 tenant over its threshold,
  // 5.7.750 sending from unregistered domains [doc].
  {
    refusal: 'accountBlocked',
    enhanced: ['5.7.501', '5.7.502', '5.7.503', '5.7.705', '5.7.708', '5.7.750'],
  },

  // ---- The From address isn't allowed
  // Microsoft: "5.7.60 SMTP; Client does not have permissions to send as this sender" [doc];
  // "554 5.2.252 SendAsDenied" [forum].
  { refusal: 'senderRefused', enhanced: ['5.7.60', '5.2.252'] },
  // SendGrid: "The from address does not match a verified Sender Identity" [snippet].
  { refusal: 'senderRefused', text: /does not match a verified Sender Identity/i },
  // Postfix-based providers: "553 5.7.1 <address>: Sender address rejected: not owned by
  // user ..." [memory].
  { refusal: 'senderRefused', text: /Sender address rejected: not owned by user/i },
  // The sender's address or its domain is refused: 5.1.7 and 5.1.8 [rfc]; Azure
  // Communication Services "5.1.7 The specified sender domain has not been linked" [forum].
  { refusal: 'senderRefused', enhanced: ['5.1.7', '5.1.8'] },

  // ---- The provider's own limit
  // Gmail: "550 5.4.5 Daily user sending limit exceeded" [snippet].
  { refusal: 'providerLimit', status: [550], enhanced: ['5.4.5'] },
  // Microsoft: 5.1.90 daily limit for recipients; 5.7.232, 5.7.233 and 5.7.236 the
  // organisation's daily limit for outside recipients [doc].
  { refusal: 'providerLimit', enhanced: ['5.1.90', '5.7.232', '5.7.233', '5.7.236'] },
  // Microsoft: "554 5.2.0 STOREDRV.Submission.Exception:SubmissionQuotaExceededException"
  // and "5.2.2 Submission quota exceeded" [doc].
  {
    refusal: 'providerLimit',
    text: /SubmissionQuotaExceededException|Submission quota exceeded/i,
  },
  // Amazon SES: "454 Throttling failure: Daily message quota exceeded" [snippet].
  { refusal: 'providerLimit', status: [454], text: /Daily message quota exceeded/i },
  // SendGrid: "451 Authentication failed: Maximum credits exceeded" [snippet].
  { refusal: 'providerLimit', status: [451], text: /Maximum credits exceeded/i },
  // Amazon SES: "454 Throttling failure: Maximum sending rate exceeded" [snippet].
  { refusal: 'providerRate', status: [454], text: /Maximum sending rate exceeded/i },
  // Microsoft: "432 4.3.2 Concurrent connections limit exceeded." [doc].
  { refusal: 'providerRate', status: [432], text: /Concurrent connections limit exceeded/i },

  // ---- A sending service in test mode
  // Amazon SES: "554 Message rejected: Email address is not verified." [snippet]. Said for
  // an unconfirmed From address, and for any unconfirmed person while in the sandbox.
  { refusal: 'sandbox', status: [554], text: /Email address is not verified/i },
  // Mailgun: "Sandbox subdomains are for test purposes only" [forum].
  { refusal: 'sandbox', text: /Sandbox subdomains are for test purposes only/i },
  // Resend: "You can only send testing emails to your own email address" [snippet, from
  // its web API; not seen over SMTP].
  { refusal: 'sandbox', text: /You can only send testing emails to your own email address/i },

  // ---- A full mailbox
  // Microsoft: "554 5.2.2 mailbox full; STOREDRV.Submission.Exception:QuotaExceededException"
  // is the sender's own mailbox [doc].
  { refusal: 'ownMailboxFull', enhanced: ['5.2.2'], text: /STOREDRV\.Submission/i },
  // The mailbox of the person being emailed: x.2.2 [rfc]; Gmail "452 4.2.2" [snippet].
  { refusal: 'mailboxFull', enhanced: ['4.2.2', '5.2.2'] },

  // ---- No such person
  // 5.1.1 no such mailbox, 5.1.2 no such domain, 5.1.3 not an address, 5.2.1 mailbox
  // switched off [rfc]; Microsoft 5.1.1 and "5.1.10 Recipient not found" [doc].
  { refusal: 'noSuchPerson', enhanced: ['5.1.1', '5.1.2', '5.1.3', '5.1.10', '5.2.1'] },

  // ---- Refused as spam or by the provider's rules
  // 5.7.1 "delivery not authorised, message refused" [rfc]; Gmail "550 5.7.1 This message
  // violates example.com email policy" [snippet]. Not when 5.7.1 is about relaying or
  // about not being signed in (Microsoft "Unable to relay", "Client was not
  // authenticated" [doc]): those stay as before.
  {
    refusal: 'policy',
    enhanced: ['5.7.1'],
    unless: /relay|not authenticated|authentication required/i,
  },
];

const SIGN_IN_STATUS = new Set([530, 534, 535]);
const ABOUT_ONE_PERSON = new Set<EmailRefusal>(['policy', 'mailboxFull', 'noSuchPerson']);

const field = (error: unknown, name: string): unknown =>
  typeof error === 'object' && error !== null && name in error
    ? (error as Record<string, unknown>)[name]
    : undefined;

/** The enhanced status code at the start of a reply line, e.g. `5.7.139` in `535 5.7.139 ...`. */
function enhancedCodeOf(reply: string): string {
  return /^(?:\d{3}[ -])?([245]\.\d{1,3}\.\d{1,3})(?![\d.])/m.exec(reply)?.[1] ?? '';
}

/**
 * Which known refusal a failed send or sign-in is, if any. Only a reply the
 * provider actually gave (an SMTP status of 400 or more, or a refusal the
 * Gmail API or Graph transport already named) is ever recognised: in both cases the
 * provider took nothing.
 */
export function recogniseRefusal(error: unknown): EmailRefusal | null {
  const named = field(error, 'refusal');
  if (isEmailRefusal(named)) return named;

  const status = field(error, 'responseCode');
  const reply = field(error, 'response');
  if (typeof status !== 'number' || status < 400 || typeof reply !== 'string') return null;
  const enhanced = enhancedCodeOf(reply);
  // Providers repeat the person's address, which may contain any words at all.
  const wording = reply
    .slice(0, 4_000)
    .split(/\s+/)
    .filter((word) => !word.includes('@'))
    .join(' ');
  // A refused sign-in is never about the person being emailed, whatever its codes.
  const signingIn = field(error, 'code') === 'EAUTH' || SIGN_IN_STATUS.has(status);

  for (const rule of RULES) {
    if (signingIn && ABOUT_ONE_PERSON.has(rule.refusal)) continue;
    if (rule.status && !rule.status.includes(status)) continue;
    if (rule.enhanced && !rule.enhanced.includes(enhanced)) continue;
    if (rule.text && !rule.text.test(wording)) continue;
    if (rule.unless?.test(wording)) continue;
    return rule.refusal;
  }
  return null;
}

/** HTTP answers from the Gmail API, by the `reason` in its error body. */
const GMAIL_API_REASONS: Record<string, EmailRefusal> = {
  // "Daily Limit Exceeded", 403 [snippet].
  dailyLimitExceeded: 'providerLimit',
  // "User Rate Limit Exceeded", 403 or 429 [snippet]; `rateLimitExceeded` [memory].
  userRateLimitExceeded: 'providerRate',
  rateLimitExceeded: 'providerRate',
  // "The domain administrators have disabled Gmail apps", 403 [snippet].
  domainPolicy: 'signInBlocked',
};

/**
 * Which known refusal a Gmail API error answer is, if any. `body` is the
 * parsed JSON of the answer (anything else is ignored). Sending limits are
 * answered with 429 [snippet], whatever the reason given.
 */
export function recogniseGmailApiRefusal(status: number, body: unknown): EmailRefusal | null {
  const errors = field(field(body, 'error'), 'errors');
  const reason: unknown = Array.isArray(errors) ? field(errors[0], 'reason') : undefined;
  const known = typeof reason === 'string' ? GMAIL_API_REASONS[reason] : undefined;
  if (known && (status === 403 || status === 429)) return known;
  return status === 429 ? 'providerRate' : null;
}

/** HTTP answers from Microsoft Graph, by the `code` in their error body. */
const GRAPH_CODES: Record<string, EmailRefusal> = {
  // "ErrorSendAsDenied" [doc].
  ErrorSendAsDenied: 'senderRefused',
  // "ErrorSubmissionQuotaExceeded": 10,000 emails in 24 hours [doc].
  ErrorSubmissionQuotaExceeded: 'providerLimit',
  ErrorExceededMessageLimit: 'providerLimit', // [memory]
  // The account is blocked from sending until its owner confirms it [memory].
  ErrorAccountSuspend: 'accountBlocked',
  ErrorMessageSubmissionBlocked: 'accountBlocked',
  ErrorQuotaExceeded: 'ownMailboxFull', // [memory]
  ErrorInvalidRecipients: 'noSuchPerson', // [memory]
};

/** The `code` in a Graph error body, or nothing. */
export function graphErrorCode(body: unknown): string {
  const code = field(field(body, 'error'), 'code');
  return typeof code === 'string' ? code : '';
}

/** Which known refusal a Graph error answer is, if any. 429 is "too fast" [doc]. */
export function recogniseGraphRefusal(status: number, body: unknown): EmailRefusal | null {
  const code = graphErrorCode(body);
  const known = Object.hasOwn(GRAPH_CODES, code) ? GRAPH_CODES[code] : undefined;
  if (known && status >= 400 && status < 500) return known;
  return status === 429 ? 'providerRate' : null;
}
