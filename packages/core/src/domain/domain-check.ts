import type { ProviderId } from './entities';
import { guessProvider, PROVIDER_IDS, PROVIDER_PRESETS } from './providers';

/*
 * Whether a sender's domain tells other mail servers that its account may
 * send for it (SPF, DKIM and DMARC). Without that, emails land in spam or are
 * refused. The records are public, and written by whoever runs the domain:
 * their text is never shown or trusted, only looked through.
 */

/** The text (TXT) records at a name: null if there is no such name. Throws if it can't be asked. */
export type LookupText = (name: string) => Promise<string[] | null>;

export const SPF_STATES = [
  'ok',
  /** A record is there, but Postloom can't tell whether it covers this account. */
  'present',
  'missing',
  /** It doesn't let the account's provider send. */
  'notListed',
  /** More than one record: servers then ignore them all. */
  'multiple',
  /** More than the 10 lookups allowed: servers give up on it. */
  'tooMany',
  /** It points at another domain's record that isn't there. */
  'broken',
  /** A sending service: it vouches for its own servers, and signs for the domain. */
  'service',
] as const;
/** 'unsure': the key's name is the provider's or the person's own choice, so it can't be looked up. */
export const DKIM_STATES = ['ok', 'missing', 'invalid', 'unsure'] as const;
export const DMARC_STATES = ['ok', 'missing', 'invalid', 'multiple'] as const;

export type DomainCheck = { domain: string } & (
  | {
      kind: 'own';
      spf: (typeof SPF_STATES)[number];
      dkim: (typeof DKIM_STATES)[number];
      dmarc: (typeof DMARC_STATES)[number];
      /** What the SPF record should include for this provider, if Postloom knows it. */
      include: string | null;
    }
  /** An address at the provider's own domain, e.g. gmail.com sent by Gmail: nothing to set up. */
  | { kind: 'provider' }
  /** An address at one provider's domain, sent through another: likely spam or refused. */
  | { kind: 'mismatch' }
  | { kind: 'noDomain' }
);

interface ProviderRecords {
  /** What the provider's help pages say to include. */
  include?: string;
  /** Other names that cover it too. */
  alsoCovers?: RegExp;
  /** Where the provider's signing key usually is. */
  selectors?: readonly string[];
  /** The provider always uses these names, so no key there means none is set up. */
  fixedSelectors?: true;
}

/** Sources: docs/research/provider-settings.md, "Domain records". */
const RECORDS: Partial<Record<ProviderId, ProviderRecords>> = {
  gmail: { include: '_spf.google.com', selectors: ['google'] },
  outlook: {
    include: 'spf.protection.outlook.com',
    selectors: ['selector1', 'selector2'],
    fixedSelectors: true,
  },
  zoho: { include: 'zohomail.com', alsoCovers: /(^|\.)zoho(mail)?\.[a-z.]+$/ },
  fastmail: {
    include: 'spf.messagingengine.com',
    selectors: ['fm1', 'fm2', 'fm3'],
    fixedSelectors: true,
  },
  sendgrid: { selectors: ['s1', 's2'] },
  mailjet: { selectors: ['mailjet'] },
  resend: { selectors: ['resend'] },
};

const MAX_SPF_LOOKUPS = 10;

export interface DomainCheckInput {
  fromAddress: string;
  provider: ProviderId;
  /** The account's mail server: tells the provider when it was set up as "Something else". */
  host: string;
}

export async function checkDomain(
  { fromAddress, provider, host }: DomainCheckInput,
  lookup: LookupText,
): Promise<DomainCheck> {
  const domain = fromAddress.trim().toLowerCase().split('@').pop() ?? '';
  const sentBy = providerAt(host) ?? provider;
  const owner = guessProvider(fromAddress);
  if (owner !== 'other') return { domain, kind: owner === sentBy ? 'provider' : 'mismatch' };

  const records = await lookup(domain);
  if (!records) return { domain, kind: 'noDomain' };
  const known = RECORDS[sentBy];
  const [spf, dkim, dmarc] = await Promise.all([
    PROVIDER_PRESETS[sentBy].kind === 'service'
      ? ('service' as const)
      : checkSpf(records, known, lookup),
    checkDkim(domain, known, lookup),
    checkDmarc(domain, lookup),
  ]);
  return { domain, kind: 'own', spf, dkim, dmarc, include: known?.include ?? null };
}

function providerAt(host: string): ProviderId | undefined {
  const server = host.trim().toLowerCase();
  if (server === 'smtp.office365.com') return 'outlook';
  return PROVIDER_IDS.find((id) => {
    const preset = PROVIDER_PRESETS[id];
    return (
      server !== '' &&
      (preset.host === server || preset.hosts?.some((other) => other.host === server))
    );
  });
}

const spfRecords = (records: string[]) => records.filter((text) => /^v=spf1(\s|$)/i.test(text));

