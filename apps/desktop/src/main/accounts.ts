import {
  AppError,
  limitNeedsConfirmation,
  PROVIDER_PRESETS,
  serverSignInName,
  storedSignInName,
  type EmailAccount,
  type SenderProfile,
  normaliseEmail,
  checkDomain,
} from '@postloom/core';
import type { EmailAccountInfo, SenderInfo } from '@postloom/contracts';
import type { Repositories } from '@postloom/db';
import {
  signatureFromStored,
  signatureToStored,
  writeDocumentToMjml,
  type WriteDocument,
} from '@postloom/editor';
import { splitAddresses } from '@postloom/recipients';
import {
  compileMjml,
  sendEmail,
  verifySmtpAccount,
  type RenewAccessToken,
  type SmtpAccountConfig,
} from '@postloom/email';
import { saveSenderBrand, senderBrand } from './brand';
import {
  accountDailyLimit,
  confirmLimit,
  forgetLimitConfirmation,
  limitConfirmed,
  sendTest,
} from './limits';
import { appSendingDefaults } from './preferences';
import type { IpcHandlers } from './ipc-router';
import { withTextLookup } from './dns';
import {
  signIn as browserSignIn,
  type OAuthClient,
  type OAuthProvider,
  type SignedIn,
} from './oauth';
import type { AccountTokens } from './oauth-tokens';
import type { SecretVault } from './secrets';

export interface AccountDeps {
  repos: Repositories;
  vault: SecretVault;
  /** Extra trusted CA for local test mail servers (development/tests only). */
  extraCa?: string | undefined;
  smtp?: {
    verify: typeof verifySmtpAccount;
    send: typeof sendEmail;
  };
  /** Google and Microsoft sign-in; without it only passwords are offered. */
  tokens?: AccountTokens | undefined;
  oauth?: OAuthDeps | undefined;
  /** Tests only: the DNS server to ask instead of the computer's own. */
  dnsServer?: string | undefined;
}

type AccountHandlers = Pick<
  IpcHandlers,
  | 'app:getSecurity'
  | 'accounts:list'
  | 'accounts:create'
  | 'accounts:update'
  | 'accounts:delete'
  | 'accounts:testConnection'
  | 'accounts:signIn'
  | 'accounts:signInCancel'
  | 'accounts:signInProviders'
  | 'accounts:test'
  | 'accounts:sendTestEmail'
  | 'senders:list'
  | 'senders:create'
  | 'senders:update'
  | 'senders:delete'
  | 'senders:setBrand'
  | 'senders:checkDomain'
>;

export interface OAuthDeps {
  /** Signs in in the browser (tests replace it). */
  signIn?: (client: OAuthClient, signal: AbortSignal) => Promise<SignedIn>;
  openBrowser: (url: string) => Promise<void>;
  /** Tests only: a fake Gmail API and Graph, and a local SMTP server standing in for Microsoft's. */
  gmailApiBase?: string | undefined;
  graphApiBase?: string | undefined;
  microsoftSmtp?: { host: string; port: number } | undefined;
}

/** Where each sign-in's accounts send from. */
function oauthConnection(provider: OAuthProvider, oauth: OAuthDeps | undefined) {
  if (provider === 'google') {
    const preset = PROVIDER_PRESETS.gmail;
    return {
      provider: 'gmail' as const,
      host: preset.host,
      port: preset.port,
      security: preset.security,
    };
  }
  const preset = PROVIDER_PRESETS.outlook;
  return {
    provider: 'outlook' as const,
    host: oauth?.microsoftSmtp?.host ?? preset.host,
    port: oauth?.microsoftSmtp?.port ?? preset.port,
    security: preset.security,
  };
}

const SENDS_VIA = { google: 'gmail-api', microsoft: 'graph' } as const;

/** Fresh sign-in tokens for one account, for the sends that need another kind part-way. */
export const renewFor = (
  account: EmailAccount,
  tokens: AccountTokens | undefined,
): RenewAccessToken | undefined =>
  tokens && account.auth !== 'password'
    ? (renew, service) => tokens.accessToken(account, renew, service)
    : undefined;

