import type { SendRecipient } from '@postloom/db';

/**
 * Makes one CSV cell safe: quoted when needed, and never read as a formula.
 * A cell starting with = + - @ (or a tab or carriage return) could run as a
 * formula when the report is opened in a spreadsheet ("CSV injection"), so
 * it gets a leading apostrophe.
 */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Tells Excel the file is UTF-8 (so accents and symbols like £ show correctly). */
const BYTE_ORDER_MARK = '\uFEFF';

export function toCsv(rows: string[][]): string {
  return `${BYTE_ORDER_MARK}${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

const STATUS_WORDS: Record<SendRecipient['status'], string> = {
  sent: 'Sent',
  failed: "Couldn't send",
  skipped: 'Left out',
  uncertain: 'May or may not have been sent',
  pending: 'Not sent yet',
  sending: 'Not sent yet',
};

const REASON_WORDS: Record<string, string> = {
  rejected: 'Their email provider refused it (the address may not exist)',
  policy: "Refused as spam or against the email provider's rules",
  mailboxFull: 'Their mailbox is full',
  noSuchPerson: "The address doesn't exist or can't receive email",
  sandbox: "The sending service is in test mode and hasn't confirmed this address",
  temporary: 'Their email provider kept saying "try later"',
  invalid: "The email couldn't be made (a line break in an address?)",
  template: "The email couldn't be made from the template",
  attachmentMissing: 'A file to attach had gone',
  attachmentBlocked: 'A file to attach was a private file',
  attachmentTooBig: 'The attachments were too big for one email',
  attachmentChanged: 'A file to attach was changed after the send was approved',
  attachmentMoved: 'A file to attach was replaced by a shortcut to another file',
  interrupted: 'Postloom closed while sending',
  uncertainSkipped: 'Skipped: may or may not have been sent',
  doNotEmail: 'On the "Do not email" list',
  skipped: 'Left out when sending',
  disabled: 'Not marked to send',
  duplicate: 'The same address as an earlier row',
};

/** A plain-words reason for a report, from the engine's short code (e.g. `rejected:550`). */
export function reasonWords(errorCode: string | null): string {
  if (!errorCode) return '';
  const [code = '', detail] = errorCode.split(':');
  const words = REASON_WORDS[code] ?? 'Could not be sent';
  return detail ? `${words} (${detail})` : words;
}

/** The addresses in a sent row that one part of its code is about, e.g. `partly:3;left:4`. */
function addressesFor(person: SendRecipient, part: 'partly' | 'left'): string[] {
  if (person.status !== 'sent') return [];
  const all = [...person.to, ...person.cc, ...person.bcc];
  const places = (person.errorCode ?? '')
    .split(';')
    .find((note) => note.startsWith(`${part}:`))
    ?.slice(part.length + 1);
  return (places ?? '').split(',').flatMap((place) => all[Number(place) - 1] ?? []);
}

/** The addresses the server refused when it took the email for others in the same row. */
export const refusedAddresses = (person: SendRecipient) => addressesFor(person, 'partly');

/** Everyone in a sent row whose email didn't go to them: refused, or on the "Do not email" list. */
export const notReachedAddresses = (person: SendRecipient) => [
  ...addressesFor(person, 'partly'),
  ...addressesFor(person, 'left'),
];

function whyFor(person: SendRecipient): string {
  if (person.status !== 'sent') return reasonWords(person.errorCode);
  const refused = refusedAddresses(person);
  const left = addressesFor(person, 'left');
  return [
    ...(refused.length > 0 ? [`Refused for ${refused.join('; ')}`] : []),
    ...(left.length > 0 ? [`Not sent to ${left.join('; ')}: on the "Do not email" list`] : []),
  ].join('. ');
}

/** Everyone in a send, one row each: what happened and why. */
export function buildReport(people: SendRecipient[]): string {
  return toCsv([
    ['Row', 'To', 'Cc', 'Bcc', 'Status', 'Why', 'When', 'Message ID'],
    ...people.map((person) => [
      String(person.rowNo),
      person.to.join('; '),
      person.cc.join('; '),
      person.bcc.join('; '),
      STATUS_WORDS[person.status],
      whyFor(person),
      person.status === 'sent' ? person.updatedAt : '',
      person.messageId ?? '',
    ]),
  ]);
}
