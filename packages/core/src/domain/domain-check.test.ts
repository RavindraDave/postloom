import { describe, expect, it } from 'vitest';
import { checkDomain, type DomainCheckInput } from './domain-check';

const KEY = 'v=DKIM1; k=rsa; p=MIIBIjANBg';
const office: DomainCheckInput = {
  fromAddress: 'Asha@Brightlane.example',
  provider: 'gmail',
  host: 'smtp.gmail.com',
};
const GOOD = {
  'brightlane.example': ['some-other-proof=1', 'v=spf1 include:_spf.google.com ~all'],
  'google._domainkey.brightlane.example': [KEY],
  '_dmarc.brightlane.example': ['v=DMARC1; p=none'],
};

const check = (records: Record<string, string[]>, input: Partial<DomainCheckInput> = {}) =>
  checkDomain({ ...office, ...input }, (name) => Promise.resolve(records[name] ?? null));
const spf = async (record: string | string[], more = {}, input = {}) => {
  const result = await check({ 'brightlane.example': [record].flat(), ...more }, input);
  return result.kind === 'own' ? result.spf : result.kind;
};

describe('checking a sender’s domain', () => {
  it('finds a domain that is all set up', async () => {
    expect(await check(GOOD)).toEqual({
      domain: 'brightlane.example',
      kind: 'own',
      spf: 'ok',
      dkim: 'ok',
      dmarc: 'ok',
      include: '_spf.google.com',
    });
  });

  it('finds a domain with nothing set up, and one that doesn’t exist', async () => {
    expect(await check({ 'brightlane.example': [] })).toMatchObject({
      spf: 'missing',
      dkim: 'unsure',
      dmarc: 'missing',
    });
    expect(await check({})).toMatchObject({ kind: 'noDomain' });
  });

  it('has nothing to check for an address at the provider itself', async () => {
    const never = () => Promise.reject(new Error('looked up'));
    const gmail = { ...office, fromAddress: 'asha@gmail.com' };
    expect(await checkDomain(gmail, never)).toEqual({ domain: 'gmail.com', kind: 'provider' });
    expect(
      await checkDomain({ ...gmail, provider: 'brevo', host: 'smtp-relay.brevo.com' }, never),
    ).toMatchObject({ kind: 'mismatch' });
    expect(await checkDomain({ ...gmail, provider: 'other' }, never)).toMatchObject({
      kind: 'provider',
    });
  });

  it('tells the provider from the server when it was set up as something else', async () => {
    const input = { provider: 'other', host: 'smtp.office365.com' } as const;
    expect(await spf('v=spf1 include:spf.protection.outlook.com -all', {}, input)).toBe('ok');
    expect(await spf('v=spf1 -all', {}, { provider: 'other', host: 'mail.x.example' })).toBe(
      'present',
    );
  });

  it('reads the record as mail servers do', async () => {
    expect(await spf('v=spf1 include:other.example -all', { 'other.example': [] })).toBe('broken');
    expect(await spf('v=spf1 ip4:192.0.2.1 -all')).toBe('notListed');
    expect(await spf(['v=spf1 -all', 'v=spf1 include:_spf.google.com -all'])).toBe('multiple');
    // Found further down, through a redirect and an include.
    expect(
      await spf('v=spf1 redirect=a.example', {
        'a.example': ['v=spf1 include:b.example ~all'],
        'b.example': ['V=SPF1 a +include:_spf.google.com.'],
      }),
    ).toBe('ok');
    expect(await spf('v=spf1 -all redirect=_spf.google.com')).toBe('notListed');
    expect(await spf('v=spf1 include:%{i}._spf.example -all')).toBe('present');
    expect(await spf('v=spf10 include:_spf.google.com')).toBe('missing');
  });

  it('is only happy with a rule that really lets the provider send', async () => {
    const google = 'include:_spf.google.com';
    // Nothing after "all" is ever read, and "-", "~" and "?" don't let anyone in.
    expect(await spf(`v=spf1 -all ${google}`)).toBe('notListed');
    expect(await spf(`v=spf1 -${google} ${google} -all`)).toBe('notListed');
    expect(await spf(`v=spf1 ~${google} -all`)).toBe('notListed');
    expect(await spf(`v=spf1 ?${google} -all`)).toBe('notListed');
    const inner = (text: string) => ({ 'a.example': [text] });
    expect(await spf('v=spf1 -include:a.example', inner(`v=spf1 ${google}`))).toBe('notListed');
    expect(await spf('v=spf1 redirect=a.example', inner(`v=spf1 -${google}`))).toBe('notListed');
    // An included record that says no only means "keep looking".
    expect(await spf(`v=spf1 include:a.example ${google}`, inner(`v=spf1 -${google} -all`))).toBe(
      'ok',
    );
    // Letting everyone in isn't a list with the provider on it.
    expect(await spf('v=spf1 +all')).toBe('present');
  });

  it('gives up where mail servers do, even on records that go round in circles', async () => {
    const loop = { 'loop.example': ['v=spf1 include:loop.example -all'] };
    expect(await spf('v=spf1 include:loop.example -all', loop)).toBe('tooMany');
    const mx = (count: number) => `v=spf1 ${'mx '.repeat(count)}include:_spf.google.com -all`;
    expect(await spf(mx(9))).toBe('ok');
    expect(await spf(mx(10))).toBe('tooMany');
  });

  it('knows a key that was taken back, and providers whose key has a fixed name', async () => {
    const microsoft = { provider: 'outlook', host: 'smtp-mail.outlook.com' } as const;
    const records = { ...GOOD, 'selector1._domainkey.brightlane.example': ['v=DKIM1; p='] };
    expect(await check(records, microsoft)).toMatchObject({ dkim: 'missing' });
    expect(
      await check({ ...records, 'selector2._domainkey.brightlane.example': [KEY] }, microsoft),
    ).toMatchObject({ dkim: 'ok' });
  });

  it('finds keys and policies that are there but can’t be used', async () => {
    const broken = await check({
      ...GOOD,
      'google._domainkey.brightlane.example': ['v=DKIM1; p=MIIB...'],
      '_dmarc.brightlane.example': ['v=DMARC1; p=rejcet'],
    });
    expect(broken).toMatchObject({ dkim: 'invalid', dmarc: 'invalid' });
    const fine = await check({
      ...GOOD,
      'google._domainkey.brightlane.example': ['v=DKIM1; p=MIIB Ijan+/==; t=s'],
      // Servers read a bad policy as "none" when reports are asked for.
      '_dmarc.brightlane.example': ['v=DMARC1; p=typo; rua=mailto:x@brightlane.example'],
    });
    expect(fine).toMatchObject({ dkim: 'ok', dmarc: 'ok' });
  });

  it('knows Yahoo’s own addresses from a domain that only starts like them', async () => {
    const at = (domain: string) => check({ [domain]: [] }, { fromAddress: `asha@${domain}` });
    expect(await at('yahoo.shop.example')).toMatchObject({ kind: 'own' });
    for (const domain of ['yahoo.com', 'yahoo.fr', 'yahoo.co.in', 'yahoo.com.br']) {
      expect(await at(domain)).toMatchObject({ kind: 'mismatch' });
    }
  });

  it('leaves SPF to a sending service, which signs for the domain', async () => {
    const service = { provider: 'resend', host: 'smtp.resend.com' } as const;
    expect(await check({ 'brightlane.example': [] }, service)).toMatchObject({
      spf: 'service',
      dkim: 'unsure',
    });
  });

  it('uses the DMARC record of the domain above, but not a registry’s', async () => {
    const at = { fromAddress: 'a@mail.shop.co.example' };
    const dmarc = (records: Record<string, string[]>) =>
      check({ 'mail.shop.co.example': [], ...records }, at);
    expect(await dmarc({ '_dmarc.shop.co.example': ['v=DMARC1; p=reject'] })).toMatchObject({
      dmarc: 'ok',
    });
    expect(await dmarc({ '_dmarc.co.example': ['v=DMARC1; p=reject; psd=y'] })).toMatchObject({
      dmarc: 'missing',
    });
    expect(
      await dmarc({ '_dmarc.mail.shop.co.example': ['v=DMARC1; p=none', 'v=DMARC1; p=reject'] }),
    ).toMatchObject({ dmarc: 'multiple' });
  });
});