/**
 * How to reach an account's email server, with its password or a fresh
 * sign-in token. Secrets are decrypted just in time and never leave the
 * app's own processes.
 */
export async function loadSmtpConfig(
  account: EmailAccount,
  {
    repos,
    vault,
    extraCa,
    tokens,
    oauth,
  }: Pick<AccountDeps, 'repos' | 'vault' | 'extraCa' | 'tokens' | 'oauth'>,
): Promise<SmtpAccountConfig> {
  if (account.auth !== 'password') {
    if (!tokens) {
      throw new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.signInUnavailable' });
    }
    return {
      host: account.host,
      port: account.port,
      security: account.security,
      username: account.username,
      password: '',
      oauth: await tokens.accessToken(account),
      via: SENDS_VIA[account.auth],
      gmailApiBase: oauth?.gmailApiBase,
      graphApiBase: oauth?.graphApiBase,
      extraCa,
    };
  }
  const cipher = await repos.accounts.getSecret(account.id);
  if (!cipher) {
    throw new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.passwordMissing' });
  }
  // The account may have been changed or signed in to since it was read: what is
  // saved now must never go to where it used to connect.
  const current = await repos.accounts.get(account.id);
  if (current.auth !== 'password' || current.host !== account.host) {
    throw new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.accountChangedMeanwhile' });
  }
  const password = vault.decrypt(cipher);
  return {
    host: account.host,
    port: account.port,
    security: account.security,
    // Where the key is also the sign-in name it is taken from the keychain, never from the saved name.
    username: serverSignInName(account.provider, account.username, password),
    password,
    extraCa,
  };
}

const CONNECTION_FIELDS = ['host', 'port', 'security', 'username'] as const;

const TEST_EMAIL: WriteDocument = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'It works!' }] },
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'This is a test email from Postloom. If you can read it, your email account is connected and ready to send.',
        },
      ],
    },
  ],
};

