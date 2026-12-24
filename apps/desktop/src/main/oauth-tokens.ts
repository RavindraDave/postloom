import { AppError, type EmailAccount } from '@postloom/core';
import type { Repositories } from '@postloom/db';
import type { TokenService } from '@postloom/email';
import { refreshTokens, type OAuthClient, type OAuthProvider, type OAuthTokens } from './oauth';
import type { SecretVault } from './secrets';

export interface AccessToken {
  accessToken: string;
  expiresAt: number;
}

/**
 * Access tokens for accounts that signed in with Google or Microsoft. The
 * refresh token is kept like a password (encrypted by the operating system);
 * access tokens live only in memory and are renewed a minute before they run
 * out, or at once when a provider refuses one.
 */
export interface AccountTokens {
  accessToken(account: EmailAccount, renew?: boolean, service?: TokenService): Promise<AccessToken>;
  /** Keeps the tokens from a sign-in (the refresh token is saved by the caller). */
  remember(accountId: string, tokens: AccessToken): void;
  forget(accountId: string): void;
  /** Providers this build can sign in with. */
  providers(): OAuthProvider[];
  client(provider: OAuthProvider): OAuthClient;
}

export function createAccountTokens({
  repos,
  vault,
  clients,
  now = Date.now,
}: {
  repos: Repositories;
  vault: SecretVault;
  clients: Partial<Record<OAuthProvider, OAuthClient>>;
  now?: () => number;
}): AccountTokens {
  const cache = new Map<string, AccessToken>();
  const renewing = new Map<string, Promise<AccessToken>>();
  /** Each account's latest renewal, whatever it was for: the next one needs its refresh token. */
  const latest = new Map<string, Promise<unknown>>();
  const keyFor = (accountId: string, service: TokenService) => `${service}:${accountId}`;

  const client = (provider: OAuthProvider): OAuthClient => {
    const found = clients[provider];
    if (!found) {
      throw new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.signInUnavailable' });
    }
    return found;
  };

  const renew = async (account: EmailAccount, service: TokenService): Promise<AccessToken> => {
    if (account.auth === 'password') {
      throw new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.signInExpired' });
    }
    const cipher = await repos.accounts.getSecret(account.id);
    if (!cipher) {
      throw new AppError({ code: 'EMAIL_AUTH_FAILED', messageKey: 'errors.signInExpired' });
    }
    const fresh: OAuthTokens = await refreshTokens(
      client(account.auth),
      vault.decrypt(cipher),
      now(),
      service,
    );
    // Microsoft hands out a new refresh token each time; the old one soon stops working.
    if (fresh.refreshToken) {
      await repos.accounts.setSecret(account.id, vault.encrypt(fresh.refreshToken));
    }
    const token = { accessToken: fresh.accessToken, expiresAt: fresh.expiresAt };
    cache.set(keyFor(account.id, service), token);
    return token;
  };

  return {
    async accessToken(account, force = false, service = 'api') {
      const key = keyFor(account.id, service);
      const cached = cache.get(key);
      if (!force && cached && cached.expiresAt - 60_000 > now()) return cached;
      // One renewal at a time per account, however many ask.
      const pending = renewing.get(key);
      if (pending) return pending;
      const before = latest.get(account.id) ?? Promise.resolve();
      const work = before
        .catch(() => undefined)
        .then(() => renew(account, service))
        .finally(() => {
          renewing.delete(key);
          if (latest.get(account.id) === work) latest.delete(account.id);
        });
      renewing.set(key, work);
      latest.set(account.id, work);
      return work;
    },
    remember(accountId, tokens) {
      // A new sign-in: tokens from the old one are not to be used again.
      cache.delete(keyFor(accountId, 'smtp'));
      cache.set(keyFor(accountId, 'api'), tokens);
    },
    forget(accountId) {
      cache.delete(keyFor(accountId, 'api'));
      cache.delete(keyFor(accountId, 'smtp'));
    },
    providers: () => (Object.keys(clients) as OAuthProvider[]).filter((key) => clients[key]),
    client,
  };
}
