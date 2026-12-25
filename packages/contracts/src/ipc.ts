import {
  DKIM_STATES,
  DMARC_STATES,
  isPlausibleEmail,
  PROVIDER_IDS,
  SPF_STATES,
  type AppErrorShape,
  type DomainCheck,
  type ProviderId,
} from '@postloom/core';
import {
  assetIdSchema,
  EMAIL_FONTS,
  senderSignatureSchema,
  writeDocumentSchema,
} from '@postloom/editor';
import { z } from 'zod';

/**
 * The complete IPC surface between the renderer and the main process
 * (PLAN.md §6.5). Every request is validated against `input` in the main
 * process and every response against `output` before it is returned.
 * Adding a channel here is the only way to expose new capability to the UI.
 */

export const appInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  platform: z.enum(['win32', 'darwin', 'linux']),
});

/** A newer version, when there is one (the app only links to its download page). */
export const updateStatusSchema = z.object({
  state: z.enum(['upToDate', 'available', 'unknown', 'managedByStore', 'off']),
  latestVersion: z.string().max(64).nullable(),
  checkedAt: z.string().nullable(),
});

/** Upper bound on template source size accepted over IPC (1 MB of text). */
export const MAX_TEMPLATE_SOURCE_LENGTH = 1_000_000;

export const renderPreviewInputSchema = z.object({
  mjml: z.string().min(1).max(MAX_TEMPLATE_SOURCE_LENGTH),
});

export const renderPreviewOutputSchema = z.object({
  html: z.string(),
  text: z.string(),
  warnings: z.array(z.string()),
});

// ---------------------------------------------------------------- Preferences

export const preferencesSchema = z.object({
  /** Follow the computer's light/dark setting, or force one. */
  colorScheme: z.enum(['auto', 'light', 'dark']),
  /** Text size, as a multiple of normal (Settings → "Text size"). */
  textScale: z.number().min(0.9).max(1.3),
  /** Always show the "Ready to send?" confirmation. */
  confirmBeforeSend: z.boolean(),
  /** How long finished sends stay in History, in days; 0 keeps them forever. */
  historyDays: z.union([z.literal(0), z.literal(30), z.literal(90), z.literal(365)]),
  /** Wait between emails, for senders and accounts without their own (Settings → Sending). */
  delayMs: z.number().int().min(0).max(600_000),
  /** Most emails a day from any one account, unless the account or provider allows fewer. */
  dailyLimit: z.number().int().min(1).max(100_000),
  /** Look for a newer version on the download page, once a day (not in Store installs). */
  checkForUpdates: z.boolean(),
});

export const DEFAULT_PREFERENCES: Preferences = {
  colorScheme: 'auto',
  textScale: 1,
  confirmBeforeSend: true,
  historyDays: 0,
  delayMs: 2000,
  dailyLimit: 450,
  checkForUpdates: true,
};

/**
 * "Open Postloom when I sign in to this computer", as the computer has it now:
 * - `switch`: Postloom can switch it; `needsApproval` when macOS wants the
 *   person to allow it in System Settings first.
 * - `windowsSettings`: a Microsoft Store install, where only the person can
 *   switch it, in Windows Settings, and Postloom can't see the answer.
 * - `unavailable`: not offered (running from source).
 */
export const signInStartSchema = z.discriminatedUnion('how', [
  z.object({ how: z.literal('switch'), on: z.boolean(), needsApproval: z.boolean() }),
  z.object({ how: z.literal('windowsSettings') }),
  z.object({ how: z.literal('unavailable') }),
]);
export type SignInStart = z.infer<typeof signInStartSchema>;

// ------------------------------------------------------------------ Templates

const idSchema = z.string().min(1).max(64);
const templateNameSchema = z.string().trim().min(1).max(120);
const subjectSchema = z
  .string()
  .max(300)
  .refine((value) => !/[\r\n]/.test(value), 'Subjects cannot contain line breaks');

export const templateSummarySchema = z.object({
  id: idSchema,
  name: z.string(),
  category: z.string().nullable(),
  subject: z.string(),
  editorMode: z.enum(['write', 'design']),
  /** Spreadsheet columns the template uses ("Details it uses from your list"). */
  fields: z.array(z.string()),
  updatedAt: z.string(),
});

export const templateDetailSchema = templateSummarySchema.extend({
  document: writeDocumentSchema,
  defaultSenderProfileId: idSchema.nullable(),
});

export const templateVersionSchema = z.object({
  versionNo: z.number().int().positive(),
  subject: z.string(),
  note: z.string().nullable(),
  createdAt: z.string(),
});

export const createTemplateInputSchema = z.object({
  name: templateNameSchema,
  subject: subjectSchema,
  category: z.string().trim().max(60).nullable().optional(),
  document: writeDocumentSchema.optional(),
  editorMode: z.enum(['write', 'design']).optional(),
});

export const saveTemplateInputSchema = z.object({
  id: idSchema,
  name: templateNameSchema.optional(),
  subject: subjectSchema.optional(),
  document: writeDocumentSchema.optional(),
  defaultSenderProfileId: idSchema.nullable().optional(),
  editorMode: z.enum(['write', 'design']).optional(),
  /** True for a manual save: also keeps a version to restore later. */
  snapshot: z.boolean().optional(),
});

/** A SHA-256, standing for exactly what a person was shown. */
const fingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

const byId = z.object({ id: idSchema });
const reviewedRowSchema = byId.extend({
  fingerprint: fingerprintSchema,
  rowNo: z.number().int(),
});
const ok = z.object({ ok: z.literal(true) });

// ------------------------------------------------------ Accounts and senders

const emailSchema = z
  .string()
  .trim()
  .max(254)
  .refine((value) => isPlausibleEmail(value), 'Not a valid email address');

const hostSchema = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .regex(/^[A-Za-z0-9.-]+$/, 'Server names contain only letters, digits, dots and dashes');

const connectionSchema = z.object({
  host: hostSchema,
  port: z.number().int().min(1).max(65535),
  security: z.enum(['tls', 'starttls']),
  username: z.string().trim().min(1).max(254),
});

/**
 * App passwords are typed by the person, so they cross IPC renderer → main
 * once. They are never sent back to the renderer.
 */