export function createAccountHandlers({
  repos,
  vault,
  extraCa,
  smtp = { verify: verifySmtpAccount, send: sendEmail },
  tokens,
  oauth,
  dnsServer,
}: AccountDeps): AccountHandlers {
  const senderCounts = async () => {
    const counts = new Map<string, number>();
    for (const sender of await repos.senders.list()) {
      counts.set(sender.emailAccountId, (counts.get(sender.emailAccountId) ?? 0) + 1);
    }
    return counts;
  };

  const toAccountInfo = async (
    account: EmailAccount,
    senderCount: number,
  ): Promise<EmailAccountInfo> => ({
    id: account.id,
    name: account.name,
    provider: account.provider,
    host: account.host,
    port: account.port,
    security: account.security,
    username: account.username,
    address: account.address,
    auth: account.auth,
    hasPassword: account.hasSecret,
    dailyLimit: account.dailyLimit,
    delayMs: account.delayMs,
    lastTestedAt: account.lastTestedAt,
    lastTestOk: account.lastTestOk,
    senderCount,
    limitAboveProviderConfirmed: await limitConfirmed(repos, account),
  });

  const accountInfo = async (id: string) => {
    const account = await repos.accounts.get(id);
    return toAccountInfo(account, (await senderCounts()).get(id) ?? 0);
  };

  const savedConfig = (account: EmailAccount) =>
    loadSmtpConfig(account, { repos, vault, extraCa, tokens, oauth });
  let signingIn: AbortController | undefined;

  const toSenderInfo = async (
    sender: SenderProfile,
    accounts: Map<string, EmailAccount>,
  ): Promise<SenderInfo> => {
    const account = accounts.get(sender.emailAccountId);
    const defaults = await appSendingDefaults(repos);
    const delay =
      sender.delayMs !== null
        ? { value: sender.delayMs, source: 'sender' as const }
        : account?.delayMs !== null && account?.delayMs !== undefined
          ? { value: account.delayMs, source: 'account' as const }
          : { value: defaults.delayMs, source: 'app' as const };
    const dailyLimit = account
      ? await accountDailyLimit(repos, account)
      : { value: defaults.dailyLimit, source: 'app' as const };
    return {
      id: sender.id,
      name: sender.name,
      emailAccountId: sender.emailAccountId,
      fromName: sender.fromName,
      fromAddress: sender.fromAddress,
      replyTo: sender.replyTo,
      ...senderCopies(sender),
      delayMs: sender.delayMs,
      signature: signatureFromStored(sender.signature),
      templateCount: await repos.senders.templateCount(sender.id),
      brand: await senderBrand(repos, sender),
      effective: { delayMs: delay, dailyLimit },
    };
  };

  const senderInfo = async (id: string) => {
    const accounts = new Map((await repos.accounts.list()).map((a) => [a.id, a]));
    return toSenderInfo(await repos.senders.get(id), accounts);
  };

  return {
    'app:getSecurity': () => Promise.resolve({ secretProtection: vault.protection() }),

    'accounts:list': async () => {
      const counts = await senderCounts();
      return Promise.all(
        (await repos.accounts.list()).map((a) => toAccountInfo(a, counts.get(a.id) ?? 0)),
      );
    },

    // Saving checks the sign-in first, here in the main process: a password
    // that doesn't work is never stored.
    'accounts:create': async ({ password, dailyLimit, delayMs, ...input }) => {
      const { host, port, security, provider } = input;
      // Decided here, not by the form: a key that is also the sign-in name is never saved as one.
      const username = storedSignInName(provider, input.username);
      await smtp.verify({
        host,
        port,
        security,
        username: serverSignInName(provider, username, password),
        password,
        extraCa,
      });
      const secret = vault.encrypt(password);
      const account = await repos.accounts.create(
        { ...input, username, dailyLimit: dailyLimit ?? null, delayMs: delayMs ?? null },
        secret,
      );
      await repos.accounts.recordTest(account.id, true);
      return accountInfo(account.id);
    },

    // Editing: only what was given changes. Anything that affects signing in is
    // checked against the server before it is saved.
    'accounts:update': async ({
      id,
      password,
      confirmLimitAboveProvider,
      updateSenderAddresses,
      ...rest
    }) => {
      const changes = definedOnly(rest);
      const current = await repos.accounts.get(id);
      const next = { ...current, ...changes };
      // As when connecting: whatever was sent, the saved sign-in name is never the key itself.
      next.username = storedSignInName(next.provider, next.username);
      if (changes.username !== undefined || next.username !== current.username) {
        changes.username = next.username;
      }
      const differs = (field: 'host' | 'port' | 'security' | 'username' | 'address') =>
        changes[field] !== undefined &&
        String(changes[field]).toLowerCase() !== String(current[field]).toLowerCase();
      const connectionChanged = password !== undefined || CONNECTION_FIELDS.some(differs);

      // A signed-in account's server and address come from Google or Microsoft.
      if (current.auth !== 'password' && (connectionChanged || differs('address'))) {
        throw new AppError({ code: 'FORBIDDEN', messageKey: 'errors.accountSignedInDetails' });
      }
      // A saved password or key is only ever sent to the server it was saved for.
      if (differs('host') && password === undefined) {
        throw new AppError({
          code: 'VALIDATION_FAILED',
          messageKey: 'errors.passwordNeededForNewServer',
        });
      }
      // More than the provider's figure needs the person's say-so, recorded here (ADR 0011).
      const presetLimit = PROVIDER_PRESETS[current.provider].dailyLimit;
      const aboveProvider =
        changes.dailyLimit !== undefined && limitNeedsConfirmation(changes.dailyLimit, presetLimit);
      if (
        aboveProvider &&
        !confirmLimitAboveProvider &&
        !(await limitConfirmed(repos, { id, dailyLimit: changes.dailyLimit ?? null }))
      ) {
        throw new AppError({
          code: 'VALIDATION_FAILED',
          messageKey: 'errors.limitNeedsConfirmation',
        });
      }

      if (connectionChanged) {
        const secret = password ?? (await savedConfig(current)).password;
        await smtp.verify({
          host: next.host,
          port: next.port,
          security: next.security,
          username: serverSignInName(next.provider, next.username, secret),
          password: secret,
          extraCa,
        });
      }
      // Encrypted first: if the keychain refuses, nothing changes, and the old
      // password never ends up saved for the new server.
      const newSecret = password === undefined ? undefined : vault.encrypt(password);
      // Checking with the server takes seconds. If the account was signed in or
      // moved meanwhile, saving would pair one server with the other's sign-in.
      if (!(await repos.accounts.updateIf(id, changes, newSecret, current))) {
        await repos.accounts.get(id); // Says so when it was deleted.
        throw new AppError({
          code: 'VALIDATION_FAILED',
          messageKey: 'errors.accountChangedMeanwhile',
        });
      }
      if (connectionChanged) await repos.accounts.recordTest(id, true);
      if (aboveProvider && confirmLimitAboveProvider && presetLimit !== null) {
        await confirmLimit(repos, id, changes.dailyLimit ?? 0, presetLimit);
      }
      if (updateSenderAddresses && differs('address')) {
        // Senders that sent from the account's old address follow it; others are left alone.
        const old = current.address.toLowerCase();
        for (const sender of await repos.senders.list()) {
          if (sender.emailAccountId === id && sender.fromAddress.toLowerCase() === old) {
            await repos.senders.update(sender.id, { fromAddress: next.address });
          }
        }
      }
      return accountInfo(id);
    },

    'accounts:delete': async ({ id }) => {
      await repos.accounts.delete(id);
      await forgetLimitConfirmation(repos, id);
      tokens?.forget(id);
      return { ok: true as const };
    },

    'accounts:signInProviders': () => Promise.resolve(tokens?.providers() ?? []),

    // Signs in in the browser, checks the account can send, then saves it.
    // Signing in again with the same address updates the saved account.
    'accounts:signIn': async ({ provider, accountId, name }) => {
      if (!tokens || !oauth) {
        throw new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.signInUnavailable' });
      }
      signingIn?.abort();
      const controller = new AbortController();
      signingIn = controller;
      let signedIn: SignedIn;
      try {
        signedIn = await (
          oauth.signIn ??
          ((client, signal) => browserSignIn(client, { openBrowser: oauth.openBrowser, signal }))
        )(tokens.client(provider), controller.signal);
      } finally {
        if (signingIn === controller) signingIn = undefined;
      }

      const existing = accountId
        ? await repos.accounts.get(accountId)
        : (await repos.accounts.list()).find(
            (account) => account.auth === provider && account.username === signedIn.email,
          );
      if (existing && existing.username !== signedIn.email) {
        throw new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.signInOtherAddress' });
      }
      const connection = oauthConnection(provider, oauth);
      const access = { accessToken: signedIn.accessToken, expiresAt: signedIn.expiresAt };
      // Microsoft: check it may send from a mailbox, so nothing is saved that can't.
      await smtp.verify({
        ...connection,
        username: signedIn.email,
        password: '',
        oauth: access,
        via: SENDS_VIA[provider],
        graphApiBase: oauth.graphApiBase,
        extraCa,
      });
      // Encrypted first, and saved together with the connection it belongs to.
      const secret = vault.encrypt(signedIn.refreshToken);
      const account = existing
        ? await repos.accounts.update(
            existing.id,
            { ...connection, auth: provider, address: signedIn.email },
            secret,
          )
        : await repos.accounts.create(
            {
              ...connection,
              auth: provider,
              name: name?.trim() || signedIn.email,
              username: signedIn.email,
              address: signedIn.email,
              dailyLimit: null,
              delayMs: null,
            },
            secret,
          );
      tokens.remember(account.id, access);
      await repos.accounts.recordTest(account.id, true);
      return accountInfo(account.id);
    },

    'accounts:signInCancel': () => {
      signingIn?.abort();
      signingIn = undefined;
      return Promise.resolve({ ok: true as const });
    },

    'accounts:testConnection': async (connection) => {
      await smtp.verify({ ...connection, extraCa });
      return { ok: true as const };
    },

    'accounts:test': async ({ id }) => {
      const account = await repos.accounts.get(id);
      try {
        // A signed-in account checks with its provider that access is still allowed.
        if (account.auth !== 'password') await tokens?.accessToken(account, true);
        await smtp.verify(await savedConfig(account));
        await repos.accounts.recordTest(id, true);
      } catch (error) {
        await repos.accounts.recordTest(id, false);
        throw error;
      }
      return accountInfo(id);
    },

    'accounts:sendTestEmail': async ({ id, to }) => {
      const account = await repos.accounts.get(id);
      // The account's own address: its sign-in name may be a word like "apikey".
      const recipient = to ?? account.address;
      const { html, text } = await compileMjml(writeDocumentToMjml(TEST_EMAIL));
      await sendTest(repos, account, async () =>
        smtp.send(await savedConfig(account), {
          from: { name: 'Postloom', address: account.address },
          to: [recipient],
          subject: 'Postloom test email',
          html,
          text,
        }),
      );
      await repos.accounts.recordTest(id, true);
      return { sentTo: recipient };
    },

    'senders:list': async () => {
      const accounts = new Map((await repos.accounts.list()).map((a) => [a.id, a]));
      return Promise.all((await repos.senders.list()).map((s) => toSenderInfo(s, accounts)));
    },

    'senders:create': async (input) => {
      const sender = await repos.senders.create({
        name: input.name,
        emailAccountId: input.emailAccountId,
        fromName: input.fromName,
        fromAddress: input.fromAddress,
        replyTo: input.replyTo ?? null,
        defaultCc: copiesToStored(input.defaultCc),
        defaultBcc: copiesToStored(input.defaultBcc),
        brandKitId: null,
        delayMs: input.delayMs ?? null,
        signature: signatureToStored(input.signature),
      });
      return senderInfo(sender.id);
    },

    'senders:update': async ({ id, signature, defaultCc, defaultBcc, ...changes }) => {
      await repos.senders.update(id, {
        ...definedOnly(changes),
        ...(defaultCc !== undefined && { defaultCc: copiesToStored(defaultCc) }),
        ...(defaultBcc !== undefined && { defaultBcc: copiesToStored(defaultBcc) }),
        // An empty signature is no signature.
        ...(signature !== undefined && { signature: signatureToStored(signature) }),
      });
      return senderInfo(id);
    },

    'senders:setBrand': async ({ id, brand }) => {
      await saveSenderBrand(repos, await repos.senders.get(id), brand);
      return senderInfo(id);
    },

    'senders:checkDomain': async ({ id }) => {
      const { fromAddress, emailAccountId } = await repos.senders.get(id);
      const { provider, host } = await repos.accounts.get(emailAccountId);
      return withTextLookup(
        (lookup) => checkDomain({ fromAddress, provider, host }, lookup),
        dnsServer,
      );
    },

    'senders:delete': async ({ id }) => {
      await repos.senders.delete(id);
      return { ok: true as const };
    },
  };
}

/** The people a sender always copies in, kept as one line of text each for Cc and Bcc. */
export function senderCopies(sender: Pick<SenderProfile, 'defaultCc' | 'defaultBcc'>) {
  return {
    defaultCc: splitAddresses(sender.defaultCc ?? '').valid,
    defaultBcc: splitAddresses(sender.defaultBcc ?? '').valid,
  };
}

const copiesToStored = (addresses: string[] = []): string | null =>
  [...new Set(addresses.map(normaliseEmail))].join(', ') || null;

type DefinedOnly<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

/** Drops fields that weren't given, so an update only changes what the person edited. */
function definedOnly<T extends object>(changes: T): DefinedOnly<T> {
  return Object.fromEntries(
    Object.entries(changes).filter(([, value]) => value !== undefined),
  ) as DefinedOnly<T>;
}
