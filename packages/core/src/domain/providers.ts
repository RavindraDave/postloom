import type { ConnectionSecurity, ProviderId } from './entities';

/*
 * Where each setting comes from, and how sure we are of it, is recorded in
 * docs/research/provider-settings.md. Check a provider's own page before
 * changing its entry, and update that file with it.
 */

export type ProviderKind = 'mailbox' | 'service';
export type ProviderSecret = 'password' | 'appPassword' | 'key';

export interface ProviderHost {
  /** Stable id; its label is the i18n key `accounts.providers.<provider>.hosts.<id>`. */
  id: string;
  host: string;
}

export interface ProviderPreset {
  id: ProviderId;
  /** Shown on the setup tile. */
  label: string;
  host: string;
  port: number;
  security: ConnectionSecurity;
  /**
   * Approximate daily sending limit for personal accounts. Providers change
   * these without notice, so treat them as a safety ceiling, not a promise.
   * Outlook and Yahoo publish no number: theirs are Postloom's own cautious
   * choice. `null` (plan-dependent or unknown) means the app's default applies.
   */
  dailyLimit: number | null;
  /** True where `dailyLimit` is Postloom's own cautious choice, not a number the provider publishes. */
  dailyLimitIsOurs?: true;
  /**
   * A mailbox (Gmail, a company server) or a sending service: a company that
   * sends email for the person's own domain.
   */
  kind: ProviderKind;
  /**
   * What signs in to the server: the email address, a name the service gives
   * (asked for in the form), the secret itself (one token is both name and
   * password), or a fixed word such as "apikey". With 'secret' the token is
   * never kept as the sign-in name: see `storedSignInName`.
   */
  signInName: 'address' | 'separate' | 'secret' | { fixed: string };
  /**
   * What the form calls the secret: the normal password, a separate "app
   * password" for apps like Postloom, or a "key" from a sending service.
   */
  secret: ProviderSecret;
  /** Other servers the person can pick instead of `host` (regions, custom-domain servers). */
  hosts?: readonly ProviderHost[];
  /**
   * For services with one server per region and no fixed list: the server
   * name with "{region}" where the person's region code goes (see `regionHost`).
   */
  regionHostPattern?: string;
  /**
   * Address domains that suggest this provider. An entry ending in ".*"
   * matches every country's ending, e.g. "yahoo.*" matches yahoo.com and yahoo.co.in.
   */
  domains?: readonly string[];
  /** i18n key of the step-by-step help for this provider. */
  helpKey: string;
}

