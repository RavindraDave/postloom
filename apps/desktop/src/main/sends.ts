import {
  AppError,
  carryOnTime,
  checkScheduleTime,
  SCHEDULE_FURTHEST_DAYS,
  toInstant,
  toLocalDateTime,
  toLocalTime,
  type EmailAccount,
  type LocalDateTime,
} from '@postloom/core';
import { MAX_PEOPLE_FOUND, type SendSummary } from '@postloom/contracts';
import type { NewSend, PauseReason, PreparedClosed, Repositories, SendRecord } from '@postloom/db';
import {
  emailAssetIds,
  lookFromBrand,
  signatureFromStored,
  writeDocumentToMjml,
} from '@postloom/editor';
import { compileMjml, linksIn, type OutgoingEmail } from '@postloom/email';
import {
  BuildError,
  checkAttachments,
  createMessageBuilder,
  utcDay,
  type Progress,
  type SendJob,
} from '@postloom/sending';
import { basename, dirname } from 'node:path';
import { loadSmtpConfig, type AccountDeps } from './accounts';
import { accountDailyLimit } from './limits';
import { inlineImagesFor, senderBrand } from './brand';
import { doNotEmailState } from './do-not-email';
import { readDocument, unsubscribeAddress } from './documents';
import type { IpcHandlers } from './ipc-router';
import { appSendingDefaults } from './preferences';
import type { ListService } from './recipients';
import { TEST_SUBJECT_PREFIX } from './template-test';
import { buildReport, refusedAddresses } from './report';
import { createScheduler, type ScheduledStart } from './scheduler';
import { fingerprintOf, PREPARED_DAYS, type EmailsToSend } from './prepared-sends';
import type { RunnerEvents, RunnerResult, SendRunner } from './send-runner';

export interface SendServiceDeps extends Pick<
  AccountDeps,
  'repos' | 'vault' | 'extraCa' | 'tokens' | 'oauth'
> {
  repos: Repositories;
  lists: ListService;
  createRunner: (events: RunnerEvents) => SendRunner;
  /** Sends one email now, counted and limited as a test. */
  sendTestEmail: (account: EmailAccount, email: OutgoingEmail) => Promise<void>;
  /** Shows a notification from the computer (e.g. "Sending finished"). */
  notify?: (title: string, body: string) => void;
  /** Asks where to save a report and saves it; the file name, or null if cancelled. */
  saveFile?: (suggestedName: string, csv: string) => Promise<string | null>;
  /** The computer's clock and connection, for scheduled sends (tests set their own). */
  clock?: Partial<SendClock> | undefined;
}

export interface SendClock {
  /** Milliseconds since 1970 (UTC). */
  now: () => number;
  /** The computer's time zone (IANA name). */
  timeZone: () => string;
  /** False only when the computer surely has no network connection. */
  online: () => boolean;
  /** Calls `run` again and again; returns how to stop. */
  every: (ms: number, run: () => void) => () => void;
}

const systemClock: SendClock = {
  now: () => Date.now(),
  timeZone: () => new Intl.DateTimeFormat().resolvedOptions().timeZone,
  online: () => true,
  every: (ms, run) => {
    const timer = setInterval(run, ms);
    // Looking for scheduled sends never keeps the app from quitting.
    timer.unref();
    return () => {
      clearInterval(timer);
    };
  },
};

/** When a send should start by itself, as the person picked it. */
export interface ScheduleChoice {
  /** The date and time on the clock. */
  local: LocalDateTime;
  /** The time zone it was picked in; the computer's when left out. */
  zone?: string | undefined;
}

/** Why a scheduled send is on hold (pause reason `changed`). */
export interface HoldReasons {
  /** The sender's From address changed, or the sender moved to another Email Account. */
  senderChanged: boolean;
  /** People whose files to attach are missing, private or too big, by spreadsheet row. */
  attachments: {
    rowNo: number;
    problem: 'attachmentMissing' | 'attachmentBlocked' | 'attachmentTooBig' | 'attachmentMoved';
  }[];
}

type SendHandlers = Pick<
  IpcHandlers,
  | 'sends:start'
  | 'sends:get'
  | 'sends:list'
  | 'sends:pause'
  | 'sends:resume'
  | 'sends:stop'
  | 'sends:retryFailed'
  | 'sends:resolveUncertain'
  | 'sends:problems'
  | 'sends:findPeople'
  | 'sends:exportReport'
  | 'sends:schedule'
  | 'sends:scheduleOptions'
  | 'sends:previewTime'
  | 'sends:changeTime'
  | 'sends:cancelSchedule'
  | 'sends:setCarryOn'
  | 'sends:heldBecause'
  | 'sends:review'
  | 'sends:reviewEmail'
  | 'sends:reviewTest'
  | 'sends:approve'
>;

/** How long a computer that asked to shut down has to do so, before scheduled sends start again. */
const MAY_CLOSE_MS = 60_000;

/** Sends shown in the recent list. */
const RECENT_SENDS = 50;

const fail = (messageKey: string) => new AppError({ code: 'VALIDATION_FAILED', messageKey });

/**
 * Starts, pauses, resumes and stops sends. The emails themselves go out from
 * the sending process; this side prepares each send, keeps its latest
 * progress for the screen and cleans up if the sending process dies.
 */