const passwordSchema = z.string().min(1).max(256);

/** Every provider the app has settings for; the list itself lives in `@postloom/core`. */
export const providerIdSchema = z.enum(PROVIDER_IDS as [ProviderId, ...ProviderId[]]);

/** How an account signs in: a password, or Google's or Microsoft's own sign-in. */
export const accountAuthSchema = z.enum(['password', 'google', 'microsoft']);
export const signInProviderSchema = z.enum(['google', 'microsoft']);

export const emailAccountSchema = connectionSchema.extend({
  id: idSchema,
  name: z.string(),
  provider: providerIdSchema,
  /**
   * The address this account sends from. Accounts saved before it was kept
   * apart show their sign-in name here, which is not always an address.
   */
  address: z.string(),
  auth: accountAuthSchema,
  hasPassword: z.boolean(),
  dailyLimit: z.number().int().nullable(),
  delayMs: z.number().int().nullable(),
  lastTestedAt: z.string().nullable(),
  lastTestOk: z.boolean().nullable(),
  /** How many senders send through this account ("Used by 2 senders"). */
  senderCount: z.number().int(),
  /** Whether the person confirmed this account's own daily limit above the provider's figure. */
  limitAboveProviderConfirmed: z.boolean(),
});

export const createAccountInputSchema = connectionSchema.extend({
  name: z.string().trim().min(1).max(80),
  provider: providerIdSchema,
  /** The address emails come from; the sign-in name (`username`) may be something else. */
  address: emailSchema,
  password: passwordSchema,
  dailyLimit: z.number().int().min(1).max(100_000).nullable().optional(),
  delayMs: z.number().int().min(0).max(60_000).nullable().optional(),
});

/**
 * Editing an account. Only what is given changes. The provider can't change:
 * connect a new account for that.
 */
export const updateAccountInputSchema = createAccountInputSchema
  .omit({ provider: true })
  .partial()
  .extend({
    id: idSchema,
    /**
     * The person agreed, after being shown the provider's figure, that this
     * account may send more than it. A daily limit above that figure is
     * refused without it (ADR 0011).
     */
    confirmLimitAboveProvider: z.boolean().optional(),
    /** With a new address: also move the senders that send from the old one. */
    updateSenderAddresses: z.boolean().optional(),
  });

export const testConnectionInputSchema = connectionSchema.extend({ password: passwordSchema });

const sourceSchema = z.enum(['app', 'account', 'sender', 'provider']);
const inheritedNumberSchema = z.object({ value: z.number(), source: sourceSchema });

// ----------------------------------------------------- Pictures and brand looks

/** A stored picture (never the bytes: the app serves those itself). */
export const assetSchema = z.object({
  id: idSchema,
  mime: z.string(),
  size: z.number().int(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  name: z.string().nullable(),
});

const hexColourSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #0E6B66');

/** A sender's brand look: logo, colour and font used in its emails. */
export const brandSchema = z.object({
  primaryColor: hexColourSchema,
  fontFamily: z.enum(EMAIL_FONTS.map((font) => font.stack) as [string, ...string[]]),
  logo: z
    .object({ assetId: assetIdSchema, width: z.number().int(), height: z.number().int() })
    .nullable(),
});

export const brandInputSchema = brandSchema.omit({ logo: true }).extend({
  logoAssetId: assetIdSchema.nullable(),
});

export const senderSchema = z.object({
  id: idSchema,
  name: z.string(),
  emailAccountId: idSchema,
  fromName: z.string(),
  fromAddress: z.string(),
  replyTo: z.string().nullable(),
  /** Copied in on every email this sender sends, besides the list's own Cc and Bcc. */
  defaultCc: z.array(z.string()),
  defaultBcc: z.array(z.string()),
  delayMs: z.number().int().nullable(),
  /** The sender's signature, placed in templates with a Signature block. */
  signature: senderSignatureSchema.nullable(),
  templateCount: z.number().int(),
  /** The sender's brand look, if it has one. */
  brand: brandSchema.nullable(),
  /** Values in force after inheritance, and where each comes from. */
  effective: z.object({ delayMs: inheritedNumberSchema, dailyLimit: inheritedNumberSchema }),
});

const nameInHeaderSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[\r\n"<>]/.test(value), 'Names cannot contain line breaks, quotes or < >');

const domainName = z.string().max(254);
export const domainCheckSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('own'),
    domain: domainName,
    spf: z.enum(SPF_STATES),
    dkim: z.enum(DKIM_STATES),
    dmarc: z.enum(DMARC_STATES),
    include: z.string().max(100).nullable(),
  }),
  z.object({ kind: z.literal('provider'), domain: domainName }),
  z.object({ kind: z.literal('mismatch'), domain: domainName }),
  z.object({ kind: z.literal('noDomain'), domain: domainName }),
]) satisfies z.ZodType<DomainCheck>;

/** Most people a sender can always copy in, for Cc and for Bcc. */
export const MAX_COPIES = 5;
const copiesSchema = z.array(emailSchema).max(MAX_COPIES);

export const createSenderInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  emailAccountId: idSchema,
  fromName: nameInHeaderSchema,
  fromAddress: emailSchema,
  replyTo: emailSchema.nullable().optional(),
  defaultCc: copiesSchema.optional(),
  defaultBcc: copiesSchema.optional(),
  delayMs: z.number().int().min(0).max(60_000).nullable().optional(),
  signature: senderSignatureSchema.nullable().optional(),
});

export const updateSenderInputSchema = createSenderInputSchema.partial().extend({ id: idSchema });

/** "Send me a test": the template as it is now, from one of your senders. */
export const sendTemplateTestInputSchema = z.object({
  id: idSchema,
  senderId: idSchema,
  /** Defaults to the sender's email account address. */
  to: emailSchema.optional(),
  /** One person's details from the list; without them details show as [First Name]. */
  values: z.record(z.string().max(200), z.string().max(10_000)).optional(),
});

// ------------------------------------------------------------- Recipients

const columnNameSchema = z.string().min(1).max(200);

export const columnMappingSchema = z.object({
  to: columnNameSchema.nullable(),
  cc: columnNameSchema.nullable(),
  bcc: columnNameSchema.nullable(),
  enabled: columnNameSchema.nullable(),
  attachments: columnNameSchema.nullable(),
});