export const PROVIDER_PRESETS: Readonly<Record<ProviderId, ProviderPreset>> = {
  gmail: {
    id: 'gmail',
    label: 'Gmail',
    kind: 'mailbox',
    host: 'smtp.gmail.com',
    port: 587,
    security: 'starttls',
    dailyLimit: 500,
    signInName: 'address',
    secret: 'appPassword',
    domains: ['gmail.com', 'googlemail.com'],
    helpKey: 'help.providers.gmail',
  },
  outlook: {
    id: 'outlook',
    label: 'Outlook',
    kind: 'mailbox',
    host: 'smtp-mail.outlook.com',
    port: 587,
    security: 'starttls',
    dailyLimit: 300,
    dailyLimitIsOurs: true,
    signInName: 'address',
    secret: 'appPassword',
    domains: ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'],
    helpKey: 'help.providers.outlook',
  },
  yahoo: {
    id: 'yahoo',
    label: 'Yahoo Mail',
    kind: 'mailbox',
    host: 'smtp.mail.yahoo.com',
    port: 465,
    security: 'tls',
    dailyLimit: 500,
    dailyLimitIsOurs: true,
    signInName: 'address',
    secret: 'appPassword',
    domains: ['yahoo.*', 'ymail.com'],
    helpKey: 'help.providers.yahoo',
  },
  zoho: {
    id: 'zoho',
    label: 'Zoho Mail',
    kind: 'mailbox',
    host: 'smtp.zoho.com',
    port: 465,
    security: 'tls',
    dailyLimit: null,
    signInName: 'address',
    secret: 'appPassword',
    hosts: [
      { id: 'personal', host: 'smtp.zoho.com' },
      { id: 'business', host: 'smtppro.zoho.com' },
    ],
    domains: ['zoho.com', 'zohomail.com'],
    helpKey: 'help.providers.zoho',
  },
  icloud: {
    id: 'icloud',
    label: 'iCloud Mail',
    kind: 'mailbox',
    host: 'smtp.mail.me.com',
    port: 587,
    security: 'starttls',
    dailyLimit: 1000,
    signInName: 'address',
    secret: 'appPassword',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    helpKey: 'help.providers.icloud',
  },
  aol: {
    id: 'aol',
    label: 'AOL Mail',
    kind: 'mailbox',
    host: 'smtp.aol.com',
    port: 465,
    security: 'tls',
    dailyLimit: null,
    signInName: 'address',
    secret: 'appPassword',
    domains: ['aol.com'],
    helpKey: 'help.providers.other',
  },
  fastmail: {
    id: 'fastmail',
    label: 'Fastmail',
    kind: 'mailbox',
    host: 'smtp.fastmail.com',
    port: 465,
    security: 'tls',
    dailyLimit: null,
    signInName: 'address',
    secret: 'appPassword',
    domains: ['fastmail.com'],
    helpKey: 'help.providers.other',
  },
  gmx: {
    id: 'gmx',
    label: 'GMX',
    kind: 'mailbox',
    host: 'mail.gmx.com',
    port: 587,
    security: 'starttls',
    dailyLimit: null,
    signInName: 'address',
    // The normal password, or an app-specific one when two-step sign-in is on.
    secret: 'password',
    hosts: [
      { id: 'com', host: 'mail.gmx.com' },
      { id: 'net', host: 'mail.gmx.net' },
    ],
    domains: ['gmx.com', 'gmx.net', 'gmx.de'],
    helpKey: 'help.providers.other',
  },
  brevo: {
    id: 'brevo',
    label: 'Brevo',
    kind: 'service',
    host: 'smtp-relay.brevo.com',
    port: 587,
    security: 'starttls',
    dailyLimit: null,
    // Brevo shows a "Login" of its own; it is not always the account's address.
    signInName: 'separate',
    secret: 'key',
    helpKey: 'help.providers.services',
  },
  ses: {
    id: 'ses',
    label: 'Amazon SES',
    kind: 'service',
    // One server per region; the form builds the name from the region code.
    host: '',
    regionHostPattern: 'email-smtp.{region}.amazonaws.com',
    port: 587,
    security: 'starttls',
    dailyLimit: null,
    signInName: 'separate',
    secret: 'key',
    helpKey: 'help.providers.services',
  },
  sendgrid: {
    id: 'sendgrid',
    label: 'SendGrid',
    kind: 'service',
    host: 'smtp.sendgrid.net',
    port: 587,
    security: 'starttls',
    dailyLimit: null,
    signInName: { fixed: 'apikey' },
    secret: 'key',
    helpKey: 'help.providers.services',
  },
  mailgun: {
    id: 'mailgun',
    label: 'Mailgun',
    kind: 'service',
    host: 'smtp.mailgun.org',
    port: 587,
    security: 'starttls',
    dailyLimit: null,
    signInName: 'separate',
    secret: 'key',
    hosts: [
      { id: 'us', host: 'smtp.mailgun.org' },
      { id: 'eu', host: 'smtp.eu.mailgun.org' },
    ],
    helpKey: 'help.providers.services',
  },
  postmark: {
    id: 'postmark',
    label: 'Postmark',
    kind: 'service',
    host: 'smtp.postmarkapp.com',
    // Postmark has no port 465.
    port: 587,
    security: 'starttls',
    dailyLimit: null,
    // One server token is both the sign-in name and the password. It is kept
    // only as the encrypted secret (see `storedSignInName`).
    signInName: 'secret',
    secret: 'key',
    helpKey: 'help.providers.services',
  },
  mailjet: {
    id: 'mailjet',
    label: 'Mailjet',
    kind: 'service',
    host: 'in-v3.mailjet.com',
    port: 465,
    security: 'tls',
    dailyLimit: null,
    signInName: 'separate',
    secret: 'key',
    helpKey: 'help.providers.services',
  },
  resend: {
    id: 'resend',
    label: 'Resend',
    kind: 'service',
    host: 'smtp.resend.com',
    port: 465,
    security: 'tls',
    dailyLimit: null,
    signInName: { fixed: 'resend' },
    secret: 'key',
    helpKey: 'help.providers.services',
  },
  other: {
    id: 'other',
    label: 'Something else',
    kind: 'mailbox',
    host: '',
    port: 587,
    security: 'starttls',
    dailyLimit: null,
    signInName: 'address',
    secret: 'password',
    helpKey: 'help.providers.other',
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDER_PRESETS) as ProviderId[];

/** "com", "fr", "co.in", "com.br": not "shop.example", which is someone else's domain. */
const COUNTRY_ENDING = /^(com|[a-z]{2}|com?\.[a-z]{2})$/;

/** Suggests a provider from an email address, e.g. "asha@gmail.com" → gmail. */
export function guessProvider(emailAddress: string): ProviderId {
  const domain = emailAddress.trim().toLowerCase().split('@')[1] ?? '';
  if (!domain) return 'other';
  const match = Object.values(PROVIDER_PRESETS).find((preset) =>
    preset.domains?.some((known) =>
      known.endsWith('.*')
        ? domain.startsWith(known.slice(0, -1)) &&
          COUNTRY_ENDING.test(domain.slice(known.length - 1))
        : domain === known,
    ),
  );
  return match?.id ?? 'other';
}

/** A region code as services write it, e.g. "eu-west-1": nothing that could name another server. */
const REGION_CODE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The server for a region, for presets with `regionHostPattern`. Returns null
 * unless the region is a plain code (lowercase letters, digits and single
 * dashes), so what is typed can only ever fill the region's place in the name.
 */
export function regionHost(preset: ProviderPreset, region: string): string | null {
  const code = region.trim();
  if (!preset.regionHostPattern || code.length > 32 || !REGION_CODE.test(code)) return null;
  return preset.regionHostPattern.replace('{region}', code);
}

/**
 * Kept as the sign-in name of accounts whose service signs in with the key
 * itself. It says nothing: the real name is the key, which is only ever
 * stored encrypted.
 */
export const KEY_SIGN_IN_NAME = 'key';

/**
 * The sign-in name to keep for an account. Sign-in names are stored as plain
 * text, shown in the app and included in backups, so where the service signs
 * in with the key itself a fixed word is kept instead, whatever was sent.
 */
export function storedSignInName(provider: ProviderId, username: string): string {
  return PROVIDER_PRESETS[provider].signInName === 'secret' ? KEY_SIGN_IN_NAME : username;
}

/** The name to sign in to the server with: the stored one, or the key itself where the service works that way. */
export function serverSignInName(provider: ProviderId, username: string, secret: string): string {
  return PROVIDER_PRESETS[provider].signInName === 'secret' ? secret : username;
}
