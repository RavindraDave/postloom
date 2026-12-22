import { describe, expect, it } from 'vitest';
import {
  guessProvider,
  KEY_SIGN_IN_NAME,
  PROVIDER_IDS,
  PROVIDER_PRESETS,
  regionHost,
  serverSignInName,
  storedSignInName,
} from './providers';

const HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

describe('provider presets', () => {
  it('has a complete preset for every provider', () => {
    for (const id of PROVIDER_IDS) {
      const preset = PROVIDER_PRESETS[id];
      expect(preset.id).toBe(id);
      expect(preset.port).toBeGreaterThan(0);
      expect(preset.helpKey).toMatch(/^help\.providers\./);
      if (id === 'other') {
        expect(preset.host).toBe('');
      } else if (preset.regionHostPattern) {
        // Built from the person's region instead.
        expect(preset.host).toBe('');
        expect(regionHost(preset, 'eu-west-1')).toMatch(HOST);
      } else {
        expect(preset.host).toMatch(HOST);
      }
    }
  });

  it('uses encrypted connections on the standard ports', () => {
    for (const preset of Object.values(PROVIDER_PRESETS)) {
      expect(preset.port).toBe(preset.security === 'tls' ? 465 : 587);
    }
  });

  it('offers server choices that include the one filled in first', () => {
    for (const preset of Object.values(PROVIDER_PRESETS)) {
      if (!preset.hosts) continue;
      expect(preset.hosts.map((choice) => choice.host)).toContain(preset.host);
      for (const choice of preset.hosts) expect(choice.host).toMatch(HOST);
    }
  });

  it('keeps the providers earlier versions saved', () => {
    expect(PROVIDER_IDS).toEqual(
      expect.arrayContaining(['gmail', 'outlook', 'yahoo', 'zoho', 'icloud', 'other']),
    );
  });

  it('gives sending services a key and no daily limit of their own', () => {
    const services = Object.values(PROVIDER_PRESETS).filter((preset) => preset.kind === 'service');
    expect(services.map((preset) => preset.id).sort()).toEqual([
      'brevo',
      'mailgun',
      'mailjet',
      'postmark',
      'resend',
      'sendgrid',
      'ses',
    ]);
    for (const preset of services) {
      expect(preset.secret).toBe('key');
      expect(preset.dailyLimit).toBeNull();
      // Their sign-in name is never the address emails come from.
      expect(preset.signInName).not.toBe('address');
      expect(preset.domains).toBeUndefined();
    }
    expect(PROVIDER_PRESETS.sendgrid.signInName).toEqual({ fixed: 'apikey' });
    expect(PROVIDER_PRESETS.resend.signInName).toEqual({ fixed: 'resend' });
    expect(PROVIDER_PRESETS.postmark.signInName).toBe('secret');
  });

  it('marks the limits that are our own caution, not a published number', () => {
    expect(PROVIDER_PRESETS.outlook.dailyLimitIsOurs).toBe(true);
    expect(PROVIDER_PRESETS.yahoo.dailyLimitIsOurs).toBe(true);
    expect(PROVIDER_PRESETS.gmail.dailyLimitIsOurs).toBeUndefined();
  });
});

describe('guessProvider', () => {
  it.each([
    ['asha@gmail.com', 'gmail'],
    ['Asha@GoogleMail.com ', 'gmail'],
    ['a@hotmail.com', 'outlook'],
    ['a@yahoo.co.in', 'yahoo'],
    ['a@yahoo.com', 'yahoo'],
    ['a@aol.com', 'aol'],
    ['a@fastmail.com', 'fastmail'],
    ['a@gmx.net', 'gmx'],
    ['a@zohomail.com', 'zoho'],
    ['a@me.com', 'icloud'],
    ['a@notyahoo.com', 'other'],
    ['a@yahoo', 'other'],
    ['accounts@brightlane.example', 'other'],
    ['not-an-address', 'other'],
  ] as const)('%s → %s', (address, expected) => {
    expect(guessProvider(address)).toBe(expected);
  });

  it('knows every domain a preset lists', () => {
    for (const preset of Object.values(PROVIDER_PRESETS)) {
      for (const domain of preset.domains ?? []) {
        const address = `name@${domain.replace('.*', '.com')}`;
        expect(guessProvider(address)).toBe(preset.id);
      }
    }
  });
});

describe('regionHost', () => {
  const ses = PROVIDER_PRESETS.ses;

  it('builds the server name from a region code', () => {
    expect(regionHost(ses, 'eu-west-1')).toBe('email-smtp.eu-west-1.amazonaws.com');
    expect(regionHost(ses, ' us-east-1 ')).toBe('email-smtp.us-east-1.amazonaws.com');
  });

  it.each([
    '',
    'EU-WEST-1',
    'eu west 1',
    'eu-west-1.evil.example',
    'evil.example/',
    'eu-west-1@evil.example',
    'eu--west',
    '-eu-west-1',
    'eu-west-1-',
    'eu_west_1',
    'a'.repeat(33),
    '{region}',
  ])('refuses %j, which is not a plain region code', (region) => {
    expect(regionHost(ses, region)).toBeNull();
  });

  it('is only for presets with a server per region', () => {
    expect(regionHost(PROVIDER_PRESETS.gmail, 'eu-west-1')).toBeNull();
  });
});

describe('a key that is also the sign-in name', () => {
  it('is never kept as the sign-in name, whatever was sent', () => {
    expect(storedSignInName('postmark', 'the-server-token')).toBe(KEY_SIGN_IN_NAME);
    expect(storedSignInName('postmark', '')).toBe(KEY_SIGN_IN_NAME);
    expect(KEY_SIGN_IN_NAME.length).toBeGreaterThan(0);
  });

  it('signs in with the key itself', () => {
    expect(serverSignInName('postmark', KEY_SIGN_IN_NAME, 'the-server-token')).toBe(
      'the-server-token',
    );
  });

  it('leaves every other provider’s sign-in name alone', () => {
    for (const id of PROVIDER_IDS.filter((id) => PROVIDER_PRESETS[id].signInName !== 'secret')) {
      expect(storedSignInName(id, 'apikey')).toBe('apikey');
      expect(serverSignInName(id, 'apikey', 'a-key')).toBe('apikey');
    }
  });
});
