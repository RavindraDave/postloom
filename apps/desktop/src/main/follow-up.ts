import { AppError } from '@postloom/core';
import type { SendRecipient, SendRecord } from '@postloom/db';
import { splitAddresses, type ColumnMapping, type RecipientTable } from '@postloom/recipients';
import { notReachedAddresses } from './report';

/** What is shown of someone's row besides their address, to tell people apart. */
const DETAILS_SHOWN = 2;
const DETAIL_LENGTH = 60;

/** The address columns a send used (see `createSend`); a damaged entry counts as none. */
function columnsOf(send: SendRecord): Partial<Record<keyof ColumnMapping, unknown>> {
  const mapping = send.mapping as { columns?: unknown } | null;
  return typeof mapping?.columns === 'object' && mapping.columns !== null ? mapping.columns : {};
}

/**
 * The people who got a send's email, as a list to write to again: their
 * details as they were then, and only the addresses the email reached.
 * Left out: anyone it failed for, and anyone it may or may not have reached.
 */
export function followUpList(send: SendRecord, people: SendRecipient[]) {
  const used = columnsOf(send);
  const name = (key: keyof ColumnMapping, otherwise: string) => {
    const column = used[key];
    return typeof column === 'string' && column ? column : otherwise;
  };
  const to = name('to', 'Email');
  const cc = typeof used.cc === 'string' && used.cc ? used.cc : null;
  const bcc = typeof used.bcc === 'string' && used.bcc ? used.bcc : null;

  const reached = people.flatMap((person) => {
    if (person.status !== 'sent') return [];
    const missed = new Set(notReachedAddresses(person));
    const got = (address: string) => !missed.has(address);
    const main = person.to.filter(got);
    if (main.length === 0) return [];
    // Only copies from the list itself: the sender's own are added again when sending.
    const copies = (column: string | null, sent: string[]) => {
      const listed = new Set(column ? splitAddresses(person.values[column] ?? '').valid : []);
      return sent.filter((address) => got(address) && listed.has(address)).join('; ');
    };
    const values = {
      ...person.values,
      ...(cc && { [cc]: copies(cc, person.cc) }),
      ...(bcc && { [bcc]: copies(bcc, person.bcc) }),
      [to]: main.join('; '),
    };
    return [{ rowNo: person.rowNo, to: main.join('; '), values: new Map(Object.entries(values)) }];
  });

  const headers = [...new Set([to, ...reached.flatMap((person) => [...person.values.keys()])])];
  const table: RecipientTable = {
    headers,
    rows: reached.map(({ rowNo, values }) => ({
      rowNo,
      cells: headers.map((header) => values.get(header) ?? ''),
    })),
  };

  // Someone on two rows is one person to take out: they replied once.
  const byAddress = new Map<string, { rows: number[]; to: string; details: string }>();
  for (const person of reached) {
    const known = byAddress.get(person.to);
    if (known) {
      known.rows.push(person.rowNo);
      continue;
    }
    const details = headers
      .filter((header) => header !== to && header !== cc && header !== bcc)
      .map((header) => (person.values.get(header) ?? '').trim())
      .filter((value) => value !== '' && value !== person.to);
    byAddress.set(person.to, {
      rows: [person.rowNo],
      to: person.to,
      details: [...new Set(details)]
        .slice(0, DETAILS_SHOWN)
        .map((value) => value.slice(0, DETAIL_LENGTH))
        .join(' · '),
    });
  }

  if (reached.length === 0) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.followUpNobody' });
  }
  // Everyone left was sent to, so there is no "Send?" column to go by; files aren't sent again.
  const mapping: ColumnMapping = { to, cc, bcc, enabled: null, attachments: null };
  return { table, mapping, people: [...byAddress.values()] };
}