export const fieldMapSchema = z.record(z.string().max(64), columnNameSchema.nullable());

/** A spreadsheet the person picked, kept in the main process (never its path). */
const listRefSchema = z.object({
  token: z.uuid(),
  sheet: z.string().max(200),
  /** Once a template is chosen, its personal details are matched to columns too. */
  templateId: idSchema.optional(),
});

/** Most saved lists kept at once. */
export const MAX_SAVED_LISTS = 100;

const pickedListSchema = z.object({
  token: z.uuid(),
  fileName: z.string(),
  sheets: z.array(z.object({ name: z.string(), rowCount: z.number().int() })),
});

const listChoicesSchema = listRefSchema.extend({
  mapping: columnMappingSchema,
  fieldMap: fieldMapSchema,
  /** Addresses that get none of these emails, not even as a copy (people who replied). */
  leaveOut: z.array(z.string().max(320)).max(100_000).optional(),
});

export const recipientProblemSchema = z.object({
  id: z.enum([
    'missingColumn',
    'noAddress',
    'invalidAddress',
    'overDailyLimit',
    'emptyDetail',
    'duplicate',
    'doNotEmail',
    'doNotEmailSome',
    'disabled',
    'largeSend',
    'attachmentMissing',
    'attachmentBlocked',
    'attachmentNetwork',
    'attachmentTooBig',
    'attachmentOutside',
  ]),
  severity: z.enum(['mustFix', 'worthALook', 'info']),
  rows: z.array(z.number().int()),
  values: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  /** For `doNotEmailSome`: the addresses on the "Do not email" list taken off each row's email. */
  leftOff: z
    .array(z.object({ rowNo: z.number().int(), addresses: z.array(z.string()) }))
    .optional(),
});

export const listCheckSchema = z.object({
  problems: z.array(recipientProblemSchema),
  /** Row numbers of the people who will get an email, in order. */
  toSendRows: z.array(z.number().int()),
  leftOut: z.object({
    skipped: z.number().int(),
    disabled: z.number().int(),
    doNotEmail: z.number().int(),
    duplicate: z.number().int(),
  }),
  dailyLimit: z.number().int(),
  remainingToday: z.number().int(),
  /** Files attached across everyone who'll get an email. */
  attachments: z.object({
    files: z.number().int(),
    bytes: z.number().int(),
    /** Folders the files come from that the person hasn't approved yet. */
    outsideFolders: z.array(z.string()),
  }),
});

export const checkListInputSchema = listChoicesSchema.extend({
  templateId: idSchema,
  senderId: idSchema,
  skipRows: z.array(z.number().int()).max(25_000),
  sendDuplicatesOnce: z.boolean(),
});

// ------------------------------------------------------------------ Sends

export const pauseReasonSchema = z.enum([
  'user',
  'dailyLimit',
  'auth',
  'connection',
  'interrupted',
  'sleep',
  // The email provider refused in a way that would stop every email.
  'providerLimit',
  'smtpOff',
  'signInBlocked',
  'senderRefused',
  'sandbox',
  'accountBlocked',
  'ownMailboxFull',
  'refused',
  // A scheduled send found its sender or its files changed, and waits to be looked at.
  'changed',
]);

const countSchema = z.number().int().min(0);

// ---------------------------------------------------------- Scheduled sends

/** A date and time as read off a clock on the wall (`month` is 1-12). */
export const localDateTimeSchema = z.object({
  year: z.number().int().min(1970).max(9999),
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
  hour: z.number().int().min(0).max(23),
  minute: z.number().int().min(0).max(59),
});

/** When a send should start by itself: a clock time, in a time zone (the computer's when left out). */
export const scheduleChoiceSchema = z.object({
  local: localDateTimeSchema,
  /** An IANA time zone name, e.g. `Asia/Kolkata`. */
  zone: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_+\-/]+$/)
    .optional(),
});

/** What the "Send later" picker starts with. */
export const scheduleOptionsSchema = z.object({
  /** The computer's time zone. */
  zone: z.string(),
  /** A time to offer first: tomorrow at 9:00. */
  suggested: localDateTimeSchema,
  /** The first and last day that can be picked (`YYYY-MM-DD`, on the computer's clock). */
  firstDay: z.string(),
  lastDay: z.string(),
});

/** What a picked time comes to, shown before anything is saved. */
export const scheduleTimePreviewSchema = z.object({
  /** Why this time can't be used, if it can't. */
  problem: z.enum(['invalid', 'past', 'tooFar']).nullable(),
  /** The moment (ISO, UTC), when the time is real. */
  scheduledFor: z.string().nullable(),
  /** What the clock in that zone shows then. */
  local: localDateTimeSchema.nullable(),
  zone: z.string(),
  /**
   * `skipped`: the clocks go forward over the time picked, so the next real
   * minute is used. `repeated`: the clocks go back and the time happens
   * twice; the first is used.
   */
  adjusted: z.enum(['none', 'skipped', 'repeated']),
});

/** Why a scheduled send is on hold. */
export const holdReasonsSchema = z.object({
  /** The sender's From address changed, or the sender now uses another Email Account. */
  senderChanged: z.boolean(),
  /** People whose files to attach are missing, private or too big, by spreadsheet row. */
  attachments: z
    .array(
      z.object({
        rowNo: z.number().int(),
        problem: z.enum([
          'attachmentMissing',
          'attachmentBlocked',
          'attachmentTooBig',
          'attachmentMoved',
        ]),
      }),
    )
    .max(25_000),
});

