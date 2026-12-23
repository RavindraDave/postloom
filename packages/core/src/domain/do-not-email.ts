export interface EmailAddresses {
  to: string[];
  cc?: string[] | undefined;
  bcc?: string[] | undefined;
}

export interface DoNotEmailOutcome {
  /**
   * Who the email still goes to, or null when nobody is left in "To": then
   * the whole email is left out.
   */
  send: { to: string[]; cc: string[]; bcc: string[] } | null;
  /** Addresses taken off because they're on the list (each once, as written). */
  removed: string[];
}

/**
 * The one rule for the "Do not email" list, used both when checking a list
 * before sending and by the sending engine just before each email:
 * an address on the list is taken off the email wherever it appears (To, Cc
 * or Bcc); if that leaves nobody in "To", the email isn't sent at all.
 * `listed` holds lower-case addresses; capitals and spaces around an address
 * don't matter.
 */
export function applyDoNotEmail(
  { to, cc = [], bcc = [] }: EmailAddresses,
  listed: ReadonlySet<string>,
): DoNotEmailOutcome {
  if (listed.size === 0) return { send: to.length ? { to, cc, bcc } : null, removed: [] };
  const removed: string[] = [];
  const seen = new Set<string>();
  const allowed = (addresses: string[]) =>
    addresses.filter((address) => {
      const key = address.trim().toLowerCase();
      if (!listed.has(key)) return true;
      if (!seen.has(key)) {
        seen.add(key);
        removed.push(address.trim());
      }
      return false;
    });
  const kept = { to: allowed(to), cc: allowed(cc), bcc: allowed(bcc) };
  return { send: kept.to.length ? kept : null, removed };
}
