import { AppError, type Id, type RecipientStatus, type SendStatus } from '@postloom/core';
import { sql, type ExpressionBuilder, type Kysely, type Selectable } from 'kysely';
import type { Database, SendRecipientsTable, SendsTable } from './schema';

/** Why a send is paused; shown to the person in plain words. */
export type PauseReason =
  | 'user'
  | 'dailyLimit'
  | 'auth'
  | 'connection'
  | 'interrupted'
  | 'sleep'
  // The email provider refused in a way that would stop every email (see @postloom/email, refusals.ts).
  | 'providerLimit'
  | 'smtpOff'
  | 'signInBlocked'
  | 'senderRefused'
  | 'sandbox'
  | 'accountBlocked'
  | 'ownMailboxFull'
  | 'refused'
  // A scheduled send found that its sender or its files changed, and waits to be looked at (ADR 0009).
  | 'changed';

/** Settings fixed when the send starts, so later changes don't affect it. */
export interface SendSettings {
  delayMs: number;
  dailyLimit: number;
  /**
   * The person chose, for this send, that it carries on by itself the next
   * day after reaching the daily limit. Never assumed: absent means no.
   */
  carryOn?: boolean | undefined;
  /** The sender's address when the send was scheduled; a change holds the send. */
  fromAddress?: string | undefined;
  /** The time of day (in `scheduledZone`) the send was set to start: used to carry on. */
  startLocalTime?: { hour: number; minute: number } | undefined;
}

/** A time to start by itself, and the time zone it was chosen in. */
export interface SendSchedule {
  /** The moment (ISO, UTC). */
  scheduledFor: string;
  /** IANA time zone name, e.g. `Asia/Kolkata`. */
  zone: string;
}

/** Why a prepared send will never go out. */
export type PreparedClosed = 'declined' | 'expired' | 'withdrawn';

export interface PreparedInfo {
  clientId: Id;
  /** The AI app's name when it prepared the send. */
  by: string;
  note: string;
  /**
   * The person's approval, and what exactly it was for (`files`: each file's
   * SHA-256, by path); null while it waits.
   */
  approval: { at: string; fingerprint: string; files: Record<string, string> } | null;
  closedBecause: PreparedClosed | null;
}

export interface SendRecord {
  id: Id;
  templateId: Id;
  templateVersionId: Id;
  senderProfileId: Id;
  emailAccountId: Id;
  settings: SendSettings;
  sourceFileName: string;
  sourceFileSha256: string;
  mapping: unknown;
  status: SendStatus;
  pauseReason: PauseReason | null;
  /** When it starts by itself next (ISO, UTC), if scheduled. */
  scheduledFor: string | null;
  scheduledZone: string | null;
  /** When that start was found to be too late; it waits for the person's answer. */
  missedAt: string | null;
  /** Set when an AI app prepared the send: it needs a person's approval (ADR 0010). */
  prepared: PreparedInfo | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface SendRecipient {
  id: Id;
  sendId: Id;
  rowNo: number;
  to: string[];
  cc: string[];
  bcc: string[];
  values: Record<string, string>;
  /** Files to attach (real paths, checked when the send started). */
  attachments: string[];
  status: RecipientStatus;
  attempts: number;
  messageId: string | null;
  /** A short reason code (e.g. `invalidAddress`, `rejected`, `interrupted`). */
  errorCode: string | null;
  updatedAt: string;
}

export interface NewSend {
  templateId: Id;
  templateVersionId: Id;
  senderProfileId: Id;
  emailAccountId: Id;
  settings: SendSettings;
  sourceFileName: string;
  sourceFileSha256: string;
  mapping: unknown;
  /**
   * Makes the send already scheduled, in the same committed change as the
   * send and its people: there is never a send that was meant to be
   * scheduled and isn't.
   */
  schedule?: SendSchedule | undefined;
  /**
   * Prepared by an AI app: stored as a `draft`, which nothing can start until
   * a person approves it (ADR 0010). Never together with `schedule`.
   */
  prepared?: { clientId: Id; by: string; note: string } | undefined;
  recipients: {
    rowNo: number;
    to: string[];
    cc: string[];
    bcc: string[];
    values: Record<string, string>;
    attachments?: string[] | undefined;
    /** Rows left out (and why) are kept too, for the report. */
    skipped?: string | undefined;
  }[];
}

export type RecipientCounts = Record<RecipientStatus, number>;

const EMPTY_COUNTS: RecipientCounts = {
  pending: 0,
  sending: 0,
  sent: 0,
  failed: 0,
  skipped: 0,
  uncertain: 0,
};

/** SQLite limits bound variables per statement; insert people in batches. */
const INSERT_BATCH = 200;

/** One spelling for every stored moment, so they compare as text. */
const isoInstant = (value: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new AppError({
      code: 'VALIDATION_FAILED',
      messageKey: 'errors.scheduleTimeInvalid',
    });
  }
  return date.toISOString();
};

