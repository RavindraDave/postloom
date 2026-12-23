import { applyDoNotEmail, daysToSend } from '@postloom/core';
import type { FieldMap } from './mapping';
import type { Recipient } from './recipients';

/** Above this many people, sending takes long enough to be worth a mention. */
export const LARGE_SEND = 2_000;

/** How many rows' taken-off addresses the Check spells out (every affected row is still counted). */
export const LEFT_OFF_SHOWN = 12;

export type RecipientProblemId =
  | 'missingColumn'
  | 'noAddress'
  | 'invalidAddress'
  | 'overDailyLimit'
  | 'emptyDetail'
  | 'duplicate'
  | 'doNotEmail'
  | 'doNotEmailSome'
  | 'disabled'
  | 'largeSend'
  // Attachment problems are found in the main process, which can see the files.
  | 'attachmentMissing'
  | 'attachmentBlocked'
  | 'attachmentNetwork'
  | 'attachmentTooBig'
  | 'attachmentOutside';

export interface RecipientProblem {
  id: RecipientProblemId;
  severity: 'mustFix' | 'worthALook' | 'info';
  /** Rows affected (as numbered in Excel). */
  rows: number[];
  values?: Record<string, string | number>;
  /** For `doNotEmailSome`: the addresses taken off each row's email (the first rows only). */
  leftOff?: { rowNo: number; addresses: string[] }[];
}

export interface CheckInput {
  recipients: Recipient[];
  /** Details the template uses, and whether each has an "if empty" text. */
  fields: { name: string; hasFallback: boolean }[];
  fieldMap: FieldMap;
  /** Addresses on the "Do not email" list (lower-case); To, Cc and Bcc are all checked against it. */
  doNotEmail: Set<string>;
  /** How many more emails the account may send today. */
  remainingToday: number;
  /** How many the account may send on a full day (today's figure when left out). */
  dailyLimit?: number | undefined;
  /** Rows the person chose to leave out. */
  skipRows: Set<number>;
  /** Send only once to an address that appears in several rows. */
  sendDuplicatesOnce: boolean;
}

export interface CheckResult {
  problems: RecipientProblem[];
  /** The people who will get an email, in row order. */
  toSend: Recipient[];
  /** Rows left out, and why. */
  leftOut: { rowNo: number; reason: 'skipped' | 'disabled' | 'doNotEmail' | 'duplicate' }[];
}

/**
 * Checks everyone before sending ("Check together"). Must-fix problems block
 * sending until they're fixed (usually by leaving those rows out). People on
 * the "Do not email" list and disabled rows are left out automatically; when
 * only some of a row's addresses are on the list, the email still goes and
 * the Check says which addresses are taken off (the sending engine applies
 * the same rule, `applyDoNotEmail`, just before each email).
 */
export function checkRecipients(input: CheckInput): CheckResult {
  const problems: RecipientProblem[] = [];
  const leftOut: CheckResult['leftOut'] = [];

  const missing = input.fields.filter((field) => !input.fieldMap[field.name]);
  for (const field of missing) {
    problems.push({
      id: 'missingColumn',
      // With an "if empty" text the email still reads well, just less personal.
      severity: field.hasFallback ? 'worthALook' : 'mustFix',
      rows: [],
      values: { field: field.name },
    });
  }

  const disabled: number[] = [];
  const doNotEmail: number[] = [];
  const partly: number[] = [];
  const leftOff: { rowNo: number; addresses: string[] }[] = [];
  const duplicates: number[] = [];
  const noAddress: number[] = [];
  const invalid: number[] = [];
  const firstRowFor = new Map<string, number>();
  const toSend: Recipient[] = [];

  for (const recipient of input.recipients) {
    if (input.skipRows.has(recipient.rowNo)) {
      leftOut.push({ rowNo: recipient.rowNo, reason: 'skipped' });
      continue;
    }
    if (!recipient.enabled) {
      disabled.push(recipient.rowNo);
      leftOut.push({ rowNo: recipient.rowNo, reason: 'disabled' });
      continue;
    }
    const listed = applyDoNotEmail(recipient, input.doNotEmail);
    if (recipient.to.length > 0 && !listed.send) {
      doNotEmail.push(recipient.rowNo);
      leftOut.push({ rowNo: recipient.rowNo, reason: 'doNotEmail' });
      continue;
    }
    const key = recipient.to.join(';');
    if (key && firstRowFor.has(key)) {
      duplicates.push(recipient.rowNo);
      if (input.sendDuplicatesOnce) {
        leftOut.push({ rowNo: recipient.rowNo, reason: 'duplicate' });
        continue;
      }
    } else if (key) {
      firstRowFor.set(key, recipient.rowNo);
    }
    if (recipient.invalidAddresses.length > 0) invalid.push(recipient.rowNo);
    else if (recipient.to.length === 0) noAddress.push(recipient.rowNo);
    toSend.push(recipient);
    // Still gets an email, minus the addresses on the list.
    if (listed.removed.length > 0) {
      partly.push(recipient.rowNo);
      if (leftOff.length < LEFT_OFF_SHOWN) {
        leftOff.push({ rowNo: recipient.rowNo, addresses: listed.removed });
      }
    }
  }

  if (noAddress.length) problems.push({ id: 'noAddress', severity: 'mustFix', rows: noAddress });
  if (invalid.length) problems.push({ id: 'invalidAddress', severity: 'mustFix', rows: invalid });

  // More than today allows is not a mistake: the send stops at the limit and
  // carries on another day, by itself if the person chooses that (ADR 0009).
  if (toSend.length > input.remainingToday) {
    const remaining = Math.max(0, input.remainingToday);
    const perDay = Math.max(1, input.dailyLimit ?? remaining);
    problems.push({
      id: 'overDailyLimit',
      severity: 'worthALook',
      rows: toSend.slice(remaining).map((recipient) => recipient.rowNo),
      values: {
        count: toSend.length,
        remaining,
        perDay,
        days: daysToSend(toSend.length, remaining, perDay),
      },
    });
  }

  for (const field of input.fields) {
    const column = input.fieldMap[field.name];
    if (!column || field.hasFallback) continue;
    const empty = toSend
      .filter((recipient) => !(recipient.values[field.name] ?? '').trim())
      .map((recipient) => recipient.rowNo);
    if (empty.length) {
      problems.push({
        id: 'emptyDetail',
        severity: 'worthALook',
        rows: empty,
        values: { field: field.name },
      });
    }
  }
  if (duplicates.length) {
    problems.push({
      id: 'duplicate',
      severity: input.sendDuplicatesOnce ? 'info' : 'worthALook',
      rows: duplicates,
    });
  }
  if (doNotEmail.length) problems.push({ id: 'doNotEmail', severity: 'info', rows: doNotEmail });
  if (partly.length) {
    problems.push({ id: 'doNotEmailSome', severity: 'worthALook', rows: partly, leftOff });
  }
  if (disabled.length) problems.push({ id: 'disabled', severity: 'info', rows: disabled });
  if (toSend.length > LARGE_SEND) {
    problems.push({
      id: 'largeSend',
      severity: 'worthALook',
      rows: [],
      values: { count: toSend.length },
    });
  }

  return { problems, toSend, leftOut };
}
