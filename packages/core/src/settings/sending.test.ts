import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SENDING_SETTINGS,
  limitNeedsConfirmation,
  resolveDailyLimit,
  resolveDailyLimitWithSource,
  resolveSendingSettings,
} from './sending';

describe('resolveDailyLimit', () => {
  it('uses the app default when the account has no limit of its own', () => {
    expect(resolveDailyLimit({ appDefault: 450 })).toBe(450);
  });

  it('uses the account’s own limit in place of the app default, higher or lower', () => {
    expect(resolveDailyLimit({ appDefault: 450, accountLimit: 300 })).toBe(300);
    expect(resolveDailyLimit({ appDefault: 450, accountLimit: 2000 })).toBe(2000);
  });

  it('keeps the provider’s figure as a ceiling until going above it is confirmed', () => {
    expect(resolveDailyLimit({ appDefault: 1000, accountLimit: 300, providerLimit: 500 })).toBe(
      300,
    );
    expect(resolveDailyLimit({ appDefault: 1000, accountLimit: 800, providerLimit: 500 })).toBe(
      500,
    );
    expect(
      resolveDailyLimit({
        appDefault: 450,
        accountLimit: 2000,
        providerLimit: 500,
        accountLimitConfirmed: true,
      }),
    ).toBe(2000);
  });

  it('never lets the app default pass the provider’s figure, confirmed or not', () => {
    expect(resolveDailyLimit({ appDefault: 1000, providerLimit: 500 })).toBe(500);
    expect(
      resolveDailyLimit({ appDefault: 1000, providerLimit: 500, accountLimitConfirmed: true }),
    ).toBe(500);
  });

  it('ignores invalid values', () => {
    expect(
      resolveDailyLimit({ appDefault: 450, accountLimit: Number.NaN, providerLimit: -1 }),
    ).toBe(450);
  });
});

describe('limitNeedsConfirmation', () => {
  it('asks only for a limit above the provider’s figure', () => {
    expect(limitNeedsConfirmation(501, 500)).toBe(true);
    expect(limitNeedsConfirmation(500, 500)).toBe(false);
    expect(limitNeedsConfirmation(100, 500)).toBe(false);
    expect(limitNeedsConfirmation(5000, null)).toBe(false);
    expect(limitNeedsConfirmation(null, 500)).toBe(false);
  });
});

describe('resolveSendingSettings', () => {
  it('lets a send override the delay but reports the source', () => {
    const resolved = resolveSendingSettings({
      app: DEFAULT_SENDING_SETTINGS,
      account: { delayBetweenEmailsMs: 5000 },
      send: { requireTestEmail: false },
    });

    expect(resolved.delayBetweenEmailsMs).toEqual({ value: 5000, source: 'account' });
    expect(resolved.requireTestEmail).toEqual({ value: false, source: 'send' });
  });
});

describe('resolveDailyLimitWithSource', () => {
  it('names the setting that sets the ceiling', () => {
    expect(resolveDailyLimitWithSource({ appDefault: 450, providerLimit: 500 })).toEqual({
      value: 450,
      source: 'app',
    });
    expect(resolveDailyLimitWithSource({ appDefault: 450, providerLimit: 300 })).toEqual({
      value: 300,
      source: 'provider',
    });
    expect(
      resolveDailyLimitWithSource({ appDefault: 450, accountLimit: 300, providerLimit: 300 }),
    ).toEqual({ value: 300, source: 'account' });
  });

  it('names the account when its confirmed limit is above the provider’s', () => {
    expect(
      resolveDailyLimitWithSource({
        appDefault: 450,
        accountLimit: 2000,
        providerLimit: 500,
        accountLimitConfirmed: true,
      }),
    ).toEqual({ value: 2000, source: 'account' });
    expect(
      resolveDailyLimitWithSource({ appDefault: 450, accountLimit: 2000, providerLimit: 500 }),
    ).toEqual({ value: 500, source: 'provider' });
  });
});
