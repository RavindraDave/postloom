import { resolveSettings, type ResolvedSettings, type SettingsLayers } from './resolve';

export interface SendingSettings {
  /** Pause between two emails ("Wait between emails"). */
  delayBetweenEmailsMs: number;
  /** Whether a test email to yourself is required before sending. */
  requireTestEmail: boolean;
}

export const DEFAULT_SENDING_SETTINGS: SendingSettings = {
  delayBetweenEmailsMs: 2000,
  requireTestEmail: true,
};

export const DEFAULT_DAILY_LIMIT = 450;

export function resolveSendingSettings(
  layers: SettingsLayers<SendingSettings>,
): ResolvedSettings<SendingSettings> {
  return resolveSettings(layers);
}

export interface DailyLimitInputs {
  appDefault: number;
  /** Limit configured on the Email Account, if any. */
  accountLimit?: number | undefined;
  /** Known limit of the provider preset (e.g. ~500/day for Gmail), if any. */
  providerLimit?: number | undefined;
  /**
   * Whether the person confirmed that this account may send more than the
   * provider preset's figure (ADR 0011). Without it the preset stays a ceiling.
   */
  accountLimitConfirmed?: boolean | undefined;
}

/**
 * The most emails an account may send in a day (PLAN.md §7.2, ADR 0011):
 *
 * 1. The account's own limit, if it has one; otherwise the app default.
 * 2. Never more than the provider preset's figure, unless the account has its
 *    own limit and the person confirmed going above the preset for it.
 */
export function resolveDailyLimit(inputs: DailyLimitInputs): number {
  return resolveDailyLimitWithSource(inputs).value;
}

export type DailyLimitSource = 'app' | 'account' | 'provider';

/** Like `resolveDailyLimit`, and says which setting decided it (for the UI). */
export function resolveDailyLimitWithSource({
  appDefault,
  accountLimit,
  providerLimit,
  accountLimitConfirmed = false,
}: DailyLimitInputs): { value: number; source: DailyLimitSource } {
  const valid = (value: number | undefined): value is number =>
    value !== undefined && Number.isFinite(value) && value >= 0;
  const own = valid(accountLimit);
  const base = own
    ? { value: accountLimit, source: 'account' as const }
    : { value: appDefault, source: 'app' as const };
  // Only a confirmed limit of the account's own may pass the provider's figure.
  const capped =
    valid(providerLimit) && providerLimit < base.value && !(own && accountLimitConfirmed);
  const chosen = capped ? { value: providerLimit, source: 'provider' as const } : base;
  return { value: Math.floor(chosen.value), source: chosen.source };
}

/**
 * Whether saving this limit on an account needs the person's confirmation
 * first: only when it is above the provider preset's figure.
 */
export function limitNeedsConfirmation(
  limit: number | null,
  providerLimit: number | null,
): boolean {
  return limit !== null && providerLimit !== null && limit > providerLimit;
}