export function createSendService(deps: SendServiceDeps) {
  const { repos } = deps;
  const clock: SendClock = { ...systemClock, ...deps.clock };
  const isoNow = () => new Date(clock.now()).toISOString();
  const progress = new Map<string, Progress>();
  /** The Email Account of each send that is running, and of each one being got ready. */
  const accountOfRunning = new Map<string, string>();
  const accountOfStarting = new Map<string, string>();
  /** One send per Email Account at a time, counting a send that is just being got ready. */
  const accountBusy = (accountId: string) =>
    [...accountOfRunning.values(), ...accountOfStarting.values()].includes(accountId);
  /** Sends paused because the computer went to sleep, to carry on when it wakes. */
  const sleeping = new Set<string>();
  /**
   * What was asked of a send while it is still being got ready: the sending
   * process, which stops and pauses sends, doesn't have it yet. `handOver`
   * and `hold` act on it, so "Stop" is never lost.
   */
  const askedWhileStarting = new Map<string, 'stop' | PauseReason>();
  /** Asks it of a send being got ready; false when it isn't. "Stop" is never replaced. */
  const askWhileStarting = (id: string, what: 'stop' | PauseReason): boolean => {
    if (!accountOfStarting.has(id)) return false;
    const before = askedWhileStarting.get(id);
    // Going to sleep changes nothing for a send the person already paused.
    if (before !== 'stop' && !(what === 'sleep' && before !== undefined)) {
      askedWhileStarting.set(id, what);
    }
    return true;
  };
  const doneStarting = (id: string) => {
    accountOfStarting.delete(id);
    askedWhileStarting.delete(id);
  };
  /** From when the computer goes to sleep until it wakes. */
  let asleep = false;
  /** Sends that ended a moment ago, until what comes next for them is saved. */
  const finishing = new Set<string>();
  /** Set while Postloom is closing (`now`), or the computer may be shutting down (`maybe`). */
  let closing: 'no' | 'maybe' | 'now' = 'no';

  const runner = deps.createRunner({
    onProgress: (sendId, latest) => {
      progress.set(sendId, latest);
    },
    onDone: (sendId, result) => {
      progress.delete(sendId);
      accountOfRunning.delete(sendId);
      finishing.add(sendId);
      void finished(sendId, result)
        .catch(() => undefined)
        .then(() => {
          finishing.delete(sendId);
          // The account is free again: a scheduled send waiting for it can start.
          return scheduler.check();
        });
    },
  });

  const finished = async (sendId: string, result: RunnerResult) => {
    if (result.status === 'crashed') await repos.sends.recoverSend(sendId);
    if (result.status !== 'paused' || result.reason !== 'sleep') {
      // It ended for another reason just as the computer went to sleep: waking doesn't restart it.
      sleeping.delete(sendId);
    } else if (!asleep && sleeping.delete(sendId)) {
      // Its last email took until after waking.
      await begin(sendId);
      return;
    }
    const counts = await repos.sends.counts(sendId);
    if (result.status === 'finished') {
      deps.notify?.(
        'Sending finished',
        counts.failed > 0
          ? `${String(counts.sent)} sent. ${String(counts.failed)} couldn't be sent.`
          : `All ${String(counts.sent)} emails were sent.`,
      );
    }
    if (result.status === 'paused' && result.reason !== 'user' && result.reason !== 'sleep') {
      if (result.reason === 'dailyLimit' && counts.pending > 0 && (await setToCarryOn(sendId)))
        return;
      deps.notify?.('Sending paused', 'Open Postloom to see why and carry on.');
    }
  };

  /**
   * Sets a send that stopped at Postloom's daily limit to carry on by itself,
   * if the person chose that for this send. Only for that reason, ever: a
   * pause the email provider caused (its own limit included), a failed
   * sign-in, a hold or an interruption always waits for the person
   * (ADR 0009 §6).
   */
  const setToCarryOn = async (sendId: string): Promise<boolean> => {
    const send = await repos.sends.get(sendId);
    if (send.settings.carryOn !== true) return false;
    const zone = send.scheduledZone ?? clock.timeZone();
    const time =
      send.settings.startLocalTime ??
      toLocalTime(send.startedAt ? Date.parse(send.startedAt) : clock.now(), zone);
    const next = carryOnTime(clock.now(), time, zone);
    if (next === null) return false;
    return repos.sends.carryOnAt(sendId, { scheduledFor: new Date(next).toISOString(), zone });
  };

  /** Where a send that starts by itself stands (see `sendSummarySchema.schedule`). */
  const scheduleState = (send: SendRecord): SendSummary['schedule'] => {
    if (send.status === 'paused' && send.pauseReason === 'changed') return 'onHold';
    if (send.scheduledFor === null) return null;
    if (send.missedAt !== null) return 'missed';
    if (send.status === 'ready') return 'scheduled';
    return send.status === 'paused' ? 'carryingOn' : null;
  };

  const nameOf = async (lookup: () => Promise<{ name: string }>) =>
    lookup()
      .then((found) => found.name)
      .catch(() => '');

  const summary = async (send: SendRecord): Promise<SendSummary> => {
    const latest = progress.get(send.id);
    const running =
      runner.isRunning(send.id) || (accountOfStarting.has(send.id) && send.status === 'sending');
    const counts = await repos.sends.counts(send.id);
    return {
      id: send.id,
      status: send.status,
      pauseReason: send.pauseReason,
      running,
      templateName: await nameOf(() => repos.templates.get(send.templateId)),
      senderName: await nameOf(() => repos.senders.get(send.senderProfileId)),
      accountName: await nameOf(() => repos.accounts.get(send.emailAccountId)),
      fileName: send.sourceFileName,
      counts,
      current: running ? (latest?.current ?? null) : null,
      etaMs: running
        ? (latest?.etaMs ?? (counts.pending + counts.sending) * send.settings.delayMs)
        : 0,
      createdAt: send.createdAt,
      startedAt: send.startedAt,
      finishedAt: send.finishedAt,
      schedule: scheduleState(send),
      scheduledFor: send.scheduledFor,
      scheduledZone: send.scheduledZone,
      carryOn: send.settings.carryOn === true,
      preparedBy: send.prepared?.by ?? null,
      closedBecause: send.prepared?.closedBecause ?? null,
    };
  };
  const summaryOf = async (id: string) => summary(await repos.sends.get(id));

  /** What goes out and from whom, from the send's saved template version. No sign-in needed. */
  const prepareEmails = async (send: SendRecord): Promise<EmailsToSend> => {
    const version = await repos.templates.version(send.templateVersionId);
    const document = readDocument({ id: version.templateId, document: version.document });
    const sender = await repos.senders.get(send.senderProfileId);
    const account = await repos.accounts.get(send.emailAccountId);
    const look = lookFromBrand(
      await senderBrand(repos, sender),
      sender.fromName,
      signatureFromStored(sender.signature),
    );
    const { html } = await compileMjml(writeDocumentToMjml(document, look, 'liquid'));
    const assetIds = emailAssetIds(document, look);
    return {
      sendId: send.id,
      accountId: account.id,
      from: { name: sender.fromName, address: sender.fromAddress },
      replyTo: sender.replyTo ?? undefined,
      unsubscribeTo: unsubscribeAddress(document, sender),
      template: {
        html,
        subject: version.subject,
        fallbackSubject: await nameOf(() => repos.templates.get(send.templateId)),
        formats: document.attrs?.detailFormats,
      },
      inlineImages: await inlineImagesFor(repos, assetIds),
      delayMs: send.settings.delayMs,
      // Worked out afresh each time a send starts or carries on, so a limit
      // changed in Senders & accounts applies to a paused send too (ADR 0011).
      dailyLimit: (await accountDailyLimit(repos, account)).value,
    };
  };

  /** Everything the sending process needs. */
  const prepareJob = async (send: SendRecord): Promise<SendJob> => {
    const emails = await prepareEmails(send);
    await checkApproved(send, emails);
    return {
      ...emails,
      approvedFiles: send.prepared?.approval?.files,
      smtp: await loadSmtpConfig(await repos.accounts.get(send.emailAccountId), deps),
    };
  };

  const buildFor = (emails: EmailsToSend) =>
    createMessageBuilder({
      template: emails.template,
      from: emails.from,
      replyTo: emails.replyTo,
      unsubscribeTo: emails.unsubscribeTo,
      inlineImages: emails.inlineImages,
    });

  const fingerprint = async (send: SendRecord, emails: EmailsToSend) =>
    fingerprintOf({
      send,
      emails,
      account: await repos.accounts.get(send.emailAccountId),
      people: await repos.sends.recipients(send.id),
    });

  /**
   * A send an AI app prepared goes out only as a person approved it (ADR
   * 0010 §6). Looked at each time it is about to start, until the first
   * email has gone: any difference takes the approval back. After that the
   * files are still held to it, as each is read (`approvedFiles`).
   */
  const checkApproved = async (send: SendRecord, emails: EmailsToSend) => {
    if (!send.prepared) return;
    if (!send.prepared.approval) throw fail('errors.sendNeedsApproval');
    const { sent, failed, uncertain, sending } = await repos.sends.counts(send.id);
    if (sent + failed + uncertain + sending > 0) return;
    const now = await fingerprint(send, emails);
    if (now.fingerprint === send.prepared.approval.fingerprint) return;
    await repos.sends.unapprove(send.id);
    throw fail('errors.preparedChanged');
  };

  /**
   * Gives a send that is ready to the sending process, unless it was stopped
   * or paused meanwhile. Asked again after every change it saves, so nothing
   * asked during one is missed. True when the emails are going out.
   */
  const handOver = async (job: SendJob): Promise<boolean> => {
    const id = job.sendId;
    const asked = () => askedWhileStarting.get(id);
    let saved: ReturnType<typeof asked>;
    while (asked() !== saved) {
      saved = asked();
      if (saved === 'stop') await repos.sends.setStatus(id, 'stopped');
      else if (saved === undefined) await repos.sends.setStatus(id, 'sending');
      else await repos.sends.setStatus(id, 'paused', saved);
    }
    if (saved === undefined) {
      accountOfRunning.set(id, job.accountId);
      runner.start(job);
    } else if (saved === 'sleep') {
      sleeping.add(id);
    }
    doneStarting(id);
    return saved === undefined;
  };

  /** Holds a send that can't start by itself, unless the person stopped it. True when held. */
  const hold = async (id: string, reason: PauseReason): Promise<boolean> => {
    const stopped = () => askedWhileStarting.get(id) === 'stop';
    if (!stopped()) await repos.sends.setStatus(id, 'paused', reason);
    if (!stopped()) return true;
    await repos.sends.setStatus(id, 'stopped');
    return false;
  };

  /** Starts or carries on a send because a person asked for it now. */
  const begin = async (id: string) => {
    const send = await repos.sends.get(id);
    if (runner.isRunning(id) || accountOfStarting.has(id) || send.status === 'finished') return;
    if (closing === 'now') throw fail('errors.closing');
    if (accountBusy(send.emailAccountId)) throw fail('errors.sendAccountBusy');
    // Taken before anything else is awaited, so two starts can't both get the account.
    accountOfStarting.set(id, send.emailAccountId);
    try {
      const job = await prepareJob(send);
      // Also ends whatever was scheduled for this send: the person started it instead.
      await repos.sends.setStatus(id, 'sending');
      await handOver(job);
    } finally {
      doneStarting(id);
    }
  };

  /** What changed since a send was scheduled that a person should look at before it goes out. */
  const holdReasons = async (send: SendRecord): Promise<HoldReasons> => {
    const sender = await repos.senders.get(send.senderProfileId);
    const recorded = send.settings.fromAddress;
    const senderChanged =
      sender.emailAccountId !== send.emailAccountId ||
      (recorded !== undefined && recorded.toLowerCase() !== sender.fromAddress.toLowerCase());
    const attachments: HoldReasons['attachments'] = [];
    for (const person of await repos.sends.recipients(send.id, 'pending')) {
      if (person.attachments.length === 0) continue;
      try {
        await checkAttachments(person.attachments);
      } catch (error) {
        const code = error instanceof BuildError ? error.code : '';
        attachments.push({
          rowNo: person.rowNo,
          problem:
            code === 'attachmentBlocked' ||
            code === 'attachmentTooBig' ||
            code === 'attachmentMoved'
              ? code
              : 'attachmentMissing',
        });
      }
    }
    return { senderChanged, attachments };
  };

  /**
   * Starts a scheduled send by itself, nobody watching. The start is claimed
   * first, with one committed change that only one caller can make; then
   * the send is checked, and held instead of sent if something changed.
   * The "Do not email" list needs no check here: sending reads it again
   * before every email.
   */
  const startScheduled = async (send: SendRecord, at: string): Promise<ScheduledStart> => {
    // While closing it stays scheduled, for when Postloom runs again.
    if (closing !== 'no' || accountBusy(send.emailAccountId)) return 'busy';
    accountOfStarting.set(send.id, send.emailAccountId);
    try {
      if (!(await repos.sends.claimDue(send.id, at))) return 'gone';
      // From here the send is `sending` in the database: a crash now leaves it
      // "interrupted", which never restarts by itself.
      try {
        const reasons = await holdReasons(send);
        if (reasons.senderChanged || reasons.attachments.length > 0) {
          if (await hold(send.id, 'changed')) {
            deps.notify?.(
              'Scheduled send on hold',
              'Something it uses has changed, so nothing was sent. Open Postloom to check it.',
            );
          }
          return 'held';
        }
        return (await handOver(await prepareJob(send))) ? 'started' : 'held';
      } catch (error) {
        // It couldn't be got ready (most often: the saved sign-in can't be used).
        const signIn = error instanceof AppError && error.code === 'EMAIL_AUTH_FAILED';
        if (await hold(send.id, signIn ? 'auth' : 'changed')) {
          deps.notify?.(
            'Scheduled send not sent',
            'Postloom couldn\u2019t start it. Open Postloom to see why and carry on.',
          );
        }
        return 'held';
      }
    } finally {
      doneStarting(send.id);
    }
  };

  const scheduler = createScheduler({
    now: clock.now,
    due: (at) => repos.sends.dueSends(at),
    markMissed: (id, at) => repos.sends.markMissed(id, at),
    start: startScheduled,
    online: clock.online,
    onMissed: () => {
      deps.notify?.(
        'Scheduled send not sent',
        'It didn\u2019t go out at its time. Open Postloom to send it now or pick a new time.',
      );
    },
    every: clock.every,
  });

  /** The moment a person picked, checked: real, still to come, and at most 30 days ahead. */
  const momentOf = (choice: ScheduleChoice) => {
    const zone = choice.zone ?? clock.timeZone();
    const found = toInstant(choice.local, zone);
    if (!found) throw fail('errors.scheduleTimeInvalid');
    const check = checkScheduleTime(clock.now(), found.instantMs);
    if (check === 'past') throw fail('errors.scheduleTimePast');
    if (check === 'tooFar') throw fail('errors.scheduleTooFar');
    return {
      schedule: { scheduledFor: new Date(found.instantMs).toISOString(), zone },
      // What the clock really shows then (differs when the clocks skip the time picked).
      startLocalTime: { hour: found.local.hour, minute: found.local.minute },
    };
  };

  /** Makes a send from a checked list: the template and the people are fixed from here on. */
  const createSend = async (
    input: Parameters<SendHandlers['sends:start']>[0],
    when?: ScheduleChoice,
    preparedBy?: NewSend['prepared'],
  ) => {
    // A wrong time is refused before any work is done.
    if (when) momentOf(when);
    const checked = await deps.lists.check(input);
    if (checked.problems.some((problem) => problem.severity === 'mustFix')) {
      throw fail('errors.sendHasProblems');
    }
    if (checked.toSend.length === 0) throw fail('errors.sendNobody');
    // Only from folders the person was shown; a file may have been replaced by a shortcut since.
    if (!deps.lists.wereShown(input.token, checked.attachments.outsideFolders)) {
      throw fail('errors.attachmentsChanged');
    }
    const { fileName, sha256 } = deps.lists.file(input.token);
    // Worked out again now that the list is checked (that can take a while),
    // and before anything is stored: a time that has passed meanwhile leaves
    // nothing behind. The send is then stored already scheduled, in one
    // committed change, so there is never a send that was meant to be
    // scheduled and isn't, whatever fails or crashes around it.
    const moment = when ? momentOf(when) : undefined;
    const version = await repos.templates.snapshot(input.templateId, `Sent to ${fileName}`);
    const reasons = new Map(checked.leftOut.map((row) => [row.rowNo, row.reason]));
    const account = checked.account;
    const send = await repos.sends.create({
      templateId: input.templateId,
      templateVersionId: version.id,
      senderProfileId: input.senderId,
      emailAccountId: account.id,
      settings: {
        delayMs:
          checked.sender.delayMs ?? account.delayMs ?? (await appSendingDefaults(repos)).delayMs,
        dailyLimit: checked.dailyLimit,
        // The person's choice for this send; never assumed.
        ...(input.carryOn !== undefined && { carryOn: input.carryOn }),
        // A send started now carries on at the time of day it was started.
        ...(input.carryOn === true &&
          !moment && { startLocalTime: toLocalTime(clock.now(), clock.timeZone()) }),
        // What it was checked with: if it changes, a start by itself is held.
        fromAddress: checked.sender.fromAddress,
        ...(moment && {
          startLocalTime: moment.startLocalTime,
        }),
      },
      schedule: moment?.schedule,
      prepared: preparedBy,
      sourceFileName: fileName,
      sourceFileSha256: sha256,
      mapping: {
        sheet: input.sheet,
        columns: input.mapping,
        fields: input.fieldMap,
        // So a follow-up can tell the list's own copies from the ones the sender added.
        copies: checked.copies,
      },
      recipients: checked.recipients.map((person) => ({
        rowNo: person.rowNo,
        // A left-out row keeps what was typed, so the report shows which row it was.
        to:
          reasons.has(person.rowNo) && person.to.length === 0
            ? person.invalidAddresses.map((typed) => typed.replace(/[\r\n]+/g, ' '))
            : person.to,
        cc: person.cc,
        bcc: person.bcc,
        values: person.values,
        attachments: (checked.files.get(person.rowNo) ?? []).flatMap((file) =>
          file.path ? [file.path] : [],
        ),
        skipped: reasons.get(person.rowNo),
      })),
    });
    return send;
  };

  const handlers: SendHandlers = {
    'sends:start': async (input) => {
      const send = await createSend(input);
      try {
        await begin(send.id);
      } catch (error) {
        // It never started (e.g. its account is busy): leave no stray entry in History.
        await repos.sends.discardUnstarted(send.id);
        throw error;
      }
      return summaryOf(send.id);
    },

    'sends:schedule': async ({ when, ...input }) => summaryOf((await createSend(input, when)).id),

    'sends:scheduleOptions': () => {
      const zone = clock.timeZone();
      const now = clock.now();
      const today = toLocalDateTime(now, zone);
      const day = (local: LocalDateTime) =>
        `${String(local.year).padStart(4, '0')}-${String(local.month).padStart(2, '0')}-${String(local.day).padStart(2, '0')}`;
      const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
      return Promise.resolve({
        zone,
        suggested: {
          year: tomorrow.getUTCFullYear(),
          month: tomorrow.getUTCMonth() + 1,
          day: tomorrow.getUTCDate(),
          hour: 9,
          minute: 0,
        },
        firstDay: day(today),
        lastDay: day(toLocalDateTime(now + SCHEDULE_FURTHEST_DAYS * 24 * 60 * 60_000, zone)),
      });
    },

    'sends:previewTime': (choice) => {
      const zone = choice.zone ?? clock.timeZone();
      const found = toInstant(choice.local, zone);
      if (!found) {
        return Promise.resolve({
          problem: 'invalid' as const,
          scheduledFor: null,
          local: null,
          zone,
          adjusted: 'none' as const,
        });
      }
      const check = checkScheduleTime(clock.now(), found.instantMs);
      return Promise.resolve({
        problem: check === 'ok' ? null : check,
        scheduledFor: new Date(found.instantMs).toISOString(),
        local: found.local,
        zone,
        adjusted: found.adjusted,
      });
    },

    'sends:changeTime': async ({ id, when }) => {
      await schedules.changeTime(id, when);
      return summaryOf(id);
    },

    'sends:cancelSchedule': async ({ id }) => {
      await schedules.cancel(id);
      return summaryOf(id);
    },

    'sends:setCarryOn': async ({ id, carryOn: chosen }) => {
      await schedules.setCarryOn(id, chosen);
      return summaryOf(id);
    },

    'sends:heldBecause': ({ id }) => schedules.heldBecause(id),

    'sends:review': async ({ id }) => {
      const { send, emails, fingerprint: shown } = await prepared.review(id);
      const account = await repos.accounts.get(send.emailAccountId);
      const people = await repos.sends.recipients(id);
      const leftOut = { skipped: 0, disabled: 0, doNotEmail: 0, duplicate: 0 };
      for (const { status, errorCode } of people) {
        if (status === 'skipped') leftOut[(errorCode ?? 'skipped') as keyof typeof leftOut] += 1;
      }
      const usedToday = await repos.usage.sentOn(account.id, utcDay(new Date(clock.now())));
      return {
        id,
        preparedBy: send.prepared?.by ?? '',
        note: send.prepared?.note ?? '',
        expiresAt: new Date(
          Date.parse(send.createdAt) + PREPARED_DAYS * 24 * 60 * 60_000,
        ).toISOString(),
        fingerprint: shown,
        templateName: emails.template.fallbackSubject,
        senderName: await nameOf(() => repos.senders.get(send.senderProfileId)),
        from: emails.from,
        replyTo: emails.replyTo ?? null,
        accountName: account.name,
        accountAddress: account.address,
        fileName: send.sourceFileName,
        toSendRows: people.flatMap((one) => (one.status === 'pending' ? [one.rowNo] : [])),
        leftOut,
        remainingToday: Math.max(0, emails.dailyLimit - usedToday),
        delayMs: emails.delayMs,
      };
    },

    'sends:reviewEmail': async (row) => {
      const { person, email } = await prepared.emailFor(row);
      return {
        rowNo: person.rowNo,
        to: person.to,
        cc: person.cc,
        bcc: person.bcc,
        subject: email.subject,
        // The screen shows pictures from the app's own store; the email carries them inside.
        html: email.html.replace(/cid:([\w-]+)@postloom/g, 'app://postloom/assets/$1'),
        links: linksIn(email.html),
        attachments: await Promise.all(
          person.attachments.map(async (path) => ({
            name: basename(path),
            folder: dirname(path),
            usable: await checkAttachments([path]).then(
              () => true,
              () => false,
            ),
          })),
        ),
      };
    },

    'sends:reviewTest': async (row) => {
      const { send, person, emails } = await prepared.emailFor(row);
      const account = await repos.accounts.get(send.emailAccountId);
      const email = await buildFor(emails)(person);
      await deps.sendTestEmail(account, {
        ...email,
        to: [account.address],
        cc: [],
        bcc: [],
        subject: `${TEST_SUBJECT_PREFIX}${email.subject}`,
      });
      return { sentTo: account.address };
    },

    'sends:approve': ({ id, fingerprint: shown }) => prepared.approve(id, shown),

    'sends:get': ({ id }) => summaryOf(id),

    'sends:list': async () => {
      await expirePrepared();
      const sends = (await repos.sends.list()).slice(0, RECENT_SENDS);
      return Promise.all(sends.map(summary));
    },

    'sends:pause': async ({ id }) => {
      if (!runner.pause(id, 'user') && !askWhileStarting(id, 'user') && sleeping.delete(id)) {
        // Paused for sleep already: now it stays paused until the person carries on.
        await repos.sends.setStatus(id, 'paused', 'user');
      }
      return summaryOf(id);
    },

    'sends:resume': async ({ id }) => {
      sleeping.delete(id);
      await begin(id);
      return summaryOf(id);
    },

    'sends:stop': async ({ id }) => {
      // Stopped while the computer was going to sleep: waking must not start it again.
      sleeping.delete(id);
      if (!runner.stop(id) && !askWhileStarting(id, 'stop')) {
        const send = await repos.sends.get(id);
        if (send.status === 'draft') await repos.sends.closePrepared(id, 'declined');
        else if (send.status !== 'finished') await repos.sends.setStatus(id, 'stopped');
      }
      return summaryOf(id);
    },

    'sends:retryFailed': async ({ id }) => {
      await repos.sends.retryFailed(id);
      const send = await repos.sends.get(id);
      // A finished send reopens for the retried people.
      if (send.status === 'finished') await repos.sends.setStatus(id, 'paused', 'user');
      await begin(id);
      return summaryOf(id);
    },

    'sends:resolveUncertain': async ({ id, action }) => {
      await repos.sends.resolveUncertain(id, action);
      const send = await repos.sends.get(id);
      const counts = await repos.sends.counts(id);
      // Nothing left to send once the uncertain ones are skipped: the send is done.
      if (!runner.isRunning(id) && counts.pending === 0 && send.status !== 'finished') {
        await repos.sends.setStatus(id, 'finished');
      }
      // A finished send reopens for the ones to send again (as "Retry failed" does),
      // waiting for "Carry on sending".
      if (!runner.isRunning(id) && counts.pending > 0 && send.status === 'finished') {
        await repos.sends.setStatus(id, 'paused', 'user');
      }
      return summaryOf(id);
    },

    'sends:exportReport': async ({ id }) => {
      const send = await repos.sends.get(id);
      const template = await nameOf(() => repos.templates.get(send.templateId));
      const day = send.createdAt.slice(0, 10);
      // A file name without characters that aren't allowed in file names.
      const suggested = `${template || 'Send'} ${day}.csv`.replace(/[\\/:*?"<>|]+/g, '-');
      const fileName = await (deps.saveFile ?? (() => Promise.resolve(null)))(
        suggested,
        buildReport(await repos.sends.recipients(id)),
      );
      return { saved: fileName !== null, fileName };
    },

    'sends:problems': async ({ id }) => {
      const people = (await repos.sends.recipients(id)).filter(
        (
          person,
        ): person is typeof person & { status: 'failed' | 'uncertain' | 'skipped' | 'sent' } =>
          person.status === 'failed' ||
          person.status === 'uncertain' ||
          person.status === 'skipped' ||
          refusedAddresses(person).length > 0,
      );
      // Sent, but not to everyone in the row: only those it was refused for.
      for (const [index, person] of people.entries()) {
        if (person.status !== 'sent') continue;
        people[index] = { ...person, to: refusedAddresses(person), cc: [], bcc: [] };
      }
      const states = await doNotEmailState(repos, people);
      return people.map((person, index) => ({
        rowNo: person.rowNo,
        to: person.to.join(', '),
        status: person.status,
        errorCode: person.errorCode,
        ...states[index],
      }));
    },

    'sends:findPeople': async ({ id, search }) => {
      await repos.sends.get(id);
      const people = await repos.sends.findPeople(id, search, MAX_PEOPLE_FOUND);
      const states = await doNotEmailState(repos, people);
      return people.map((person, index) => ({
        rowNo: person.rowNo,
        to: person.to.join(', '),
        status: person.status,
        addresses: states[index]?.addresses ?? [],
        onDoNotEmailList: states[index]?.onDoNotEmailList ?? false,
      }));
    },
  };

  /** Sends that have waited too long for approval end unsent. */
  const expirePrepared = () =>
    repos.sends.expirePrepared(
      new Date(clock.now() - PREPARED_DAYS * 24 * 60 * 60_000).toISOString(),
    );

  /**
   * Sends an AI app prepared (ADR 0010). The part that talks to AI apps may
   * only ever be given `create` and `withdraw`; `review` and `approve` are for
   * a person in Postloom's own window.
   */
  /** The send being reviewed: the emails shown are the very ones the fingerprint stands for. */
  let reviewing: { send: SendRecord; emails: EmailsToSend; fingerprint: string } | null = null;

  const prepared = {
    /** Stores a checked send that waits for approval. Nothing goes out. */
    async create(
      input: Parameters<SendHandlers['sends:start']>[0],
      by: NonNullable<NewSend['prepared']>,
    ): Promise<string> {
      // Carrying on by itself is for the person to choose, never the AI app.
      return (await createSend({ ...input, carryOn: undefined }, undefined, by)).id;
    },
    /** What the person is asked to approve. Reading it changes nothing. */
    async review(id: string) {
      await expirePrepared();
      const send = await repos.sends.get(id);
      if (send.status !== 'draft') throw fail('errors.preparedNotWaiting');
      const emails = await prepareEmails(send);
      const { fingerprint: shown, files } = await fingerprint(send, emails);
      reviewing = { send, emails, fingerprint: shown };
      return { ...reviewing, files };
    },
    /** One person's email in the send being reviewed. Attached files are left out: they can be big. */
    async emailFor(row: { id: string; fingerprint: string; rowNo: number }) {
      const current = reviewing;
      if (current?.send.id !== row.id || current.fingerprint !== row.fingerprint) {
        throw fail('errors.preparedChanged');
      }
      const people = await repos.sends.recipients(row.id, 'pending');
      const person = people.find((one) => one.rowNo === row.rowNo);
      if (!person) throw fail('errors.notFound');
      const email = await buildFor(current.emails)({ ...person, attachments: [] });
      return { ...current, person, email };
    },
    /** Starts it, if it is still exactly what the person was shown. */
    async approve(id: string, shown: string): Promise<SendSummary> {
      const current = await prepared.review(id);
      if (current.fingerprint !== shown) throw fail('errors.preparedChanged');
      if (accountBusy(current.send.emailAccountId)) throw fail('errors.sendAccountBusy');
      if (!(await repos.sends.approve(id, current))) throw fail('errors.preparedNotWaiting');
      try {
        await begin(id);
      } catch (error) {
        // It never started: the approval was for sending now, so it is asked for again.
        const { sent, failed, uncertain } = await repos.sends.counts(id);
        if (sent + failed + uncertain === 0) await repos.sends.unapprove(id);
        throw error;
      }
      return summaryOf(id);
    },
    /** Ends one that still waits. False when it no longer does. */
    close: (id: string, because: PreparedClosed) => repos.sends.closePrepared(id, because),
  };

  /** Scheduled sends. The screens for these come in a later slice (ADR 0009, slice 4). */
  const schedules = {
    /**
     * Makes a send that starts by itself later. `carryOn` is the person's
     * choice, for this send, that it carries on the next day after reaching
     * the daily limit; it is never assumed.
     */
    async create(
      input: Parameters<SendHandlers['sends:start']>[0],
      choice: ScheduleChoice & { carryOn: boolean },
    ): Promise<SendSummary> {
      const { carryOn: chosen, ...when } = choice;
      return summaryOf((await createSend({ ...input, carryOn: chosen }, when)).id);
    },
    /** "Change the time", and "Pick a new time" for a missed send. */
    async changeTime(id: string, choice: ScheduleChoice): Promise<void> {
      const { schedule, startLocalTime } = momentOf(choice);
      if (!(await repos.sends.reschedule(id, schedule, startLocalTime))) {
        throw fail('errors.scheduleGone');
      }
      await scheduler.check();
    },
    /** "Cancel" / "Don't send": a send that never started is stopped; a paused one stays paused. */
    async cancel(id: string): Promise<void> {
      if (await repos.sends.cancel(id)) return;
      // It started just before this was asked: the person still doesn't want it sent.
      if (!askWhileStarting(id, 'stop')) runner.stop(id);
    },
    /** "Send now", also the answer for a missed send: a person is here and asked for it. */
    async sendNow(id: string): Promise<void> {
      await begin(id);
    },
    /** "Don't carry on" (and back): whether this send carries on by itself after the daily limit. */
    async setCarryOn(id: string, carryOn: boolean): Promise<void> {
      const send = await repos.sends.get(id);
      const sender = carryOn ? await repos.senders.get(send.senderProfileId) : null;
      await repos.sends.setCarryOn(id, carryOn, sender?.fromAddress);
      const atLimit = send.status === 'paused' && send.pauseReason === 'dailyLimit';
      // Only what carrying on had scheduled is taken away, never a first start.
      if (!carryOn && atLimit) await repos.sends.cancel(id);
      // Chosen while already stopped at the limit: it carries on from now.
      if (carryOn && atLimit && send.scheduledFor === null) await setToCarryOn(id);
    },
    /** Why a send on hold was held, worked out afresh ("I've fixed it, check again"). */
    async heldBecause(id: string): Promise<HoldReasons> {
      return holdReasons(await repos.sends.get(id));
    },
    /**
     * After a backup was restored: every schedule in it counts as missed and
     * asks, because it may have gone out since the backup was made.
     */
    async afterRestore(): Promise<number> {
      const missed = await repos.sends.markAllMissed(isoNow());
      if (missed.length > 0) {
        deps.notify?.(
          'Scheduled sends need your answer',
          'A backup was restored, so nothing scheduled in it starts by itself. Open Postloom to choose what to do.',
        );
      }
      return missed.length;
    },
  };

  return {
    handlers,
    schedules,
    prepared,
    /** Looks for scheduled sends that are due: at start-up, every 30 seconds, and after waking. */
    scheduler,
    /** Pauses every running send (the computer is going to sleep, or the app is quitting). */
    pauseAll(reason: PauseReason) {
      if (reason === 'sleep') asleep = true;
      for (const id of runner.running()) {
        if (reason === 'sleep') sleeping.add(id);
        runner.pause(id, reason);
      }
      for (const id of accountOfStarting.keys()) askWhileStarting(id, reason);
    },
    /** Carries on with sends paused for sleep. */
    async wake() {
      asleep = false;
      // Slept and woke while being got ready: those simply go on.
      for (const [id, asked] of askedWhileStarting) {
        if (asked === 'sleep') askedWhileStarting.delete(id);
      }
      // One by one, each still waiting when its turn comes: it may be stopped or
      // paused while the ones before it are got ready.
      for (const id of [...sleeping]) {
        // Still finishing the email it was on: it carries on once that is done.
        if (runner.isRunning(id) || finishing.has(id)) continue;
        const send = await repos.sends.get(id).catch(() => null);
        const waiting = send?.status === 'paused' && send.pauseReason === 'sleep';
        if (sleeping.delete(id) && waiting) await begin(id).catch(() => undefined);
      }
      // Sends interrupted by sleep get their accounts back first; then what became due meanwhile.
      await scheduler.check();
    },
    /**
     * Stops every send after its current email, and starts no other. When the
     * computer only asked whether it may shut down (`mayClose`) and then
     * doesn't, scheduled sends start again after a minute.
     */
    stopAll(why: 'closing' | 'mayClose') {
      if (why === 'closing') {
        closing = 'now';
      } else if (closing === 'no') {
        closing = 'maybe';
        setTimeout(() => {
          if (closing === 'maybe') closing = 'no';
        }, MAY_CLOSE_MS).unref();
      }
      for (const id of runner.running()) runner.stop(id);
      for (const id of accountOfStarting.keys()) askWhileStarting(id, 'stop');
    },
    /** Whether emails are going out or about to, or a send that ended is still being saved. */
    isSending: () => runner.running().length + accountOfStarting.size + finishing.size > 0,
  };
}

export type SendService = ReturnType<typeof createSendService>;