export const sendSummarySchema = z.object({
  id: idSchema,
  status: z.enum(['draft', 'ready', 'sending', 'paused', 'stopped', 'finished']),
  pauseReason: pauseReasonSchema.nullable(),
  /** True while emails are actually going out (the sending process is running). */
  running: z.boolean(),
  templateName: z.string(),
  senderName: z.string(),
  accountName: z.string(),
  fileName: z.string(),
  counts: z.object({
    pending: countSchema,
    sending: countSchema,
    sent: countSchema,
    failed: countSchema,
    skipped: countSchema,
    uncertain: countSchema,
  }),
  /** Who's being emailed right now. */
  current: z.object({ rowNo: z.number().int(), to: z.string() }).nullable(),
  /** Rough time left, in milliseconds. */
  etaMs: z.number().min(0),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  /**
   * Where a send that starts by itself stands, or null for any other send.
   * `scheduled`: set to start later. `carryingOn`: reached the daily limit
   * and starts again by itself. `missed`: its time passed without it
   * starting, and it waits for an answer. `onHold`: it found something
   * changed when it was about to start, and waits to be looked at.
   */
  schedule: z.enum(['scheduled', 'carryingOn', 'missed', 'onHold']).nullable(),
  /** When it starts by itself next (ISO, UTC); kept on a missed send to say when it was due. */
  scheduledFor: z.string().nullable(),
  /** The time zone that time was picked in. */
  scheduledZone: z.string().nullable(),
  /** Whether the person chose, for this send, that it carries on by itself after the daily limit. */
  carryOn: z.boolean(),
  /** The AI app that prepared it, for a person to approve; null for a person's own sends. */
  preparedBy: z.string().nullable(),
  /** Set when such a send ended without approval: it can never go out. */
  closedBecause: z.enum(['declined', 'expired', 'withdrawn']).nullable(),
});

/** A send an AI app prepared, as the person is asked to approve it (ADR 0010 §6). */
export const sendReviewSchema = z.object({
  id: idSchema,
  preparedBy: z.string(),
  note: z.string(),
  /** When it ends unsent if nobody approves it. */
  expiresAt: z.string(),
  /** Stands for exactly these emails; approving sends it back. */
  fingerprint: fingerprintSchema,
  templateName: z.string(),
  senderName: z.string(),
  from: z.object({ name: z.string(), address: z.string() }),
  replyTo: z.string().nullable(),
  accountName: z.string(),
  accountAddress: z.string(),
  fileName: z.string(),
  /** Row numbers of the people who will get an email, in order. */
  toSendRows: z.array(z.number().int()),
  leftOut: z.object({
    skipped: countSchema,
    disabled: countSchema,
    doNotEmail: countSchema,
    duplicate: countSchema,
  }),
  remainingToday: countSchema,
  delayMs: z.number().min(0),
});

/** One person's email in such a send, made exactly as it would go out. */
export const reviewEmailSchema = z.object({
  rowNo: z.number().int(),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  bcc: z.array(z.string()),
  subject: z.string(),
  html: z.string(),
  /** Where every link in it really goes. */
  links: z.array(z.string()),
  attachments: z.array(
    z.object({
      name: z.string(),
      folder: z.string(),
      /** False when it is missing, private or too big, so this person's email would fail. */
      usable: z.boolean(),
    }),
  ),
});

export const sendProblemSchema = z.object({
  rowNo: z.number().int(),
  to: z.string(),
  /** `sent`: the email went to others in the row, but was refused for these addresses. */
  status: z.enum(['failed', 'uncertain', 'skipped', 'sent']),
  /** A short reason code, shown in plain words (e.g. `rejected:550`). */
  errorCode: z.string().nullable(),
  /** The row's addresses that could go on the "Do not email" list. */
  addresses: z.array(z.string()).optional(),
  /** True when every one of them is on it already. */
  onDoNotEmailList: z.boolean().optional(),
});

// ---------------------------------------------------------- "Do not email" list

/** Most text accepted when adding addresses in one go (about 3,000 addresses). */
export const MAX_DO_NOT_EMAIL_TEXT = 100_000;
export const MAX_DO_NOT_EMAIL_REASON = 200;
/** Most entries of the list sent to the screen at a time. */
export const MAX_DO_NOT_EMAIL_PAGE = 100;
/** Most "not an address" pieces sent back after adding (the count is always exact). */
export const MAX_NOT_VALID_SHOWN = 20;
/** Most people shown when looking for someone in a send. */
export const MAX_PEOPLE_FOUND = 20;

export const doNotEmailEntrySchema = z.object({
  email: z.string(),
  /** Why, in the person's own words; may be empty. */
  reason: z.string(),
  addedAt: z.string(),
});

export const doNotEmailPageSchema = z.object({
  entries: z.array(doNotEmailEntrySchema).max(MAX_DO_NOT_EMAIL_PAGE),
  /** How many entries match the search (all of them when there is none). */
  matching: z.number().int().min(0),
  /** How many addresses are on the list altogether. */
  total: z.number().int().min(0),
});

/** AI apps that can be connected at once (ADR 0010 §7). */
export const MAX_AI_APPS = 5;
export const MAX_AI_APP_NAME = 60;

export const aiAppsStatusSchema = z.object({
  on: z.boolean(),
  /** Where AI apps connect; null while nothing is listening. */
  address: z.string().nullable(),
  /** Switched on, but another program is using the address. */
  blocked: z.boolean(),
  apps: z.array(
    z.object({
      id: idSchema,
      name: z.string(),
      /** False after restoring a backup: it needs a new key. */
      hasKey: z.boolean(),
      seesPeople: z.boolean(),
      lastUsedAt: z.string().nullable(),
      /** The folder is for the person, to tell files apart; an AI app only gets the name. */
      files: z.array(z.object({ id: idSchema, name: z.string(), folder: z.string() })),
    }),
  ),
  activity: z.array(
    z.object({
      at: z.string(),
      appName: z.string().nullable(),
      what: z.string(),
      detail: z.string().nullable(),
    }),
  ),
});
export type AiAppsStatus = z.infer<typeof aiAppsStatusSchema>;

export const aiAppKeySchema = z.object({
  id: idSchema,
  key: z.string(),
  status: aiAppsStatusSchema,
});

export const addDoNotEmailInputSchema = z.object({
  /** One address or many, as typed or pasted. */
  text: z.string().min(1).max(MAX_DO_NOT_EMAIL_TEXT),
  // One line of plain text: line breaks become spaces.
  reason: z
    .string()
    .max(MAX_DO_NOT_EMAIL_REASON)
    .transform((value) => value.replace(/\s+/g, ' ').trim())
    .optional(),
});

