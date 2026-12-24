import { describe, expect, it } from 'vitest';
import { applyDoNotEmail } from '@postloom/core';
import { checkRecipients, LEFT_OFF_SHOWN, type CheckInput } from './checks';
import { guessMapping, matchFields, reconcileMapping, reopenMapping } from './mapping';
import { buildRecipients, splitAddresses, splitPaths } from './recipients';
import { columnLetter, toRecipientTable } from './table';

describe('finding the header row', () => {
  it('skips title rows above the headers and empty rows below', () => {
    const table = toRecipientTable([
      ['September invoices'],
      [],
      ['Email', 'First Name', '', 'Name'],
      ['a@example.com', 'Asha', 'x', 'A'],
      ['', '', '', ''],
      ['b@example.com', 'Bo', '', 'B'],
    ]);
    expect(table.headers).toEqual(['Email', 'First Name', 'Column C', 'Name']);
    expect(table.rows.map((row) => row.rowNo)).toEqual([4, 6]);
  });

  it('names repeated headers so every column can be told apart', () => {
    expect(toRecipientTable([['Name', 'name', 'Name']]).headers).toEqual([
      'Name',
      'name (2)',
      'Name (3)',
    ]);
  });

  it('numbers columns like Excel', () => {
    expect([0, 25, 26, 27, 701].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ']);
  });
});

describe('matching columns', () => {
  it('finds the address columns from their names', () => {
    expect(guessMapping(['First Name', 'E-mail', 'CC', 'Send?', 'Attachment'])).toEqual({
      to: 'E-mail',
      cc: 'CC',
      bcc: null,
      enabled: 'Send?',
      attachments: 'Attachment',
    });
  });

  it('matches template details to columns, loosely, and remembers choices', () => {
    const headers = ['first_name', 'Invoice No', 'Total'];
    expect(matchFields(['First Name', 'Invoice No', 'Amount'], headers)).toEqual({
      'First Name': 'first_name',
      'Invoice No': 'Invoice No',
      Amount: null,
    });
    expect(matchFields(['Amount'], headers, { Amount: 'Total' })).toEqual({ Amount: 'Total' });
    expect(matchFields(['Amount'], headers, { Amount: 'Gone' })).toEqual({ Amount: null });
  });

  it('keeps a remembered mapping only where the columns still exist', () => {
    expect(reconcileMapping({ to: 'Mail', cc: 'Old CC' }, ['Mail', 'Email'])).toEqual({
      to: 'Mail',
      cc: null,
      bcc: null,
      enabled: null,
      attachments: null,
    });
  });
});

describe('attachment paths', () => {
  it('splits several paths in one cell, by ; or line, and drops quotes', () => {
    expect(splitPaths(' invoices/INV-1.pdf ; "C:\\Files\\terms, 2026.pdf"\nextra.png ')).toEqual([
      'invoices/INV-1.pdf',
      'C:\\Files\\terms, 2026.pdf',
      'extra.png',
    ]);
    expect(splitPaths('   ')).toEqual([]);
  });
});

describe('addresses', () => {
  it('splits several addresses in one cell and flags bad ones', () => {
    expect(splitAddresses(' A@Example.com; b@example.com , not-an-email ')).toEqual({
      valid: ['a@example.com', 'b@example.com'],
      invalid: ['not-an-email'],
    });
  });

  it('never accepts an address that could forge email headers', () => {
    expect(splitAddresses('a@example.com\nBcc: evil@example.com').invalid).toHaveLength(1);
    expect(splitAddresses('Evil <evil@example.com>').invalid).toHaveLength(1);
  });
});

const table = toRecipientTable([
  ['Email', 'First Name', 'Send?', 'Plan'],
  ['a@example.com', 'Asha', 'yes', 'Gold'],
  ['b@example.com', '', 'yes', ''],
  ['A@example.com', 'Asha again', 'yes', ''],
  ['c@example', 'Cy', 'yes', ''],
  ['', 'Nobody', 'yes', ''],
  ['d@example.com', 'Dee', 'no', ''],
  ['stop@example.com', 'Stop', 'yes', ''],
]);
const mapping = guessMapping(table.headers);
const recipients = buildRecipients(table, mapping, {
  'First Name': 'First Name',
  Name: 'First Name',
});

const input = (changes: Partial<CheckInput> = {}): CheckInput => ({
  recipients,
  fields: [{ name: 'First Name', hasFallback: false }],
  fieldMap: { 'First Name': 'First Name' },
  doNotEmail: new Set(['stop@example.com']),
  remainingToday: 450,
  skipRows: new Set(),
  sendDuplicatesOnce: true,
  ...changes,
});

describe('building people from rows', () => {
  it('fills details by template field name and by column name', () => {
    expect(recipients[0]).toMatchObject({
      rowNo: 2,
      to: ['a@example.com'],
      enabled: true,
      values: { Email: 'a@example.com', 'First Name': 'Asha', Name: 'Asha', Plan: 'Gold' },
      attachments: [],
    });
    expect(recipients.find((recipient) => recipient.rowNo === 7)?.enabled).toBe(false);
  });
});

describe('checking everyone before sending', () => {
  it('finds what must be fixed and what is worth a look', () => {
    const result = checkRecipients(input());
    expect(result.problems).toEqual([
      { id: 'noAddress', severity: 'mustFix', rows: [6] },
      { id: 'invalidAddress', severity: 'mustFix', rows: [5] },
      { id: 'emptyDetail', severity: 'worthALook', rows: [3], values: { field: 'First Name' } },
      { id: 'duplicate', severity: 'info', rows: [4] },
      { id: 'doNotEmail', severity: 'info', rows: [8] },
      { id: 'disabled', severity: 'info', rows: [7] },
    ]);
    expect(result.leftOut).toEqual([
      { rowNo: 4, reason: 'duplicate' },
      { rowNo: 7, reason: 'disabled' },
      { rowNo: 8, reason: 'doNotEmail' },
    ]);
  });

  describe('when only some of a row’s addresses are on the "Do not email" list', () => {
    const person = (rowNo: number, to: string[], cc: string[] = [], bcc: string[] = []) => ({
      rowNo,
      to,
      cc,
      bcc,
      enabled: true,
      values: { 'First Name': 'x' },
      invalidAddresses: [],
      attachments: [],
    });
    const listed = new Set(['stop@example.com', 'boss@example.com']);

    it('still sends, and says which addresses are left off each row', () => {
      const result = checkRecipients(
        input({
          doNotEmail: listed,
          recipients: [
            person(2, ['a@example.com', 'stop@example.com']),
            person(3, ['b@example.com'], ['boss@example.com'], ['stop@example.com']),
            person(4, ['c@example.com'], ['d@example.com']),
            person(5, ['stop@example.com'], ['e@example.com']),
            person(6, ['stop@example.com', 'boss@example.com']),
          ],
        }),
      );
      expect(result.problems).toEqual([
        { id: 'doNotEmail', severity: 'info', rows: [5, 6] },
        {
          id: 'doNotEmailSome',
          severity: 'worthALook',
          rows: [2, 3],
          leftOff: [
            { rowNo: 2, addresses: ['stop@example.com'] },
            { rowNo: 3, addresses: ['boss@example.com', 'stop@example.com'] },
          ],
        },
      ]);
      expect(result.toSend.map((recipient) => recipient.rowNo)).toEqual([2, 3, 4]);
      expect(result.leftOut).toEqual([
        { rowNo: 5, reason: 'doNotEmail' },
        { rowNo: 6, reason: 'doNotEmail' },
      ]);
    });

    it('doesn’t mention rows that are left out anyway', () => {
      const recipients = [
        person(2, ['a@example.com'], ['stop@example.com']),
        { ...person(3, ['b@example.com'], ['stop@example.com']), enabled: false },
        person(4, ['a@example.com'], ['stop@example.com']),
      ];
      const result = checkRecipients(
        input({ doNotEmail: listed, recipients, skipRows: new Set([2]) }),
      );
      // Row 2 was left out by hand, row 3 isn't marked to send; row 4 is all that's left.
      expect(result.problems.find((problem) => problem.id === 'doNotEmailSome')).toEqual({
        id: 'doNotEmailSome',
        severity: 'worthALook',
        rows: [4],
        leftOff: [{ rowNo: 4, addresses: ['stop@example.com'] }],
      });
    });

    it('counts every row but spells out only the first few', () => {
      const recipients = Array.from({ length: LEFT_OFF_SHOWN + 30 }, (_unused, index) =>
        person(index + 2, [`p${String(index)}@example.com`], ['stop@example.com']),
      );
      const problem = checkRecipients(input({ doNotEmail: listed, recipients })).problems.find(
        (found) => found.id === 'doNotEmailSome',
      );
      expect(problem?.rows).toHaveLength(LEFT_OFF_SHOWN + 30);
      expect(problem?.leftOff).toHaveLength(LEFT_OFF_SHOWN);
    });

    it('agrees with the rule the sending engine uses, for any mix of addresses', () => {
      const pool = ['a@example.com', 'b@example.com', 'stop@example.com', 'boss@example.com'];
      let seed = 3;
      const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
      const pick = (least: number) =>
        Array.from({ length: least + (next() % 3) }, () => pool[next() % pool.length] ?? '');
      const recipients = Array.from({ length: 300 }, (_unused, index) =>
        // Each row its own first address, so no row counts as a repeat of another.
        person(index + 2, [`row${String(index)}@example.com`, ...pick(0)], pick(0), pick(0)),
      ).concat(
        Array.from({ length: 100 }, (_unused, index) => person(index + 400, pick(1), pick(0))),
      );
      const result = checkRecipients(
        input({ doNotEmail: listed, recipients, sendDuplicatesOnce: false }),
      );
      const partly = result.problems.find((problem) => problem.id === 'doNotEmailSome');
      const whole = result.problems.find((problem) => problem.id === 'doNotEmail');
      for (const recipient of recipients) {
        const outcome = applyDoNotEmail(recipient, listed);
        expect(whole?.rows.includes(recipient.rowNo) ?? false).toBe(outcome.send === null);
        expect(partly?.rows.includes(recipient.rowNo) ?? false).toBe(
          outcome.send !== null && outcome.removed.length > 0,
        );
      }
    });
  });

  it('is ready once the bad rows are left out', () => {
    const result = checkRecipients(input({ skipRows: new Set([5, 6]) }));
    expect(result.problems.filter((problem) => problem.severity === 'mustFix')).toEqual([]);
    expect(result.toSend.map((recipient) => recipient.rowNo)).toEqual([2, 3]);
  });

  it('warns about the same person twice when sending to duplicates is chosen', () => {
    const result = checkRecipients(input({ sendDuplicatesOnce: false, skipRows: new Set([5, 6]) }));
    expect(result.problems).toContainEqual({ id: 'duplicate', severity: 'worthALook', rows: [4] });
    expect(result.toSend).toHaveLength(3);
  });

  it('needs every template detail to have a column', () => {
    const result = checkRecipients(
      input({ fields: [{ name: 'Amount', hasFallback: false }], fieldMap: { Amount: null } }),
    );
    expect(result.problems[0]).toEqual({
      id: 'missingColumn',
      severity: 'mustFix',
      rows: [],
      values: { field: 'Amount' },
    });
  });

  it('only mentions an unmatched detail that has an "if empty" text', () => {
    const result = checkRecipients(
      input({ fields: [{ name: 'Company', hasFallback: true }], fieldMap: { Company: null } }),
    );
    expect(result.problems[0]).toMatchObject({ id: 'missingColumn', severity: 'worthALook' });
  });

  it('does not worry about empty details that have an "if empty" text', () => {
    const result = checkRecipients(input({ fields: [{ name: 'First Name', hasFallback: true }] }));
    expect(result.problems.some((problem) => problem.id === 'emptyDetail')).toBe(false);
  });

  it('says when the list is longer than today allows, and how many days it takes', () => {
    const result = checkRecipients(input({ remainingToday: 1, skipRows: new Set([5, 6]) }));
    expect(result.problems).toContainEqual({
      id: 'overDailyLimit',
      // Worth a look, not a mistake: the send stops at the limit and carries on another day.
      severity: 'worthALook',
      rows: [3],
      values: { count: 2, remaining: 1, perDay: 1, days: 2 },
    });
    const roomier = checkRecipients(
      input({ remainingToday: 0, dailyLimit: 5, skipRows: new Set([5, 6]) }),
    );
    expect(roomier.problems.find((problem) => problem.id === 'overDailyLimit')).toMatchObject({
      rows: [2, 3],
      values: { count: 2, remaining: 0, perDay: 5, days: 2 },
    });
    expect(
      checkRecipients(input({ remainingToday: 2, skipRows: new Set([5, 6]) })).problems.some(
        (problem) => problem.id === 'overDailyLimit',
      ),
    ).toBe(false);
  });

  it('mentions very large sends', () => {
    const many = Array.from({ length: 2_001 }, (_, i) => ({
      ...recipients[0]!,
      rowNo: i + 2,
      to: [`p${String(i)}@example.com`],
    }));
    const result = checkRecipients(input({ recipients: many, remainingToday: 5_000 }));
    expect(result.problems).toContainEqual({
      id: 'largeSend',
      severity: 'worthALook',
      rows: [],
      values: { count: 2_001 },
    });
  });
});

describe('single-column lists', () => {
  it('uses the one-cell header', () => {
    const single = toRecipientTable([['Email'], ['a@example.com'], ['b@example.com']]);
    expect(single.headers).toEqual(['Email']);
    expect(single.rows).toHaveLength(2);
  });
});

describe('opening a saved list whose file may have changed', () => {
  const none = { to: 'Email', cc: null, bcc: null, enabled: null, attachments: null };
  const open = (saved: Partial<typeof none> | object, before: string[], now: string[]) =>
    reopenMapping({ ...none, ...saved }, before, now);

  it('keeps every choice when nothing it relied on changed', () => {
    const before = ['Email', 'Bcc', 'Send?'];
    expect(open({}, before, before)).toEqual({ mapping: none, changed: false });
    expect(open({}, before, ['Notes', ...before])).toEqual({ mapping: none, changed: false });
  });

  it('asks again rather than guess who gets the email', () => {
    const gone = { mapping: { ...none, to: null }, changed: true };
    expect(open({}, ['Email', 'Name'], ['E-mail', 'Name'])).toEqual(gone);
    // Which "Email" is which can't be told once anything has changed.
    expect(open({}, ['Email', 'Email (2)'], ['Email'])).toEqual(gone);
    expect(open({}, ['Email'], ['Email', 'email (2)'])).toEqual(gone);
    expect(open({}, ['Email', 'Email (2)'], ['Email', 'Email (2)', 'Notes'])).toEqual(gone);
    // Columns without a heading are named by their place.
    expect(open({ to: 'Column C' }, ['A', 'B', 'Column C'], ['A', 'Column B', 'Column C'])).toEqual(
      gone,
    );
  });

  it('keeps to who should be sent to, and says so', () => {
    const picked = { mapping: { ...none, enabled: 'Send?' }, changed: true };
    expect(open({}, ['Email'], ['Email', 'Send?'])).toEqual(picked);
    expect(open({ enabled: 'Include' }, ['Email', 'Include'], ['Email', 'Send?'])).toEqual(picked);
  });
});
