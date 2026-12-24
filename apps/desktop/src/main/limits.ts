import {
  AppError,
  PROVIDER_PRESETS,
  resolveDailyLimitWithSource,
  type DailyLimitSource,
  type EmailAccount,
} from '@postloom/core';
import type { Repositories } from '@postloom/db';
import { utcDay } from '@postloom/sending';
import { appSendingDefaults } from './preferences';

/** Where the app keeps which accounts were confirmed to send more than their provider preset's figure. */
const CONFIRMED_KEY = 'accountLimitsAbovePreset';

interface Confirmation {
  /** The highest limit the person confirmed for the account. */
  limit: number;
  /** The provider preset's figure they were shown. */
  presetLimit: number;
  confirmedAt: string;
}

type Confirmations = Record<string, Confirmation | undefined>;

const confirmations = (repos: Repositories) => repos.settings.get<Confirmations>(CONFIRMED_KEY, {});

/** Whether the person confirmed a limit at least as high as the account's own (ADR 0011). */
export async function limitConfirmed(
  repos: Repositories,
  account: Pick<EmailAccount, 'id' | 'dailyLimit'>,
): Promise<boolean> {
  if (account.dailyLimit === null) return false;
  const confirmed = (await confirmations(repos))[account.id];
  return confirmed !== undefined && confirmed.limit >= account.dailyLimit;
}

/** Records that the person agreed to this account sending more than its provider preset's figure. */
export async function confirmLimit(
  repos: Repositories,
  accountId: string,
  limit: number,
  presetLimit: number,
  now: Date = new Date(),
): Promise<void> {
  await repos.settings.set(CONFIRMED_KEY, {
    ...(await confirmations(repos)),
    [accountId]: { limit, presetLimit, confirmedAt: now.toISOString() },
  });
}

/** Forgets the confirmation, e.g. when the account is removed or its provider changes. */
export async function forgetLimitConfirmation(
  repos: Repositories,
  accountId: string,
): Promise<void> {
  const { [accountId]: forgotten, ...rest } = await confirmations(repos);
  if (forgotten) await repos.settings.set(CONFIRMED_KEY, rest);
}

/**
 * The most emails this account may send in a day, and which setting decided
 * it. The one place the limit is worked out: the Senders page, the check
 * before a send, and every start or resume of a send all ask here.
 */
export async function accountDailyLimit(
  repos: Repositories,
  account: EmailAccount,
): Promise<{ value: number; source: DailyLimitSource }> {
  return resolveDailyLimitWithSource({
    appDefault: (await appSendingDefaults(repos)).dailyLimit,
    accountLimit: account.dailyLimit ?? undefined,
    providerLimit: PROVIDER_PRESETS[account.provider].dailyLimit ?? undefined,
    accountLimitConfirmed: await limitConfirmed(repos, account),
  });
}

/** The last test email of each account; the next one waits for it. */
const lastTest = new Map<string, Promise<unknown>>();

/**
 * Sends a test email. They go out from the same account as everything else,
 * so the provider counts them too: none once the account's daily limit is
 * reached. One at a time, so several asked for at once can't all slip under it.
 */
export function sendTest(
  repos: Repositories,
  account: EmailAccount,
  send: () => Promise<unknown>,
): Promise<void> {
  const test = (lastTest.get(account.id) ?? Promise.resolve()).then(async () => {
    await checkTestAllowed(repos, account);
    await send();
    await repos.usage.add(account.id, utcDay());
  });
  lastTest.set(
    account.id,
    test.catch(() => undefined),
  );
  return test;
}

async function checkTestAllowed(repos: Repositories, account: EmailAccount): Promise<void> {
  const { value } = await accountDailyLimit(repos, account);
  if ((await repos.usage.sentOn(account.id, utcDay())) >= value) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.testOverDailyLimit' });
  }
}
