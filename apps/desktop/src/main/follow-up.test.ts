import type { SendRecipient, SendRecord } from '@postloom/db';
import { expect, it } from 'vitest';
import { followUpList } from './follow-up';

const send = (columns: object, kept: object = {}) =>
  ({ mapping: { sheet: 'S', columns, fields: {}, ...kept } }) as unknown as SendRecord;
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
const again = (people: SendRecipient[], kept: object = {}) =>
  Object.fromEntries(followUpList(send(COLUMNS, kept), people).routes);

it('lists only people the email was sent to, with their own row and details', () => {
  const list = followUpList(send(COLUMNS), [
    person(2, ['a@x.test']),
    person(3, ['b@x.test'], { status: 'failed' }),
    person(4, ['c@x.test'], { status: 'uncertain' }),
    person(5, ['d@x.test'], { status: 'skipped' }),
    person(6, ['e@x.test'], { status: 'pending' }),
  ]);
  expect(list.people).toEqual([{ to: 'a@x.test', details: 'N2' }]);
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
  ).toEqual({
    2: { to: ['a@x.test'], cc: [], bcc: [] },
    4: { to: ['b@x.test'], cc: [], bcc: [] },
  });
});

it('keeps copies from the list, not the ones the sender adds', () => {
  const people = [
    person(2, ['a@x.test'], {
      cc: ['listed@x.test', 'both@x.test', 'boss@x.test'],
      bcc: ['records@x.test'],
      values: { Mail: 'a@x.test', Copy: 'listed@x.test; both@x.test' },
    }),
    // A template detail called "Copy" took the column's place: its copy is still the list's.
    person(3, ['b@x.test'], { cc: ['listed@x.test'], values: { Copy: 'Cost centre 4' } }),
  ];
  const copies = { cc: ['boss@x.test', 'both@x.test'], bcc: ['records@x.test'] };
  expect(again(people, { copies })).toEqual({
    2: { to: ['a@x.test'], cc: ['listed@x.test', 'both@x.test'], bcc: [] },
    3: { to: ['b@x.test'], cc: ['listed@x.test'], bcc: [] },
  });
});

it('leaves a detail named like the address column alone', () => {
  const list = followUpList(send(COLUMNS), [
    person(2, ['a@x.test'], { values: { Mail: 'billing@x.test' } }),
  ]);
  expect(list.routes.get(2)?.to).toEqual(['a@x.test']);
  expect(list.table).toEqual({
    headers: ['Mail'],
    rows: [{ rowNo: 2, cells: ['billing@x.test'] }],
  });
});

it('lists each address once, also from shared rows', () => {
  const { people } = followUpList(send(COLUMNS), [
    person(2, ['a@x.test']),
    person(3, ['b@x.test', 'a@x.test']),
    person(7, ['a@x.test']),
  ]);
  expect(people.map((one) => one.to)).toEqual(['a@x.test', 'b@x.test']);
});

it('says so when nobody got it', () => {
  expect(() =>
    followUpList(send(COLUMNS), [person(2, ['a@x.test'], { status: 'failed' })]),
  ).toThrow(expect.objectContaining({ messageKey: 'errors.followUpNobody' }) as Error);
});