/**
 * Reads the record the way a mail server does: rule by rule, following the
 * records it includes, until one decides about the account's provider.
 */
async function checkSpf(
  records: string[],
  known: ProviderRecords | undefined,
  lookup: LookupText,
): Promise<(typeof SPF_STATES)[number]> {
  const [record, ...more] = spfRecords(records);
  if (record === undefined) return 'missing';
  if (more.length > 0) return 'multiple';

  let lookups = 0;
  let unreadable = false as boolean;
  /** 'pass': the provider may send. 'no': a rule decided otherwise, or none did. */
  const read = async (text: string): Promise<'pass' | 'no' | 'tooMany' | 'broken'> => {
    const terms = text.toLowerCase().split(/\s+/).slice(1);
    const end = terms.findIndex((term) => /^[+?~-]?all$/.test(term));
    // Nothing after "all" is read. A redirect comes last, and never beside "all".
    const rules = terms.slice(0, end < 0 ? undefined : end).filter((term) => !isRedirect(term));
    for (const term of end < 0 ? [...rules, ...terms.filter(isRedirect)] : rules) {
      const next = /^(?:[+?~-]?include:|redirect=)(\S+)$/.exec(term)?.[1]?.replace(/\.$/, '');
      if (next === undefined && !/^[+?~-]?(a|mx|ptr|exists)([:/]|$)/.test(term)) continue;
      lookups += 1;
      if (lookups > MAX_SPF_LOOKUPS) return 'tooMany';
      if (next === undefined) continue;
      let result: Awaited<ReturnType<typeof read>>;
      if (next === known?.include || known?.alsoCovers?.test(next)) {
        result = 'pass';
      } else if (next.includes('%') || !/^[a-z0-9._-]{1,253}$/.test(next)) {
        // Worked out for each email by the server that gets it.
        unreadable = true;
        continue;
      } else {
        const found = spfRecords((await lookup(next)) ?? []);
        if (found.length !== 1) return 'broken';
        result = await read(found[0] ?? '');
      }
      // An include that says "no" only means the next rule is read.
      if (result === 'pass') return /^[?~-]/.test(term) ? 'no' : 'pass';
      if (result !== 'no') return result;
    }
    // "+all" lets everyone in: not a list with the provider on it.
    if (/^\+?all$/.test(terms[end] ?? '')) unreadable = true;
    return 'no';
  };
  const result = await read(record);
  if (result === 'pass') return 'ok';
  if (result !== 'no') return result;
  return known?.include && !unreadable ? 'notListed' : 'present';
}

const isRedirect = (term: string) => term.startsWith('redirect=');

/** What a record's tag says, e.g. "none" for p in "v=DMARC1; p=none". */
const tagValue = (record: string, tag: string) =>
  new RegExp(`(?:^|;)\\s*${tag}\\s*=([^;]*)`, 'i').exec(record)?.[1]?.trim();

async function checkDkim(
  domain: string,
  known: ProviderRecords | undefined,
  lookup: LookupText,
): Promise<(typeof DKIM_STATES)[number]> {
  const found = await Promise.all(
    (known?.selectors ?? []).map((selector) => lookup(`${selector}._domainkey.${domain}`)),
  );
  // An empty "p=" is a key that has been taken back.
  const keys = found
    .flatMap((texts) => texts ?? [])
    .map((text) => tagValue(text, 'p')?.replace(/\s/g, ''))
    .filter(Boolean);
  if (keys.some((key) => key && /^[a-z0-9+/]+={0,2}$/i.test(key))) return 'ok';
  if (keys.length > 0) return 'invalid';
  return known?.fixedSelectors ? 'missing' : 'unsure';
}

/** A domain without its own record uses the one of the domain above it (RFC 9989). */
async function checkDmarc(
  domain: string,
  lookup: LookupText,
): Promise<(typeof DMARC_STATES)[number]> {
  const labels = domain.split('.');
  const above = labels.slice(1, -1).map((_, i) => labels.slice(i + 1).join('.'));
  for (const name of [domain, ...above.slice(-7)]) {
    const found = ((await lookup(`_dmarc.${name}`)) ?? []).filter(
      // "psd=y" belongs to a registry such as co.uk, not to this domain.
      (text) => /^v\s*=\s*DMARC1\s*(;|$)/.test(text) && !/;\s*psd\s*=\s*y/i.test(text),
    );
    if (found.length > 1) return 'multiple';
    const [record] = found;
    if (record === undefined) continue;
    // Servers read a missing or unknown policy as "none" if reports are asked for.
    const usable =
      /^(none|quarantine|reject)$/i.test(tagValue(record, 'p') ?? '') ||
      /^mailto:./i.test(tagValue(record, 'rua') ?? '');
    return usable ? 'ok' : 'invalid';
  }
  return 'missing';
}