export const addDoNotEmailResultSchema = z.object({
  added: z.number().int().min(0),
  alreadyThere: z.number().int().min(0),
  notValid: z.number().int().min(0),
  /** The first few pieces that weren't addresses, as typed (shortened). */
  notValidShown: z.array(z.string().max(100)).max(MAX_NOT_VALID_SHOWN),
});

export const sendPersonSchema = z.object({
  rowNo: z.number().int(),
  to: z.string(),
  status: z.enum(['pending', 'sending', 'sent', 'failed', 'skipped', 'uncertain']),
  addresses: z.array(z.string()),
  onDoNotEmailList: z.boolean(),
});

export const backupSchema = z.object({
  fileName: z.string(),
  /** "daily", "manual", or "before-…" (taken automatically before an upgrade). */
  kind: z.string(),
  createdAt: z.string(),
  sizeBytes: z.number().int(),
});

export const secretProtectionSchema = z.enum(['keychain', 'weak', 'unavailable']);

// ------------------------------------------------------------------- Contract

export const ipcContract = {
  'app:getInfo': { input: z.undefined(), output: appInfoSchema },
  'app:getSecurity': {
    input: z.undefined(),
    output: z.object({ secretProtection: secretProtectionSchema }),
  },
  'accounts:list': { input: z.undefined(), output: z.array(emailAccountSchema) },
  'accounts:create': { input: createAccountInputSchema, output: emailAccountSchema },
  'accounts:update': { input: updateAccountInputSchema, output: emailAccountSchema },
  'accounts:delete': { input: byId, output: ok },
  /** Signs in without sending (setup wizard, before saving). */
  'accounts:testConnection': { input: testConnectionInputSchema, output: ok },
  /** Which sign-ins (Google, Microsoft) this build offers. */
  'accounts:signInProviders': { input: z.undefined(), output: z.array(signInProviderSchema) },
  /**
   * Signs in with Google or Microsoft in the browser and saves the account
   * (or, with accountId, signs a saved account in again).
   */
  'accounts:signIn': {
    input: z.object({
      provider: signInProviderSchema,
      accountId: idSchema.optional(),
      name: z.string().trim().max(80).optional(),
    }),
    output: emailAccountSchema,
  },
  /** Stops waiting for a sign-in the person gave up on. */
  'accounts:signInCancel': { input: z.undefined(), output: ok },
  /** Signs in with a saved account and records the result. */
  'accounts:test': { input: byId, output: emailAccountSchema },
  'accounts:sendTestEmail': {
    input: byId.extend({ to: emailSchema.optional() }),
    output: z.object({ sentTo: z.string() }),
  },
  'senders:list': { input: z.undefined(), output: z.array(senderSchema) },
  'senders:create': { input: createSenderInputSchema, output: senderSchema },
  'senders:update': { input: updateSenderInputSchema, output: senderSchema },
  'senders:delete': { input: byId, output: ok },
  'senders:setBrand': {
    input: z.object({ id: idSchema, brand: brandInputSchema.nullable() }),
    output: senderSchema,
  },
  /** Looks up whether the sender's domain lets its account send for it. */
  'senders:checkDomain': { input: byId, output: domainCheckSchema },
  /** Opens the computer's file picker; null if the person cancels. */
  'assets:pickImage': { input: z.undefined(), output: assetSchema.nullable() },
  /** Total bytes of the given pictures (for the checklist's "heavy pictures" warning). */
  'assets:totalSize': {
    input: z.object({ ids: z.array(assetIdSchema).max(100) }),
    output: z.object({ bytes: z.number().int() }),
  },
  'settings:get': { input: z.undefined(), output: preferencesSchema },
  'settings:update': { input: preferencesSchema.partial(), output: preferencesSchema },
  'templates:renderPreview': { input: renderPreviewInputSchema, output: renderPreviewOutputSchema },
  'templates:list': { input: z.undefined(), output: z.array(templateSummarySchema) },
  'templates:get': { input: byId, output: templateDetailSchema },
  'templates:create': { input: createTemplateInputSchema, output: templateDetailSchema },
  'templates:save': { input: saveTemplateInputSchema, output: templateDetailSchema },
  'templates:delete': { input: byId, output: ok },
  'templates:restore': { input: byId, output: ok },
  'templates:versions': { input: byId, output: z.array(templateVersionSchema) },
  /** Opens the computer's file picker for a spreadsheet; null if cancelled. */
  'recipients:pick': { input: z.undefined(), output: pickedListSchema.nullable() },
  /** Saved lists: a name for a spreadsheet, never the people in it or its folder. */
  'recipients:saved': {
    input: z.undefined(),
    output: z.array(
      z.object({ id: z.uuid(), name: z.string(), fileName: z.string(), sheet: z.string() }),
    ),
  },
  /** Remembers where a picked list's file is and which columns to use. */
  'recipients:save': {
    input: z.object({
      token: z.uuid(),
      sheet: z.string().max(200),
      name: z.string().trim().min(1).max(80),
      mapping: columnMappingSchema,
    }),
    output: ok,
  },
  /** Reads a saved list's spreadsheet again, as it is now. */
  'recipients:openSaved': {
    input: z.object({ id: z.uuid() }),
    output: z.object({
      list: pickedListSchema,
      name: z.string(),
      sheet: z.string(),
      mapping: columnMappingSchema,
      /** Its columns aren't what they were, so other ones were picked. */
      columnsChanged: z.boolean(),
    }),
  },
  /**
   * Everyone who got a send's email, as a list to write to again. The person
   * takes out whoever has replied: Postloom only sends, and can't see replies.
   */
  'recipients:openFollowUp': {
    input: byId,
    output: z.object({
      list: pickedListSchema,
      sheet: z.string(),
      mapping: columnMappingSchema,
      templateName: z.string(),
      senderId: idSchema,
      sentAt: z.string(),
      people: z.array(
        z.object({
          to: z.string(),
          /** A little from their first row, to tell people apart. */
          details: z.string(),
        }),
      ),
    }),
  },
  /** Forgets a saved list; the spreadsheet itself isn't touched. */
  'recipients:forgetSaved': { input: z.object({ id: z.uuid() }), output: ok },
  /** The sheet's columns, a sample of rows and the best guess at matching them. */
  'recipients:inspect': {
    input: listRefSchema,
    output: z.object({
      headers: z.array(z.string()),
      sample: z.array(z.object({ rowNo: z.number().int(), cells: z.array(z.string()) })),
      rowCount: z.number().int(),
      mapping: columnMappingSchema,
      fields: z.array(z.object({ name: z.string(), hasFallback: z.boolean() })),
      fieldMap: fieldMapSchema,
    }),
  },
  /** Checks everyone before sending (and remembers the column choices). */
  'recipients:check': { input: checkListInputSchema, output: listCheckSchema },
  /** Starts sending to everyone who passed the check. */
  'sends:start': {
    input: checkListInputSchema.extend({
      /** Carry on by itself the next day after the daily limit; never assumed. */
      carryOn: z.boolean().optional(),
    }),
    output: sendSummarySchema,
  },
  /** Makes a send that starts by itself at the time picked ("Send later"). */
  'sends:schedule': {
    input: checkListInputSchema.extend({ when: scheduleChoiceSchema, carryOn: z.boolean() }),
    output: sendSummarySchema,
  },
  /** The computer's time zone and a first time to offer in the picker. */
  'sends:scheduleOptions': { input: z.undefined(), output: scheduleOptionsSchema },
  /** What a picked time comes to (and whether it can be used), before saving. */
  'sends:previewTime': { input: scheduleChoiceSchema, output: scheduleTimePreviewSchema },
  /** "Change the time", and "Pick a new time" for a missed send. */
  'sends:changeTime': {
    input: byId.extend({ when: scheduleChoiceSchema }),
    output: sendSummarySchema,
  },
  /** Takes the time away: a send that never started is stopped; one paused at the limit stays paused. */
  'sends:cancelSchedule': { input: byId, output: sendSummarySchema },
  /** Whether this send carries on by itself after the daily limit. */
  'sends:setCarryOn': { input: byId.extend({ carryOn: z.boolean() }), output: sendSummarySchema },
  /** Why a send on hold was held, worked out afresh. */
  'sends:heldBecause': { input: byId, output: holdReasonsSchema },
  'sends:get': { input: byId, output: sendSummarySchema },
  /** What a send prepared by an AI app would do. Changes nothing. */
  'sends:review': { input: byId, output: sendReviewSchema },
  /** One person's email in the send being reviewed. */
  'sends:reviewEmail': { input: reviewedRowSchema, output: reviewEmailSchema },
  /** Sends that email to the account's own address, never to the person. */
  'sends:reviewTest': { input: reviewedRowSchema, output: z.object({ sentTo: z.string() }) },
  /** Starts it, only if it is still exactly what was reviewed. */
  'sends:approve': {
    input: byId.extend({ fingerprint: fingerprintSchema }),
    output: sendSummarySchema,
  },
  /** Recent sends, newest first. */
  'sends:list': { input: z.undefined(), output: z.array(sendSummarySchema) },
  /** Pause after the email going out now. */
  'sends:pause': { input: byId, output: sendSummarySchema },
  'sends:resume': { input: byId, output: sendSummarySchema },
  /** Stop after the email going out now (can be resumed later). */
  'sends:stop': { input: byId, output: sendSummarySchema },
  /** Puts people whose email failed back in the queue and carries on. */
  'sends:retryFailed': { input: byId, output: sendSummarySchema },
  /** Emails that may or may not have gone out: send them again, or skip them. */
  'sends:resolveUncertain': {
    input: z.object({ id: idSchema, action: z.enum(['resend', 'skip']) }),
    output: sendSummarySchema,
  },
  /** Saves a report of everyone in the send (CSV), where the person chooses. */
  'sends:exportReport': {
    input: byId,
    output: z.object({ saved: z.boolean(), fileName: z.string().nullable() }),
  },
  /** People not emailed, and why (failed, uncertain, left out). */
  'sends:problems': { input: byId, output: z.array(sendProblemSchema) },
  /** People in a send whose address holds the typed text (to stop emailing one of them). */
  'sends:findPeople': {
    input: byId.extend({ search: z.string().trim().min(1).max(100) }),
    output: z.array(sendPersonSchema).max(MAX_PEOPLE_FOUND),
  },
  /** The "Do not email" list, a page at a time, newest first. */
  'suppression:list': {
    input: z.object({
      search: z.string().max(100),
      offset: z.number().int().min(0).max(10_000_000),
      limit: z.number().int().min(1).max(MAX_DO_NOT_EMAIL_PAGE),
    }),
    output: doNotEmailPageSchema,
  },
  /** Adds the addresses found in the text; says how many were new, there already, or not addresses. */
  'suppression:add': { input: addDoNotEmailInputSchema, output: addDoNotEmailResultSchema },
  /** AI apps (ADR 0010): the switch, the connected apps, their files, and what they did. */
  'aiapps:status': { input: z.undefined(), output: aiAppsStatusSchema },
  'aiapps:setOn': { input: z.object({ on: z.boolean() }), output: aiAppsStatusSchema },
  /** Connects an AI app. Its key is returned this once and can't be read again. */
  'aiapps:connect': {
    input: z.object({ name: z.string().trim().min(1).max(MAX_AI_APP_NAME) }),
    output: aiAppKeySchema,
  },
  /** A new key for an app; the old one stops working at once. */
  'aiapps:newKey': { input: byId, output: aiAppKeySchema },
  'aiapps:setSeesPeople': { input: byId.extend({ on: z.boolean() }), output: aiAppsStatusSchema },
  /** Opens the computer's file picker; the chosen spreadsheet is the app's to use. */
  'aiapps:addFile': { input: byId, output: aiAppsStatusSchema },
  'aiapps:removeFile': { input: byId.extend({ fileId: idSchema }), output: aiAppsStatusSchema },
  'aiapps:remove': { input: byId, output: aiAppsStatusSchema },
  /** Takes one address off the list, so the person can be emailed again. */
  'suppression:remove': { input: z.object({ email: z.string().min(1).max(254) }), output: ok },
  /** One person's addresses and details, for the preview. */
  'recipients:row': {
    input: listChoicesSchema.extend({
      rowNo: z.number().int().min(1),
      /** Shows the people this sender always copies in too. */
      senderId: idSchema.optional(),
    }),
    output: z.object({
      rowNo: z.number().int(),
      to: z.array(z.string()),
      cc: z.array(z.string()),
      bcc: z.array(z.string()),
      values: z.record(z.string(), z.string()),
      attachments: z.array(
        z.object({
          name: z.string(),
          size: z.number().int(),
          problem: z.enum(['missing', 'blocked', 'network']).nullable(),
          /** The folder it's in, when the person hasn't approved that one yet. */
          outsideFolder: z.string().nullable(),
        }),
      ),
    }),
  },
  /** Trusts the folders the person was shown; any other is ignored. */
  'recipients:approveFolders': {
    input: z.object({ token: z.uuid(), folders: z.array(z.string()) }),
    output: ok,
  },
  /** The folders trusted for attachments so far. */
  'recipients:trustedFolders': {
    input: z.undefined(),
    output: z.object({ folders: z.array(z.string()) }),
  },
  /** Stops trusting a folder: files in it are pointed out again. */
  'recipients:forgetFolder': { input: z.object({ folder: z.string() }), output: ok },
  /** Saves a diagnostics file for support (no passwords, addresses or content). */
  'app:exportDiagnostics': {
    input: z.undefined(),
    output: z.object({ saved: z.boolean(), fileName: z.string().nullable() }),
  },
  /**
   * Is a newer version on the download page? `check: true` looks now; otherwise
   * the answer from the last daily look. Store installs are updated by the Store.
   */
  'app:updateStatus': {
    input: z.object({ check: z.boolean() }),
    output: updateStatusSchema,
  },
  /** Opens the download page of a newer version in the browser (nothing is downloaded). */
  'app:openDownloadPage': { input: z.undefined(), output: ok },
  /** Whether Postloom opens when the person signs in to the computer (asked afresh each time). */
  'app:signInStart': { input: z.undefined(), output: signInStartSchema },
  /** Switches opening at sign-in on or off; only ever on the person's own choice. */
  'app:setSignInStart': { input: z.object({ on: z.boolean() }), output: signInStartSchema },
  /** Opens the computer's own settings page for programs that start at sign-in. */
  'app:openStartupSettings': { input: z.undefined(), output: ok },
  /** Backups of Postloom's data, newest first. */
  'data:backups': { input: z.undefined(), output: z.array(backupSchema) },
  'data:backupNow': { input: z.undefined(), output: backupSchema },
  /** Restores a backup (by name, from the list): Postloom restarts to do it. */
  'data:restore': { input: z.object({ fileName: z.string().max(200) }), output: ok },
  /** Opens Postloom's data folder in the computer's file manager. */
  'data:openFolder': { input: z.undefined(), output: ok },
  /** Deletes finished and stopped sends from History. */
  'data:clearHistory': {
    input: z.undefined(),
    output: z.object({
      deleted: z.number().int(),
      /** Backups that couldn't be changed, so the sends are still in them. */
      copiesLeft: z.number().int(),
    }),
  },
  /** Opens the computer's file picker for an .html file; null if cancelled. */
  /** An HTML email or Word document to import, with its pictures already stored. */
  'templates:pickHtml': {
    input: z.undefined(),
    output: z
      .object({
        name: z.string(),
        html: z.string(),
        kind: z.enum(['html', 'docx']),
        assetIds: z.array(assetIdSchema).max(30),
      })
      .nullable(),
  },
  'templates:sendTest': {
    input: sendTemplateTestInputSchema,
    output: z.object({ sentTo: z.string() }),
  },
  'templates:restoreVersion': {
    input: byId.extend({ versionNo: z.number().int().positive() }),
    output: templateDetailSchema,
  },
} as const;