const joinAddresses = (addresses: string[]) => addresses.join(', ');
const splitAddresses = (text: string | null) => (text ? text.split(', ').filter(Boolean) : []);

function toSend(row: Selectable<SendsTable>): SendRecord {
  return {
    id: row.id,
    templateId: row.template_id,
    templateVersionId: row.template_version_id,
    senderProfileId: row.sender_profile_id,
    emailAccountId: row.email_account_id,
    settings: JSON.parse(row.resolved_settings_json) as SendSettings,
    sourceFileName: row.source_file_name,
    sourceFileSha256: row.source_file_sha256,
    mapping: JSON.parse(row.column_mapping_json) as unknown,
    status: row.status as SendStatus,
    pauseReason: row.pause_reason as PauseReason | null,
    scheduledFor: row.scheduled_for,
    scheduledZone: row.scheduled_zone,
    missedAt: row.missed_at,
    prepared:
      row.prepared_by_client_id === null
        ? null
        : {
            clientId: row.prepared_by_client_id,
            by: row.prepared_by_name ?? '',
            note: row.prepared_note ?? '',
            approval:
              row.approved_at !== null && row.approved_fingerprint !== null
                ? {
                    at: row.approved_at,
                    fingerprint: row.approved_fingerprint,
                    files: JSON.parse(row.approved_files_json ?? '{}') as Record<string, string>,
                  }
                : null,
            closedBecause: row.closed_because as PreparedClosed | null,
          },
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function toRecipient(row: Selectable<SendRecipientsTable>): SendRecipient {
  return {
    id: row.id,
    sendId: row.send_id,
    rowNo: row.row_no,
    to: splitAddresses(row.to_address),
    cc: splitAddresses(row.cc),
    bcc: splitAddresses(row.bcc),
    values: JSON.parse(row.data_json) as Record<string, string>,
    attachments: row.attachments_json ? (JSON.parse(row.attachments_json) as string[]) : [],
    status: row.status as RecipientStatus,
    attempts: row.attempts,
    messageId: row.message_id,
    errorCode: row.error_code,
    updatedAt: row.updated_at,
  };
}

/**
 * Sends and the people in them. Every change of a person's state is its own
 * committed write, so a crash can never lose track of who was emailed
 * (PLAN.md §9): a person is marked `sending` before the server is contacted,
 * and anyone still `sending` after a restart becomes `uncertain` and is never
 * emailed again without asking.
 */
export function createSendRepository(db: Kysely<Database>, now: () => string, newId: () => Id) {
  const notFound = (id: string) =>
    new AppError({
      code: 'NOT_FOUND',
      messageKey: 'errors.notFound',
      details: { what: 'send', id },
    });

  const setRecipient = (
    id: Id,
    from: RecipientStatus[],
    changes: Partial<Pick<Selectable<SendRecipientsTable>, 'status' | 'message_id' | 'error_code'>>,
  ) =>
    db
      .updateTable('send_recipients')
      .set({ ...changes, updated_at: now() })
      .where('id', '=', id)
      .where('status', 'in', from)
      .executeTakeFirst()
      .then((result) => result.numUpdatedRows > 0n);

  /** A send that may start by itself: not started yet, or paused at the daily limit. */
  const waitingToStart = (eb: ExpressionBuilder<Database, 'sends'>) =>
    eb.or([
      eb('status', '=', 'ready'),
      eb.and([eb('status', '=', 'paused'), eb('pause_reason', '=', 'dailyLimit')]),
    ]);

  /** Made by a person, or prepared by an AI app and approved by a person. */
  const mayBeSent = (eb: ExpressionBuilder<Database, 'sends'>) =>
    eb.or([eb('prepared_by_client_id', 'is', null), eb('approved_at', 'is not', null)]);

  const sends = {
    async create(input: NewSend): Promise<SendRecord> {
      const id = newId();
      const at = now();
      const scheduledFor = input.schedule ? isoInstant(input.schedule.scheduledFor) : null;
      await db.transaction().execute(async (trx) => {
        await trx
          .insertInto('sends')
          .values({
            id,
            template_id: input.templateId,
            template_version_id: input.templateVersionId,
            sender_profile_id: input.senderProfileId,
            email_account_id: input.emailAccountId,
            resolved_settings_json: JSON.stringify(input.settings),
            source_file_name: input.sourceFileName,
            source_file_sha256: input.sourceFileSha256,
            column_mapping_json: JSON.stringify(input.mapping),
            status: input.prepared ? 'draft' : 'ready',
            pause_reason: null,
            scheduled_for: input.prepared ? null : scheduledFor,
            scheduled_zone: input.schedule?.zone ?? null,
            missed_at: null,
            prepared_by_client_id: input.prepared?.clientId ?? null,
            prepared_by_name: input.prepared?.by ?? null,
            prepared_note: input.prepared?.note ?? null,
            approved_at: null,
            approved_fingerprint: null,
            approved_files_json: null,
            closed_because: null,
            created_at: at,
            started_at: null,
            finished_at: null,
          })
          .execute();
        for (let start = 0; start < input.recipients.length; start += INSERT_BATCH) {
          await trx
            .insertInto('send_recipients')
            .values(
              input.recipients.slice(start, start + INSERT_BATCH).map((person) => ({
                id: newId(),
                send_id: id,
                row_no: person.rowNo,
                to_address: joinAddresses(person.to),
                cc: person.cc.length ? joinAddresses(person.cc) : null,
                bcc: person.bcc.length ? joinAddresses(person.bcc) : null,
                data_json: JSON.stringify(person.values),
                attachments_json: person.attachments?.length
                  ? JSON.stringify(person.attachments)
                  : null,
                status: person.skipped ? 'skipped' : 'pending',
                error_code: person.skipped ?? null,
                error_message: null,
                message_id: null,
                updated_at: at,
              })),
            )
            .execute();
        }
      });
      return sends.get(id);
    },

    async get(id: Id): Promise<SendRecord> {
      const row = await db.selectFrom('sends').selectAll().where('id', '=', id).executeTakeFirst();
      if (!row) throw notFound(id);
      return toSend(row);
    },

    /** Newest first. */
    async list(): Promise<SendRecord[]> {
      const rows = await db
        .selectFrom('sends')
        .selectAll()
        .orderBy('created_at', 'desc')
        .orderBy('id')
        .execute();
      return rows.map(toSend);
    },

    async counts(id: Id): Promise<RecipientCounts> {
      const rows = await db
        .selectFrom('send_recipients')
        .select(['status', (eb) => eb.fn.countAll<number | bigint>().as('n')])
        .where('send_id', '=', id)
        .groupBy('status')
        .execute();
      const counts = { ...EMPTY_COUNTS };
      for (const row of rows) counts[row.status as RecipientStatus] = Number(row.n);
      return counts;
    },

    async recipients(id: Id, status?: RecipientStatus): Promise<SendRecipient[]> {
      let query = db
        .selectFrom('send_recipients')
        .selectAll()
        .where('send_id', '=', id)
        .orderBy('row_no');
      if (status) query = query.where('status', '=', status);
      return (await query.execute()).map(toRecipient);
    },

    /** People in a send whose "To" address holds the text (whatever the capitals), in row order. */
    async findPeople(id: Id, search: string, limit: number): Promise<SendRecipient[]> {
      // % and _ mean "anything" to LIKE; typed ones must match themselves.
      const pattern = `%${search
        .trim()
        .toLowerCase()
        .replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      const rows = await db
        .selectFrom('send_recipients')
        .selectAll()
        .where('send_id', '=', id)
        .where(sql<boolean>`lower(to_address) LIKE ${pattern} ESCAPE '\\'`)
        .orderBy('row_no')
        .limit(limit)
        .execute();
      return rows.map(toRecipient);
    },

    /** The next person to email, in spreadsheet order. */
    async nextPending(id: Id): Promise<SendRecipient | null> {
      const row = await db
        .selectFrom('send_recipients')
        .selectAll()
        .where('send_id', '=', id)
        .where('status', '=', 'pending')
        .orderBy('row_no')
        .limit(1)
        .executeTakeFirst();
      return row ? toRecipient(row) : null;
    },

    /** Marks a person `sending` (committed) before the server is contacted. */
    async claim(recipientId: Id): Promise<boolean> {
      const result = await db
        .updateTable('send_recipients')
        .set((eb) => ({
          status: 'sending',
          attempts: eb('attempts', '+', 1),
          updated_at: now(),
        }))
        .where('id', '=', recipientId)
        .where('status', '=', 'pending')
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    },

    /** `note`: a short code when the email didn't reach every address in the row. */
    markSent: (recipientId: Id, messageId: string, note?: string) =>
      setRecipient(recipientId, ['sending'], {
        status: 'sent',
        message_id: messageId.slice(0, 500),
        error_code: note ?? null,
      }),
    markFailed: (recipientId: Id, errorCode: string) =>
      setRecipient(recipientId, ['sending'], { status: 'failed', error_code: errorCode }),
    /** The server may or may not have taken the email: never resent without asking. */
    markUncertain: (recipientId: Id, errorCode: string) =>
      setRecipient(recipientId, ['sending'], { status: 'uncertain', error_code: errorCode }),
    /** Leaves a person out before anything reaches the server (e.g. now on the "Do not email" list). */
    skip: (recipientId: Id, errorCode: string) =>
      setRecipient(recipientId, ['pending', 'sending'], {
        status: 'skipped',
        error_code: errorCode,
      }),
    /** Puts a person back when the email certainly wasn't sent (e.g. couldn't sign in). */
    release: (recipientId: Id) =>
      setRecipient(recipientId, ['sending'], { status: 'pending', error_code: null }),

    async setStatus(id: Id, status: SendStatus, pauseReason: PauseReason | null = null) {
      const at = now();
      const result = await db
        .updateTable('sends')
        .set((eb) => ({
          status,
          pause_reason: status === 'paused' ? pauseReason : null,
          started_at: status === 'sending' ? eb.fn.coalesce('started_at', eb.val(at)) : undefined,
          finished_at: status === 'finished' ? at : null,
          // Any change of state by a person or by sending ends what was scheduled.
          scheduled_for: null,
          missed_at: null,
        }))
        .where('id', '=', id)
        // The last word on it, whoever asks: a prepared send never goes out unapproved.
        .$if(status === 'sending', (query) => query.where(mayBeSent))
        .executeTakeFirst();
      if (result.numUpdatedRows > 0n) return;
      await sends.get(id);
      throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.sendNeedsApproval' });
    },

    // ------------------------------------------------------ Prepared sends (ADR 0010)

    /** Records a person's approval of exactly this. True only while the send waits for one. */
    async approve(
      id: Id,
      { fingerprint, files }: { fingerprint: string; files: Record<string, string> },
    ): Promise<boolean> {
      const result = await db
        .updateTable('sends')
        .set({
          status: 'ready',
          approved_at: now(),
          approved_fingerprint: fingerprint,
          approved_files_json: JSON.stringify(files),
        })
        .where('id', '=', id)
        .where('status', '=', 'draft')
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    },

    /** Takes an approval back (what was approved has changed): the send waits again. */
    async unapprove(id: Id): Promise<void> {
      await db
        .updateTable('sends')
        .set({
          status: 'draft',
          pause_reason: null,
          approved_at: null,
          approved_fingerprint: null,
          approved_files_json: null,
          started_at: null,
          scheduled_for: null,
          missed_at: null,
        })
        .where('id', '=', id)
        .where('prepared_by_client_id', 'is not', null)
        .execute();
    },

    /** Ends a send that still waits for approval. False when it no longer does. */
    async closePrepared(id: Id, because: PreparedClosed): Promise<boolean> {
      const result = await db
        .updateTable('sends')
        .set({ status: 'stopped', closed_because: because })
        .where('id', '=', id)
        .where('status', '=', 'draft')
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    },

    /** Ends every send that has waited for approval since before `before`. */
    async expirePrepared(before: string): Promise<void> {
      await db
        .updateTable('sends')
        .set({ status: 'stopped', closed_because: 'expired' })
        .where('status', '=', 'draft')
        .where('created_at', '<', isoInstant(before))
        .execute();
    },

    /**
     * After a crash or forced quit: anyone left `sending` becomes `uncertain`,
     * and sends that were running are paused. Returns the sends affected.
     */
    async recoverInterrupted(): Promise<Id[]> {
      return db.transaction().execute(async (trx) => {
        const running = await trx
          .selectFrom('sends')
          .select('id')
          .where('status', '=', 'sending')
          .execute();
        await trx
          .updateTable('send_recipients')
          .set({ status: 'uncertain', error_code: 'interrupted', updated_at: now() })
          .where('status', '=', 'sending')
          .execute();
        await trx
          .updateTable('sends')
          .set({ status: 'paused', pause_reason: 'interrupted' })
          .where('status', '=', 'sending')
          .execute();
        return running.map((row) => row.id);
      });
    },

    /** When one send's sending process died: same as after a crash, for that send only. */
    async recoverSend(id: Id): Promise<void> {
      await db.transaction().execute(async (trx) => {
        await trx
          .updateTable('send_recipients')
          .set({ status: 'uncertain', error_code: 'interrupted', updated_at: now() })
          .where('send_id', '=', id)
          .where('status', '=', 'sending')
          .execute();
        await trx
          .updateTable('sends')
          .set({ status: 'paused', pause_reason: 'interrupted' })
          .where('id', '=', id)
          .where('status', '=', 'sending')
          .execute();
      });
    },

    /** The person decides about emails that may or may not have gone out. */
    async resolveUncertain(id: Id, action: 'resend' | 'skip'): Promise<number> {
      const result = await db
        .updateTable('send_recipients')
        .set(
          action === 'resend'
            ? { status: 'pending', error_code: null, updated_at: now() }
            : { status: 'skipped', error_code: 'uncertainSkipped', updated_at: now() },
        )
        .where('send_id', '=', id)
        .where('status', '=', 'uncertain')
        .executeTakeFirst();
      return Number(result.numUpdatedRows);
    },

    /**
     * Deletes finished and stopped sends (and their people) created before
     * `before`, or all of them when `before` is null. Sends still going,
     * paused or waiting are never deleted. Returns the ids of those deleted.
     */
    async deleteFinished(before: string | null): Promise<Id[]> {
      let query = db.deleteFrom('sends').where('status', 'in', ['finished', 'stopped']);
      if (before) query = query.where('created_at', '<', before);
      return (await query.returning('id').execute()).map((send) => send.id);
    },

    /**
     * Removes a send that could not be started, so no stray entry is left.
     * Only one that never started and has nothing scheduled; its people go
     * with it. False when there was nothing to remove.
     */
    async discardUnstarted(id: Id): Promise<boolean> {
      const result = await db
        .deleteFrom('sends')
        .where('id', '=', id)
        .where('status', '=', 'ready')
        .where('started_at', 'is', null)
        .where('scheduled_for', 'is', null)
        .executeTakeFirst();
      return result.numDeletedRows > 0n;
    },

    // ------------------------------------------------------ Scheduled sends (ADR 0009)

    /**
     * Sets a send that hasn't started to start by itself later, and records
     * the choices made with it. False when the send has already started,
     * was stopped, or is scheduled already (use `reschedule`).
     */
    async schedule(
      id: Id,
      schedule: SendSchedule,
      settings: Pick<SendSettings, 'carryOn' | 'fromAddress' | 'startLocalTime'> = {},
    ): Promise<boolean> {
      const scheduledFor = isoInstant(schedule.scheduledFor);
      return db.transaction().execute(async (trx) => {
        const row = await trx
          .selectFrom('sends')
          .select(['status', 'scheduled_for', 'resolved_settings_json'])
          .where('id', '=', id)
          .executeTakeFirst();
        if (!row) throw notFound(id);
        if (row.status !== 'ready' || row.scheduled_for !== null) return false;
        const merged = {
          ...(JSON.parse(row.resolved_settings_json) as SendSettings),
          ...settings,
        };
        await trx
          .updateTable('sends')
          .set({
            scheduled_for: scheduledFor,
            scheduled_zone: schedule.zone,
            missed_at: null,
            resolved_settings_json: JSON.stringify(merged),
          })
          .where('id', '=', id)
          .execute();
        return true;
      });
    },

    /**
     * Moves a scheduled send (or one carrying on tomorrow) to another time;
     * also the answer "pick a new time" for a missed one. False when the send
     * has nothing scheduled any more (it started, or was cancelled).
     */
    async reschedule(
      id: Id,
      schedule: SendSchedule,
      startLocalTime?: SendSettings['startLocalTime'],
    ): Promise<boolean> {
      const scheduledFor = isoInstant(schedule.scheduledFor);
      return db.transaction().execute(async (trx) => {
        const row = await trx
          .selectFrom('sends')
          .select(['resolved_settings_json'])
          .where('id', '=', id)
          .where('scheduled_for', 'is not', null)
          .where(waitingToStart)
          .executeTakeFirst();
        if (!row) return false;
        const settings = JSON.parse(row.resolved_settings_json) as SendSettings;
        await trx
          .updateTable('sends')
          .set({
            scheduled_for: scheduledFor,
            scheduled_zone: schedule.zone,
            missed_at: null,
            resolved_settings_json: JSON.stringify(
              startLocalTime ? { ...settings, startLocalTime } : settings,
            ),
          })
          .where('id', '=', id)
          .execute();
        return true;
      });
    },

    /**
     * A send paused at the daily limit carries on by itself at this time.
     * Only for a send whose person chose that (`settings.carryOn`), and only
     * while it is paused for that reason with nothing scheduled yet.
     */
    async carryOnAt(id: Id, schedule: SendSchedule): Promise<boolean> {
      const result = await db
        .updateTable('sends')
        .set({
          scheduled_for: isoInstant(schedule.scheduledFor),
          scheduled_zone: schedule.zone,
          missed_at: null,
        })
        .where('id', '=', id)
        .where('status', '=', 'paused')
        .where('pause_reason', '=', 'dailyLimit')
        .where('scheduled_for', 'is', null)
        .where(sql<boolean>`json_extract(resolved_settings_json, '$.carryOn') = 1`)
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    },

    /**
     * Changes whether this send carries on by itself after the daily limit
     * ("Don't carry on"). `fromAddress` is recorded if the send has none yet.
     */
    async setCarryOn(id: Id, carryOn: boolean, fromAddress?: string): Promise<void> {
      await db.transaction().execute(async (trx) => {
        const row = await trx
          .selectFrom('sends')
          .select(['resolved_settings_json'])
          .where('id', '=', id)
          .executeTakeFirst();
        if (!row) throw notFound(id);
        const settings = JSON.parse(row.resolved_settings_json) as SendSettings;
        await trx
          .updateTable('sends')
          .set({
            resolved_settings_json: JSON.stringify({
              ...(fromAddress && { fromAddress }),
              ...settings,
              carryOn,
            }),
          })
          .where('id', '=', id)
          .execute();
      });
    },

    /**
     * Takes away what was scheduled. A send that never started becomes
     * `stopped`; one paused at the daily limit stays paused, for the person
     * to carry on by hand. False when nothing was scheduled.
     */
    async cancel(id: Id): Promise<boolean> {
      const result = await db
        .updateTable('sends')
        .set((eb) => ({
          status: eb
            .case()
            .when('status', '=', 'ready')
            .then('stopped')
            .else(eb.ref('status'))
            .end(),
          scheduled_for: null,
          missed_at: null,
        }))
        .where('id', '=', id)
        .where('scheduled_for', 'is not', null)
        .where(waitingToStart)
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    },

    /**
     * Claims a scheduled start: one committed change that marks the send
     * `sending` and takes its time away, only while it is still scheduled,
     * due and not missed. True for exactly one caller; whoever gets false
     * must not start it.
     */
    async claimDue(id: Id, at: string): Promise<boolean> {
      const moment = isoInstant(at);
      const result = await db
        .updateTable('sends')
        .set((eb) => ({
          status: 'sending',
          pause_reason: null,
          scheduled_for: null,
          started_at: eb.fn.coalesce('started_at', eb.val(moment)),
          finished_at: null,
        }))
        .where('id', '=', id)
        .where('scheduled_for', 'is not', null)
        .where('scheduled_for', '<=', moment)
        .where('missed_at', 'is', null)
        .where(waitingToStart)
        .where(mayBeSent)
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    },

    /** Records that a scheduled start was noticed too late. True the first time only. */
    async markMissed(id: Id, at: string): Promise<boolean> {
      const result = await db
        .updateTable('sends')
        .set({ missed_at: isoInstant(at) })
        .where('id', '=', id)
        .where('scheduled_for', 'is not', null)
        .where('missed_at', 'is', null)
        .where(waitingToStart)
        .executeTakeFirst();
      return result.numUpdatedRows > 0n;
    },

    /**
     * After a backup was restored: every schedule in it is treated as missed
     * (it may have gone out since the backup was made), so each one asks.
     * Returns the sends affected.
     */
    async markAllMissed(at: string): Promise<Id[]> {
      const moment = isoInstant(at);
      return db.transaction().execute(async (trx) => {
        const rows = await trx
          .selectFrom('sends')
          .select('id')
          .where('scheduled_for', 'is not', null)
          .where('missed_at', 'is', null)
          .where(waitingToStart)
          .orderBy('scheduled_for')
          .orderBy('id')
          .execute();
        if (rows.length === 0) return [];
        await trx
          .updateTable('sends')
          .set({ missed_at: moment })
          .where(
            'id',
            'in',
            rows.map((row) => row.id),
          )
          .execute();
        return rows.map((row) => row.id);
      });
    },

    /** Scheduled sends whose time has come and that aren't waiting for an answer, earliest first. */
    async dueSends(at: string): Promise<SendRecord[]> {
      const rows = await db
        .selectFrom('sends')
        .selectAll()
        .where('scheduled_for', 'is not', null)
        .where('scheduled_for', '<=', isoInstant(at))
        .where('missed_at', 'is', null)
        .where(waitingToStart)
        .orderBy('scheduled_for')
        .orderBy('id')
        .execute();
      return rows.map(toSend);
    },

    /** Every send with a time set (missed ones included), earliest first. */
    async scheduled(): Promise<SendRecord[]> {
      const rows = await db
        .selectFrom('sends')
        .selectAll()
        .where('scheduled_for', 'is not', null)
        .where(waitingToStart)
        .orderBy('scheduled_for')
        .orderBy('id')
        .execute();
      return rows.map(toSend);
    },

    /** "Retry failed": failed people go back in the queue. */
    async retryFailed(id: Id): Promise<number> {
      const result = await db
        .updateTable('send_recipients')
        .set({ status: 'pending', error_code: null, updated_at: now() })
        .where('send_id', '=', id)
        .where('status', '=', 'failed')
        .executeTakeFirst();
      return Number(result.numUpdatedRows);
    },
  };
  return sends;
}
