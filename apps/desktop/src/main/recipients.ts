import { createHash, randomUUID } from 'node:crypto';
import { applyDoNotEmail, AppError, MAX_ATTACHMENT_BYTES } from '@postloom/core';
import type { Repositories } from '@postloom/db';
import { templateFields } from '@postloom/editor';
import {
  buildRecipients,
  checkRecipients,
  guessMapping,
  matchFields,
  reconcileMapping,
  toRecipientTable,
  withCopies,
  type ColumnMapping,
  type FieldMap,
  type RecipientTable,
} from '@postloom/recipients';
import { senderCopies } from './accounts';
import type { PickedFile } from './assets';
import {
  createAttachmentResolver,
  nodeFileSystem,
  type AttachmentFile,
  type FileSystem,
} from './attachment-files';
import { readDocument } from './documents';
import { inProcessReader, type FileReader } from './file-reader';
import { accountDailyLimit } from './limits';
import type { IpcHandlers } from './ipc-router';

export interface RecipientDeps {
  repos: Repositories;
  /** Shows the computer's file picker (spreadsheets only); null if cancelled. */
  pickSpreadsheetFile: () => Promise<(PickedFile & { folder?: string }) | null>;
  /** Reads the spreadsheet; the app does it in a process of its own. */
  reader?: FileReader;
  /** File access for attachments (tests fake it). */
  fs?: FileSystem;
  /** Today's date in UTC as YYYY-MM-DD (for the daily limit). */
  todayUtc?: () => string;
}

/** Rows shown while matching columns. */
export const SAMPLE_ROWS = 20;
/** Picked lists kept in memory; older ones are forgotten. */
const KEPT_LISTS = 3;

interface PickedList {
  fileName: string;
  /** A fingerprint of the file, kept with each send (never the file or its path). */
  sha256: string;
  /** The spreadsheet's folder: relative attachment paths start here. */
  folder: string | null;
  sheets: Map<string, RecipientTable>;
}

/** The choices made in the send wizard, as checked before sending. */
export interface ListChoices {
  token: string;
  sheet: string;
  templateId: string;
  senderId: string;
  mapping: ColumnMapping;
  fieldMap: FieldMap;
  skipRows: number[];
  sendDuplicatesOnce: boolean;
}

/** The address columns chosen last time (lists usually look the same). */
const MAPPING_KEY = 'send:mapping';
/** Folders the person has approved for attachments (besides the list's own). */
const APPROVED_FOLDERS_KEY = 'send:approvedFolders';
/** Which column fills each detail, remembered per template. */
const fieldMapKey = (templateId: string) => `send:fields:${templateId}`;

type RecipientHandlers = Pick<
  IpcHandlers,
  | 'recipients:pick'
  | 'recipients:inspect'
  | 'recipients:check'
  | 'recipients:row'
  | 'recipients:approveFolders'
  | 'recipients:trustedFolders'
  | 'recipients:forgetFolder'
>;

/**
 * Picked lists, kept in the main process: the spreadsheet is picked and read
 * here, and the screen only gets a token, a sample of rows and check
 * results, never the file's path or the whole file.
 */
