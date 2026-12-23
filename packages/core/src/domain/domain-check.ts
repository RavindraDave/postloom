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
  /** It doesn't name the account's provider. */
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
export const DKIM_STATES = ['ok', 'missing', 'unsure'] as const;
export const DMARC_STATES = ['ok', 'missing', 'multiple'] as const;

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
 * Reads the record the way a mail server does: in order, following the
 * records it includes, until the account's provider is found.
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
  const read = async (text: string): Promise<'ok' | 'tooMany' | 'broken' | null> => {
    const terms = text.toLowerCase().split(/\s+/).slice(1);
    const hasAll = terms.some((term) => /^[+?~-]?all$/.test(term));
    // A redirect counts only once nothing else matched, and never beside "all".
    const redirects = hasAll ? [] : terms.filter((term) => term.startsWith('redirect='));
    for (const term of [...terms.filter((t) => !t.startsWith('redirect=')), ...redirects]) {
      const next = /^(?:[+?~-]?include:|redirect=)(\S+)$/.exec(term)?.[1]?.replace(/\.$/, '');
      if (next === undefined && !/^[+?~-]?(a|mx|ptr|exists)([:/]|$)/.test(term)) continue;
      lookups += 1;
      if (lookups > MAX_SPF_LOOKUPS) return 'tooMany';
      if (next === undefined) continue;
      if (next === known?.include || known?.alsoCovers?.test(next)) return 'ok';
      if (next.includes('%') || !/^[a-z0-9._-]{1,253}$/.test(next)) {
        // Worked out for each email by the server that gets it.
        unreadable = true;
        continue;
      }
      const found = spfRecords((await lookup(next)) ?? []);
      if (found.length !== 1) return 'broken';
      const inner = await read(found[0] ?? '');
      if (inner) return inner;
    }
    return null;
  };
  return (await read(record)) ?? (known?.include && !unreadable ? 'notListed' : 'present');
}

async function checkDkim(
  domain: string,
  known: ProviderRecords | undefined,
  lookup: LookupText,
): Promise<(typeof DKIM_STATES)[number]> {
  const found = await Promise.all(
    (known?.selectors ?? []).map((selector) => lookup(`${selector}._domainkey.${domain}`)),
  );
  // An empty "p=" is a key that has been taken back.
  const texts = found.flatMap((records) => records ?? []);
  if (texts.some((text) => /(^|;)\s*p\s*=\s*[a-z0-9+/]/i.test(text))) return 'ok';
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
    if (found.length === 1) return 'ok';
  }
  return 'missing';
}
