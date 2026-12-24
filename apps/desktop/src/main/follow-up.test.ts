import type { SendRecipient, SendRecord } from '@postloom/db';
import { buildRecipients } from '@postloom/recipients';
import { expect, it } from 'vitest';
import { followUpList } from './follow-up';

const send = (columns: object) =>
  ({ mapping: { sheet: 'S', columns, fields: {} } }) as unknown as SendRecord;
const person = (
  rowNo: number,
  to: string[],
  extra: Partial<SendRecipient> = {},
): SendRecipient => ({
  id: String(rowNo),
  sendId: 's',
  rowNo,
  to,
  cc: [],
  bcc: [],
  values: { Mail: to.join(';'), Name: `N${String(rowNo)}` },
  attachments: [],
  status: 'sent',
  attempts: 1,
  messageId: null,
  errorCode: null,
  updatedAt: '',
  ...extra,
});
const COLUMNS = { to: 'Mail', cc: 'Copy', bcc: null, enabled: 'Send?', attachments: 'File' };
const again = (people: SendRecipient[]) => {
  const { table, mapping } = followUpList(send(COLUMNS), people);
  return buildRecipients(table, mapping, {}).map(({ rowNo, to, cc, bcc }) => ({
    rowNo,
    to,
    cc,
    bcc,
  }));
};

it('lists only people the email was sent to, with their own row and details', () => {
  const list = followUpList(send(COLUMNS), [
    person(2, ['a@x.test']),
    person(3, ['b@x.test'], { status: 'failed' }),
    person(4, ['c@x.test'], { status: 'uncertain' }),
    person(5, ['d@x.test'], { status: 'skipped' }),
    person(6, ['e@x.test'], { status: 'pending' }),
  ]);
  expect(list.people).toEqual([{ rows: [2], to: 'a@x.test', details: 'N2' }]);
  expect(list.table.rows.map((row) => row.rowNo)).toEqual([2]);
  // Its "Send?" and file columns did their work the first time.
  expect(list.mapping).toMatchObject({ enabled: null, attachments: null });
});

it('leaves out addresses the first email did not reach', () => {
  expect(
    again([
      person(2, ['a@x.test', 'gone@x.test'], { errorCode: 'partly:2' }),
      // Only a copy went out: the person themselves never got it.
      person(3, ['gone@x.test'], {
        cc: ['boss@x.test'],
        values: { Mail: 'gone@x.test', Copy: 'boss@x.test' },
        errorCode: 'partly:1',
      }),
      person(4, ['b@x.test', 'no@x.test'], { errorCode: 'left:2' }),
    ]),
  ).toEqual([
    { rowNo: 2, to: ['a@x.test'], cc: [], bcc: [] },
    { rowNo: 4, to: ['b@x.test'], cc: [], bcc: [] },
  ]);
});

it('keeps copies from the list, not the ones the sender adds', () => {
  expect(
    again([
      person(2, ['a@x.test'], {
        cc: ['listed@x.test', 'boss@x.test'],
        bcc: ['records@x.test'],
        values: { Mail: 'a@x.test', Copy: 'listed@x.test' },
      }),
    ]),
  ).toEqual([{ rowNo: 2, to: ['a@x.test'], cc: ['listed@x.test'], bcc: [] }]);
});

it('goes by who was emailed, even if a detail has taken the place of the address column', () => {
  expect(again([person(2, ['a@x.test'], { values: { Mail: 'other@x.test' } })])).toMatchObject([
    { to: ['a@x.test'] },
  ]);
});

it('counts someone on two rows as one person', () => {
  const { people } = followUpList(send(COLUMNS), [
    person(2, ['a@x.test']),
    person(3, ['b@x.test']),
    person(7, ['a@x.test']),
  ]);
  expect(people.map((one) => one.rows)).toEqual([[2, 7], [3]]);
});

it('says so when nobody got it', () => {
  expect(() =>
    followUpList(send(COLUMNS), [person(2, ['a@x.test'], { status: 'failed' })]),
  ).toThrow(expect.objectContaining({ messageKey: 'errors.followUpNobody' }) as Error);
});