export function createListService({
  repos,
  pickSpreadsheetFile,
  todayUtc = () => new Date().toISOString().slice(0, 10),
  fs = nodeFileSystem,
  reader = inProcessReader,
}: RecipientDeps) {
  const lists = new Map<string, PickedList>();
  /**
   * Folders the person was shown by the latest check of each list: only these
   * can be trusted, and only files from these can be sent without trusting them.
   */
  const shown = new Map<string, string[]>();

  const resolverFor = async (token: string) =>
    createAttachmentResolver(
      lists.get(token)?.folder ?? null,
      await repos.settings.get<string[]>(APPROVED_FOLDERS_KEY, []),
      fs,
    );

  const sheetFor = (token: string, sheet: string): RecipientTable => {
    const table = lists.get(token)?.sheets.get(sheet);
    if (!table) {
      throw new AppError({ code: 'NOT_FOUND', messageKey: 'errors.listGone' });
    }
    return table;
  };

  const fieldsFor = async (templateId: string | undefined) => {
    if (templateId === undefined) return [];
    const template = await repos.templates.get(templateId);
    return templateFields(template.subject, readDocument(template));
  };

  const recipientsFor = (input: {
    token: string;
    sheet: string;
    mapping: ColumnMapping;
    fieldMap: FieldMap;
  }) => buildRecipients(sheetFor(input.token, input.sheet), input.mapping, input.fieldMap);

  /** Checks everyone with the given choices (and remembers the column choices). */
  const check = async (input: ListChoices) => {
    const sender = await repos.senders.get(input.senderId);
    const { defaultCc: cc, defaultBcc: bcc } = senderCopies(sender);
    const recipients = recipientsFor(input).map((person) => withCopies(person, { cc, bcc }));
    const account = await repos.accounts.get(sender.emailAccountId);
    const dailyLimit = (await accountDailyLimit(repos, account)).value;
    const remainingToday = Math.max(
      0,
      dailyLimit - (await repos.usage.sentOn(account.id, todayUtc())),
    );
    // Only this list's addresses are looked up: the whole "Do not email" list can be long.
    // Cc and Bcc count too: the sending engine takes a listed address off wherever it is.
    const doNotEmail = await repos.suppression.among(
      recipients.flatMap((person) => [...person.to, ...person.cc, ...person.bcc]),
    );

    const result = checkRecipients({
      recipients,
      fields: await fieldsFor(input.templateId),
      fieldMap: input.fieldMap,
      doNotEmail,
      remainingToday,
      dailyLimit,
      skipRows: new Set(input.skipRows),
      sendDuplicatesOnce: input.sendDuplicatesOnce,
    });
    await repos.settings.set(MAPPING_KEY, input.mapping);
    await repos.settings.set(fieldMapKey(input.templateId), input.fieldMap);

    // Attachments: every file must be there, not a key or password file, and
    // not too big for one email; files from unapproved folders are worth a look.
    const resolveFile = await resolverFor(input.token);
    const files = new Map<number, AttachmentFile[]>();
    const missing: number[] = [];
    const blocked: number[] = [];
    const network: number[] = [];
    const tooBig: number[] = [];
    const outside = new Map<string, number[]>();
    let fileCount = 0;
    let bytes = 0;
    for (const person of result.toSend) {
      const found = person.attachments.map(resolveFile);
      files.set(person.rowNo, found);
      if (found.some((file) => file.problem === 'missing')) missing.push(person.rowNo);
      if (found.some((file) => file.problem === 'blocked')) blocked.push(person.rowNo);
      if (found.some((file) => file.problem === 'network')) network.push(person.rowNo);
      const size = found.reduce((sum, file) => sum + file.size, 0);
      if (size > MAX_ATTACHMENT_BYTES) tooBig.push(person.rowNo);
      fileCount += found.length;
      bytes += size;
      for (const file of found) {
        if (!file.outsideFolder) continue;
        const rows = outside.get(file.outsideFolder) ?? [];
        if (!rows.includes(person.rowNo)) rows.push(person.rowNo);
        outside.set(file.outsideFolder, rows);
      }
    }
    const problems = [...result.problems];
    if (blocked.length)
      problems.push({ id: 'attachmentBlocked', severity: 'mustFix', rows: blocked });
    if (network.length)
      problems.push({ id: 'attachmentNetwork', severity: 'mustFix', rows: network });
    if (missing.length)
      problems.push({ id: 'attachmentMissing', severity: 'mustFix', rows: missing });
    if (tooBig.length) {
      problems.push({
        id: 'attachmentTooBig',
        severity: 'mustFix',
        rows: tooBig,
        values: { limit: Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024)) },
      });
    }
    const outsideFolders = [...outside.keys()].sort();
    if (outsideFolders.length) {
      problems.push({
        id: 'attachmentOutside',
        severity: 'worthALook',
        rows: [...new Set([...outside.values()].flat())].sort((a, b) => a - b),
      });
    }

    return {
      ...result,
      problems,
      recipients,
      account,
      sender,
      dailyLimit,
      remainingToday,
      files,
      attachments: { files: fileCount, bytes, outsideFolders },
    };
  };

  const file = (token: string) => {
    const list = lists.get(token);
    if (!list) throw new AppError({ code: 'NOT_FOUND', messageKey: 'errors.listGone' });
    return { fileName: list.fileName, sha256: list.sha256 };
  };

  const handlers: RecipientHandlers = {
    'recipients:pick': async () => {
      const picked = await pickSpreadsheetFile();
      if (!picked) return null;
      const sheets = (await reader.sheets(picked.bytes, picked.name))
        .map((sheet) => ({ name: sheet.name, table: toRecipientTable(sheet.rows) }))
        .filter((sheet) => sheet.table.headers.length > 0);
      if (sheets.length === 0) {
        throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.spreadsheetEmpty' });
      }
      const token = randomUUID();
      lists.set(token, {
        fileName: picked.name,
        sha256: createHash('sha256').update(picked.bytes).digest('hex'),
        folder: picked.folder ?? null,
        sheets: new Map(sheets.map((sheet) => [sheet.name, sheet.table])),
      });
      // Keep only the last few lists: a big spreadsheet takes real memory.
      for (const old of [...lists.keys()].slice(0, -KEPT_LISTS)) {
        lists.delete(old);
        shown.delete(old);
      }
      return {
        token,
        fileName: picked.name.slice(0, 200),
        sheets: sheets.map((sheet) => ({ name: sheet.name, rowCount: sheet.table.rows.length })),
      };
    },

    'recipients:inspect': async ({ token, sheet, templateId }) => {
      const table = sheetFor(token, sheet);
      const mapping = await repos.settings.get<Partial<ColumnMapping> | null>(MAPPING_KEY, null);
      const fieldMap =
        templateId === undefined
          ? {}
          : await repos.settings.get<FieldMap>(fieldMapKey(templateId), {});
      const fields = await fieldsFor(templateId);
      return {
        headers: table.headers,
        sample: table.rows.slice(0, SAMPLE_ROWS),
        rowCount: table.rows.length,
        mapping: mapping ? reconcileMapping(mapping, table.headers) : guessMapping(table.headers),
        fields,
        fieldMap: matchFields(
          fields.map((field) => field.name),
          table.headers,
          fieldMap,
        ),
      };
    },

    // Runs inside a promise so a missing row rejects rather than throws.
    'recipients:row': async ({ rowNo, senderId, ...input }) => {
      const found = recipientsFor(input).find((row) => row.rowNo === rowNo);
      if (!found) {
        throw new AppError({ code: 'NOT_FOUND', messageKey: 'errors.rowNotFound' });
      }
      const copies = senderId ? senderCopies(await repos.senders.get(senderId)) : null;
      const recipient = copies
        ? withCopies(found, { cc: copies.defaultCc, bcc: copies.defaultBcc })
        : found;
      const resolveFile = await resolverFor(input.token);
      // Shown as the email will go: without the addresses on the "Do not email" list.
      const listed = await repos.suppression.among([
        ...recipient.to,
        ...recipient.cc,
        ...recipient.bcc,
      ]);
      const { to, cc, bcc } = applyDoNotEmail(recipient, listed).send ?? recipient;
      return {
        rowNo: recipient.rowNo,
        to,
        cc,
        bcc,
        values: recipient.values,
        attachments: recipient.attachments.map((typed) => {
          const file = resolveFile(typed);
          return {
            name: file.name,
            size: file.size,
            problem: file.problem,
            outsideFolder: file.outsideFolder,
          };
        }),
      };
    },

    'recipients:approveFolders': async ({ token, folders: asked }) => {
      const folders = asked.filter((folder) => shown.get(token)?.includes(folder));
      const approved = await repos.settings.get<string[]>(APPROVED_FOLDERS_KEY, []);
      await repos.settings.set(APPROVED_FOLDERS_KEY, [...new Set([...approved, ...folders])]);
      return { ok: true as const };
    },

    'recipients:trustedFolders': async () => ({
      folders: await repos.settings.get<string[]>(APPROVED_FOLDERS_KEY, []),
    }),

    'recipients:forgetFolder': async ({ folder }) => {
      const approved = await repos.settings.get<string[]>(APPROVED_FOLDERS_KEY, []);
      await repos.settings.set(
        APPROVED_FOLDERS_KEY,
        approved.filter((one) => one !== folder),
      );
      return { ok: true as const };
    },

    'recipients:check': async (input) => {
      const result = await check(input);
      shown.set(input.token, result.attachments.outsideFolders);
      const leftOut = { skipped: 0, disabled: 0, doNotEmail: 0, duplicate: 0 };
      for (const row of result.leftOut) leftOut[row.reason] += 1;
      return {
        problems: result.problems,
        toSendRows: result.toSend.map((recipient) => recipient.rowNo),
        leftOut,
        dailyLimit: result.dailyLimit,
        remainingToday: result.remainingToday,
        attachments: result.attachments,
      };
    },
  };

  /** Whether the latest check the person saw named every one of these folders. */
  const wereShown = (token: string, folders: string[]) =>
    folders.every((folder) => shown.get(token)?.includes(folder));

  return { handlers, check, file, wereShown };
}

export type ListService = ReturnType<typeof createListService>;
