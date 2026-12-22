import { AppError, isPlausibleEmail, parseAddressList } from '@postloom/core';
import { MAX_NOT_VALID_SHOWN } from '@postloom/contracts';
import type { Repositories } from '@postloom/db';
import type { IpcHandlers } from './ipc-router';

type DoNotEmailHandlers = Pick<
  IpcHandlers,
  'suppression:list' | 'suppression:add' | 'suppression:remove'
>;

/**
 * The "Do not email" list: addresses Postloom never sends to. The screen
 * reads it a page at a time; adding takes text as typed or pasted and says
 * how much of it was new, there already, or not an address.
 *
 * The addresses are personal data: nothing here logs them, and errors carry
 * no address.
 */
export function createDoNotEmailHandlers({ repos }: { repos: Repositories }): DoNotEmailHandlers {
  return {
    'suppression:list': async ({ search, offset, limit }) => {
      const page = await repos.suppression.page({ search, offset, limit });
      return { ...page, total: await repos.suppression.count() };
    },

    'suppression:add': async ({ text, reason }) => {
      const { valid, invalid } = parseAddressList(text);
      const added = await repos.suppression.addMany(valid, reason ?? '');
      return {
        added,
        alreadyThere: valid.length - added,
        notValid: invalid.length,
        notValidShown: invalid.slice(0, MAX_NOT_VALID_SHOWN).map((piece) => piece.slice(0, 100)),
      };
    },

    'suppression:remove': async ({ email }) => {
      await repos.suppression.remove(email);
      return { ok: true as const };
    },
  };
}

/**
 * For the few emails sent outside a send (test emails): refuses an address
 * on the "Do not email" list, so the promise holds everywhere.
 */
export async function assertNotOnDoNotEmailList(
  repos: Repositories,
  address: string,
): Promise<void> {
  if (await repos.suppression.has(address)) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.onDoNotEmailList' });
  }
}

/**
 * What the "Don't email again" button needs for one row of a send: the
 * addresses that could be added (as typed for a left-out row, so only real
 * ones) and whether they're all on the list already.
 */
export async function doNotEmailState(
  repos: Repositories,
  rows: { to: string[] }[],
): Promise<{ addresses: string[]; onDoNotEmailList: boolean }[]> {
  const valid = rows.map((row) => row.to.filter(isPlausibleEmail));
  const listed = await repos.suppression.among(valid.flat());
  return valid.map((addresses) => ({
    addresses,
    onDoNotEmailList:
      addresses.length > 0 && addresses.every((address) => listed.has(address.toLowerCase())),
  }));
}
