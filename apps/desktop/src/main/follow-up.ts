import { AppError, normaliseEmail } from '@postloom/core';
import type { SendRecipient, SendRecord } from '@postloom/db';
import { splitAddresses, type ColumnMapping, type RecipientTable } from '@postloom/recipients';
import { notReachedAddresses } from './report';

/** What is shown of someone's row besides their address, to tell people apart. */
const DETAILS_SHOWN = 2;
const DETAIL_LENGTH = 60;

/** Who one row's email goes to. */
export interface Route {
  to: string[];
  cc: string[];
  bcc: string[];
}

/** What `createSend` keeps about a send's list; sends from older versions lack `copies`. */
interface KeptMapping {
  columns?: Partial<ColumnMapping>;
  copies?: { cc: string[]; bcc: string[] };
}

/**
 * The people who got a send's email, as a list to write to again: their
 * details as they were then, and only the addresses the email reached.
 * Left out: anyone it failed for, and anyone it may or may not have reached.
 */
export function followUpList(send: SendRecord, people: SendRecipient[]) {
  const { columns = {}, copies } = (send.mapping ?? {}) as KeptMapping;

  const reached = people.flatMap((person) => {
    if (person.status !== 'sent') return [];
    const missed = new Set(notReachedAddresses(person));
    const got = (address: string) => !missed.has(address);
    const to = person.to.filter(got);
    if (to.length === 0) return [];
    // Not the copies the sender always adds: those are worked out afresh when sending.
    const listed = (column: string | null | undefined, sent: string[], added: string[] = []) => {
      const typed = splitAddresses(column ? (person.values[column] ?? '') : '').valid;
      return sent.filter(
        (address) => got(address) && (typed.includes(address) || !added.includes(address)),
      );
    };
    const route: Route = {
      to,
      cc: listed(columns.cc, person.cc, copies?.cc),
      bcc: listed(columns.bcc, person.bcc, copies?.bcc),
    };
    return [{ rowNo: person.rowNo, route, values: new Map(Object.entries(person.values)) }];
  });
  if (reached.length === 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.followUpNobody' });
  }

  const headers = [...new Set(reached.flatMap((person) => [...person.values.keys()]))];
  const table: RecipientTable = {
    headers,
    rows: reached.map(({ rowNo, values }) => ({
      rowNo,
      cells: headers.map((header) => values.get(header) ?? ''),
    })),
  };

  // One entry for each address, however many rows it is on: a person replies once.
  const details = new Map<string, string>();
  const addressColumns = [columns.to, columns.cc, columns.bcc];
  for (const { route, values } of reached) {
    for (const address of route.to) {
      if (details.has(address)) continue;
      const telling = headers
        .filter((header) => !addressColumns.includes(header))
        .map((header) => (values.get(header) ?? '').trim())
        .filter((value) => value !== '' && value !== address);
      details.set(
        address,
        [...new Set(telling)]
          .slice(0, DETAILS_SHOWN)
          .map((value) => value.slice(0, DETAIL_LENGTH))
          .join(' · '),
      );
    }
  }

  // Kept for a follow-up to this follow-up. Everyone here was sent to, so there is
  // no "Send?" column to go by; and files aren't sent again.
  const mapping: ColumnMapping = {
    to: columns.to ?? 'Email',
    cc: columns.cc ?? null,
    bcc: columns.bcc ?? null,
    enabled: null,
    attachments: null,
  };
  return {
    table,
    mapping,
    /** Who each row goes to, apart from its details: a detail can have an address column's name. */
    routes: new Map(reached.map(({ rowNo, route }) => [rowNo, route])),
    people: [...details].map(([to, about]) => ({ to, details: about })),
  };
}

/**
 * Takes people out of an email, wherever they are on it. With nobody left to
 * write to, `out` is true and the row stays as it was, for the report.
 */
export function withoutPeople<T extends Route>(
  recipient: T,
  leaveOut: ReadonlySet<string>,
): { recipient: T; out: boolean } {
  const keep = (addresses: string[]) =>
    addresses.filter((address) => !leaveOut.has(normaliseEmail(address)));
  const to = keep(recipient.to);
  if (to.length === 0 && recipient.to.length > 0) return { recipient, out: true };
  return {
    recipient: { ...recipient, to, cc: keep(recipient.cc), bcc: keep(recipient.bcc) },
    out: false,
  };
}
