import type { Repositories } from '@postloom/db';
import type { SecretVault } from './secrets';

/** Where the version last checked is kept. */
export const CHECKED_VERSION_KEY = 'savedPasswordsCheckedFor';

export type SavedPasswordCheck = 'notNeeded' | 'ok' | 'held';

/**
 * A new version can lose access to the saved passwords: on macOS the Keychain
 * asks once more after every update, because the app's signature changed
 * (ADR 0009 §9, decision D10). A scheduled send would meet that question at
 * its time with nobody there.
 *
 * So the first time a new version starts with something scheduled, one saved
 * password is read while the person is at the computer (they just opened
 * Postloom or signed in). If that fails, nothing scheduled starts by itself:
 * every schedule is set to ask first, and a notification says why.
 */
export async function checkSavedPasswords(deps: {
  repos: Repositories;
  vault: SecretVault;
  version: string;
  now: () => Date;
  notify?: ((title: string, body: string) => void) | undefined;
}): Promise<SavedPasswordCheck> {
  const { repos, vault, version } = deps;
  if ((await repos.settings.get<string | null>(CHECKED_VERSION_KEY, null)) === version) {
    return 'notNeeded';
  }
  const waiting = (await repos.sends.scheduled()).filter((send) => send.missedAt === null);
  // Nothing would start by itself: the next send is started by a person, who sees any question.
  if (waiting.length === 0) return 'notNeeded';

  let secret: Uint8Array | null = null;
  for (const account of await repos.accounts.list()) {
    secret = await repos.accounts.getSecret(account.id);
    if (secret) break;
  }
  if (secret) {
    try {
      vault.decrypt(secret);
    } catch {
      await repos.sends.markAllMissed(deps.now().toISOString());
      deps.notify?.(
        'Scheduled sends are on hold',
        "After the update, Postloom couldn't read your saved passwords, so nothing scheduled starts by itself. Open Postloom to choose what to do.",
      );
      // Not recorded: the check runs again at the next start.
      return 'held';
    }
  }
  await repos.settings.set(CHECKED_VERSION_KEY, version);
  return 'ok';
}