export type IpcContract = typeof ipcContract;
export type IpcChannel = keyof IpcContract;
export type IpcInput<C extends IpcChannel> = z.infer<IpcContract[C]['input']>;
export type IpcOutput<C extends IpcChannel> = z.infer<IpcContract[C]['output']>;

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: AppErrorShape };

export const IPC_CHANNELS = Object.keys(ipcContract) as IpcChannel[];

export type AppInfo = IpcOutput<'app:getInfo'>;
export type UpdateStatus = IpcOutput<'app:updateStatus'>;
export type Preferences = z.infer<typeof preferencesSchema>;
export type RenderPreviewInput = IpcInput<'templates:renderPreview'>;
export type RenderPreviewOutput = IpcOutput<'templates:renderPreview'>;
export type TemplateSummary = z.infer<typeof templateSummarySchema>;
export type TemplateDetail = z.infer<typeof templateDetailSchema>;
export type TemplateVersionInfo = z.infer<typeof templateVersionSchema>;
export type CreateTemplateInput = z.infer<typeof createTemplateInputSchema>;
export type SaveTemplateInput = z.infer<typeof saveTemplateInputSchema>;
export type SendTemplateTestInput = z.infer<typeof sendTemplateTestInputSchema>;
export type EmailAccountInfo = z.infer<typeof emailAccountSchema>;
export type CreateAccountInput = z.infer<typeof createAccountInputSchema>;
export type UpdateAccountInput = z.infer<typeof updateAccountInputSchema>;
export type TestConnectionInput = z.infer<typeof testConnectionInputSchema>;
export type SignInProvider = z.infer<typeof signInProviderSchema>;
export type AccountAuth = z.infer<typeof accountAuthSchema>;
export type SenderInfo = z.infer<typeof senderSchema>;
export type CreateSenderInput = z.infer<typeof createSenderInputSchema>;
export type UpdateSenderInput = z.infer<typeof updateSenderInputSchema>;
export type AssetInfo = z.infer<typeof assetSchema>;
export type ColumnMappingInfo = z.infer<typeof columnMappingSchema>;
export type FieldMapInfo = z.infer<typeof fieldMapSchema>;
export type RecipientProblemInfo = z.infer<typeof recipientProblemSchema>;
export type ListCheck = z.infer<typeof listCheckSchema>;
export type CheckListInput = z.infer<typeof checkListInputSchema>;
export type SendSummary = z.infer<typeof sendSummarySchema>;
export type SendReview = z.infer<typeof sendReviewSchema>;
export type ReviewEmail = z.infer<typeof reviewEmailSchema>;
export type LocalDateTimeInfo = z.infer<typeof localDateTimeSchema>;
export type ScheduleChoice = z.infer<typeof scheduleChoiceSchema>;
export type ScheduleOptions = z.infer<typeof scheduleOptionsSchema>;
export type ScheduleTimePreview = z.infer<typeof scheduleTimePreviewSchema>;
export type HoldReasonsInfo = z.infer<typeof holdReasonsSchema>;
export type SendProblem = z.infer<typeof sendProblemSchema>;
export type SendPerson = z.infer<typeof sendPersonSchema>;
export type DoNotEmailEntry = z.infer<typeof doNotEmailEntrySchema>;
export type DoNotEmailPage = z.infer<typeof doNotEmailPageSchema>;
export type AddDoNotEmailResult = z.infer<typeof addDoNotEmailResultSchema>;
export type PauseReasonInfo = z.infer<typeof pauseReasonSchema>;
export type BackupEntry = z.infer<typeof backupSchema>;
export type Brand = z.infer<typeof brandSchema>;
export type BrandInput = z.infer<typeof brandInputSchema>;
export type SecretProtection = z.infer<typeof secretProtectionSchema>;

