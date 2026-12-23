/**
 * Error codes that can cross the IPC boundary. The renderer maps each code to a
 * translated, plain-language message (see docs/glossary.md, "Wording rules");
 * technical details never reach the UI.
 */
export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'FORBIDDEN',
  'EMAIL_AUTH_FAILED',
  'EMAIL_CONNECTION_FAILED',
  'EMAIL_REFUSED',
  'TEMPLATE_INVALID',
  'IN_USE',
  'DATABASE_DAMAGED',
  'UNEXPECTED',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * Refusals from email providers that Postloom recognises and explains in
 * plain words (`errors.refusal.<name>` when connecting or sending a test,
 * and in a send's pause message or a person's reason while sending).
 * `packages/email` decides which one a provider's reply is.
 */
export const EMAIL_REFUSALS = [
  /** Sending from apps (SMTP) is switched off for the mailbox or the whole organisation. */
  'smtpOff',
  /** The organisation's security settings refused the sign-in; the password may be right. */
  'signInBlocked',
  /** The provider wants an app password, not the normal one. */
  'appPassword',
  /** The provider's own daily (or plan) limit is used up. */
  'providerLimit',
  /** The provider says "too fast": worth another try after a wait. */
  'providerRate',
  /** The provider won't send from this From address (not the signed-in one, or not confirmed). */
  'senderRefused',
  /** A sending service still in test ("sandbox") mode refused an address it hasn't confirmed. */
  'sandbox',
  /** The provider has blocked the account from sending (usually suspected spam). */
  'accountBlocked',
  /** The sender's own mailbox is full, so the provider sends nothing. */
  'ownMailboxFull',
  /** This email was refused as spam or against the provider's rules. */
  'policy',
  /** The mailbox of the person being emailed is full. */
  'mailboxFull',
  /** The address of the person being emailed doesn't exist or can't receive email. */
  'noSuchPerson',
] as const;

export type EmailRefusal = (typeof EMAIL_REFUSALS)[number];

export const isEmailRefusal = (value: unknown): value is EmailRefusal =>
  typeof value === 'string' && (EMAIL_REFUSALS as readonly string[]).includes(value);

export interface AppErrorShape {
  code: ErrorCode;
  /** i18n key for the user-facing message, e.g. `errors.emailAuthFailed`. */
  messageKey: string;
  /** Safe, non-secret details for diagnostics (never passwords or email bodies). */
  details?: Record<string, string | number | boolean>;
}

export class AppError extends Error implements AppErrorShape {
  readonly code: ErrorCode;
  readonly messageKey: string;
  readonly details?: Record<string, string | number | boolean>;

  constructor(shape: AppErrorShape, options?: { cause?: unknown }) {
    super(shape.messageKey, options);
    this.name = 'AppError';
    this.code = shape.code;
    this.messageKey = shape.messageKey;
    if (shape.details) {
      this.details = shape.details;
    }
  }

  toShape(): AppErrorShape {
    return {
      code: this.code,
      messageKey: this.messageKey,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

/** Converts anything thrown into a shape that is safe to send to the renderer. */
export function toAppErrorShape(error: unknown): AppErrorShape {
  if (error instanceof AppError) {
    return error.toShape();
  }
  return { code: 'UNEXPECTED', messageKey: 'errors.unexpected' };
}
