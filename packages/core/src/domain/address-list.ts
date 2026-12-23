import { isPlausibleEmail, normaliseEmail } from './email-address';

/** What a pasted list of addresses held. */
export interface ParsedAddressList {
  /** Addresses that look right, lower-cased, each once, in the order typed. */
  valid: string[];
  /** Pieces that aren't addresses, as typed, each once. */
  invalid: string[];
}

/** An address in angle brackets, as in `Asha Kapoor <asha@example.com>`. */
const BRACKETED = /<([^<>\n]*)>/g;
/** A quoted name such as `"Kapoor, Asha"` (which may hold a comma). */
const QUOTED = /"([^"\n]*)"/g;
const WORD = /[^\s,;]+/g;
/** Quotes and brackets people (and email programs) wrap addresses in. */
const WRAPS_BEFORE = /[\s"'([{]/;
const WRAPS_AFTER = /[\s"')\]}]/;

/** Without what it is wrapped in. Walks in from each end once, so a long run of brackets is no slower. */
function unwrap(piece: string): string {
  let start = 0;
  let end = piece.length;
  while (start < end && WRAPS_BEFORE.test(piece.charAt(start))) start += 1;
  while (end > start && WRAPS_AFTER.test(piece.charAt(end - 1))) end -= 1;
  return piece.slice(start, end);
}

const clean = (piece: string) => unwrap(piece).replace(/^mailto:/i, '');

/**
 * Reads addresses typed or pasted in one go: separated by commas, semicolons,
 * spaces or new lines, plain (`asha@example.com`) or the way email programs
 * copy them (`Asha Kapoor <asha@example.com>`, `"Kapoor, Asha" <…>`).
 * Names are dropped; anything else that isn't an address is reported back.
 * Takes time in proportion to the text, however it is laid out.
 */
export function parseAddressList(text: string): ParsedAddressList {
  const valid = new Set<string>();
  const invalid = new Set<string>();
  const take = (piece: string, keepInvalid = true) => {
    const address = clean(piece);
    if (!address) return;
    if (isPlausibleEmail(address)) valid.add(normaliseEmail(address));
    else if (keepInvalid) invalid.add(address);
  };
  /** The text between two bracketed addresses: plain addresses, then perhaps a name. */
  const between = (gap: string, beforeBracket: boolean) => {
    // A quoted name is dropped whole; a quoted address is kept.
    const plain = gap.replace(QUOTED, (_, inside: string) =>
      inside.includes('@') ? ` ${inside} ` : ' ',
    );
    const nameStart = beforeBracket
      ? Math.max(plain.lastIndexOf(','), plain.lastIndexOf(';'), plain.lastIndexOf('\n')) + 1
      : plain.length;
    for (const word of plain.slice(0, nameStart).match(WORD) ?? []) take(word);
    // Words straight before the brackets are the person's name, unless they're
    // addresses themselves (a list separated only by spaces).
    for (const word of plain.slice(nameStart).match(WORD) ?? []) take(word, false);
  };

  let at = 0;
  for (const match of text.matchAll(BRACKETED)) {
    between(text.slice(at, match.index), true);
    // Empty brackets still count as something that wasn't an address.
    if (clean(match[1] ?? '')) take(match[1] ?? '');
    else invalid.add(match[0]);
    at = match.index + match[0].length;
  }
  between(text.slice(at), false);
  return { valid: [...valid], invalid: [...invalid] };
}