type Call<C extends IpcChannel> =
  IpcInput<C> extends undefined
    ? () => Promise<IpcResult<IpcOutput<C>>>
    : (input: IpcInput<C>) => Promise<IpcResult<IpcOutput<C>>>;

/** The API the preload script exposes to the renderer as `window.postloom`. */
export interface PostloomApi {
  app: {
    getInfo: Call<'app:getInfo'>;
    getSecurity: Call<'app:getSecurity'>;
    exportDiagnostics: Call<'app:exportDiagnostics'>;
    updateStatus: Call<'app:updateStatus'>;
    openDownloadPage: Call<'app:openDownloadPage'>;
    signInStart: Call<'app:signInStart'>;
    setSignInStart: Call<'app:setSignInStart'>;
    openStartupSettings: Call<'app:openStartupSettings'>;
  };
  accounts: {
    list: Call<'accounts:list'>;
    create: Call<'accounts:create'>;
    update: Call<'accounts:update'>;
    delete: Call<'accounts:delete'>;
    testConnection: Call<'accounts:testConnection'>;
    signInProviders: Call<'accounts:signInProviders'>;
    signIn: Call<'accounts:signIn'>;
    signInCancel: Call<'accounts:signInCancel'>;
    test: Call<'accounts:test'>;
    sendTestEmail: Call<'accounts:sendTestEmail'>;
  };
  senders: {
    list: Call<'senders:list'>;
    create: Call<'senders:create'>;
    update: Call<'senders:update'>;
    delete: Call<'senders:delete'>;
    setBrand: Call<'senders:setBrand'>;
    checkDomain: Call<'senders:checkDomain'>;
  };
  recipients: {
    pick: Call<'recipients:pick'>;
    saved: Call<'recipients:saved'>;
    save: Call<'recipients:save'>;
    openSaved: Call<'recipients:openSaved'>;
    openFollowUp: Call<'recipients:openFollowUp'>;
    forgetSaved: Call<'recipients:forgetSaved'>;
    inspect: Call<'recipients:inspect'>;
    check: Call<'recipients:check'>;
    row: Call<'recipients:row'>;
    approveFolders: Call<'recipients:approveFolders'>;
    trustedFolders: Call<'recipients:trustedFolders'>;
    forgetFolder: Call<'recipients:forgetFolder'>;
  };
  sends: {
    start: Call<'sends:start'>;
    schedule: Call<'sends:schedule'>;
    scheduleOptions: Call<'sends:scheduleOptions'>;
    previewTime: Call<'sends:previewTime'>;
    changeTime: Call<'sends:changeTime'>;
    cancelSchedule: Call<'sends:cancelSchedule'>;
    setCarryOn: Call<'sends:setCarryOn'>;
    heldBecause: Call<'sends:heldBecause'>;
    review: Call<'sends:review'>;
    reviewEmail: Call<'sends:reviewEmail'>;
    reviewTest: Call<'sends:reviewTest'>;
    approve: Call<'sends:approve'>;
    get: Call<'sends:get'>;
    list: Call<'sends:list'>;
    pause: Call<'sends:pause'>;
    resume: Call<'sends:resume'>;
    stop: Call<'sends:stop'>;
    retryFailed: Call<'sends:retryFailed'>;
    resolveUncertain: Call<'sends:resolveUncertain'>;
    problems: Call<'sends:problems'>;
    exportReport: Call<'sends:exportReport'>;
    findPeople: Call<'sends:findPeople'>;
  };
  /** The "Do not email" list. */
  doNotEmail: {
    list: Call<'suppression:list'>;
    add: Call<'suppression:add'>;
    remove: Call<'suppression:remove'>;
  };
  aiApps: {
    status: Call<'aiapps:status'>;
    setOn: Call<'aiapps:setOn'>;
    connect: Call<'aiapps:connect'>;
    newKey: Call<'aiapps:newKey'>;
    setSeesPeople: Call<'aiapps:setSeesPeople'>;
    addFile: Call<'aiapps:addFile'>;
    removeFile: Call<'aiapps:removeFile'>;
    remove: Call<'aiapps:remove'>;
  };
  data: {
    backups: Call<'data:backups'>;
    backupNow: Call<'data:backupNow'>;
    restore: Call<'data:restore'>;
    openFolder: Call<'data:openFolder'>;
    clearHistory: Call<'data:clearHistory'>;
  };
  assets: {
    pickImage: Call<'assets:pickImage'>;
    totalSize: Call<'assets:totalSize'>;
  };
  settings: {
    get: Call<'settings:get'>;
    update: Call<'settings:update'>;
  };
  templates: {
    renderPreview: Call<'templates:renderPreview'>;
    list: Call<'templates:list'>;
    get: Call<'templates:get'>;
    create: Call<'templates:create'>;
    save: Call<'templates:save'>;
    delete: Call<'templates:delete'>;
    restore: Call<'templates:restore'>;
    versions: Call<'templates:versions'>;
    sendTest: Call<'templates:sendTest'>;
    pickHtml: Call<'templates:pickHtml'>;
    restoreVersion: Call<'templates:restoreVersion'>;
  };
}
