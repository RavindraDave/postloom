import type { EmailAccount } from '@postloom/core';
import type { SendRecipient, SendRecord } from '@postloom/db';
import { contentHash, readAttachments, type SendJob } from '@postloom/sending';
import { createHash } from 'node:crypto';

/** Days a prepared send waits for approval before it ends unsent (ADR 0010 §6). */
export const PREPARED_DAYS = 7;

/** A send as it will go out, without how to sign in. */
export type EmailsToSend = Omit<SendJob, 'smtp' | 'approvedFiles'>;

/**
 * One value for everything that decides what goes out, to whom, and through
 * which account. It changes if any of it changes, so an approval of one
 * fingerprint is an approval of exactly those emails.
 *
 * Left out on purpose: what happens to each person as the send goes on, and
 * passwords. The "Do not email" list is too: it is read again before every
 * email and can only leave people out.
 *
 * Each file's own hash comes with it, to check what is really read for every email.
 */
export async function fingerprintOf(of: {
  send: SendRecord;
  emails: EmailsToSend;
  account: EmailAccount;
  people: SendRecipient[];
}): Promise<{ fingerprint: string; files: Record<string, string> }> {
  const { send, emails, account, people } = of;
  // Many people may get the same file: each is read once.
  const files = new Map<string, string>();
  for (const path of new Set(people.flatMap((person) => person.attachments))) {
    // A file that can't be used now counts as a change, and can't be approved as if it were there.
    const content = await readAttachments([path]).catch(() => null);
    files.set(path, content?.[0] ? contentHash(content[0].content) : 'unusable');
  }
  const { inlineImages, ...rest } = emails;
  const everything = JSON.stringify([
    1, // The way this is worked out; raise it when that changes.
    send.templateVersionId,
    send.senderProfileId,
    send.settings,
    rest,
    inlineImages.map((image) => [
      image.cid,
      image.contentType,
      image.filename,
      contentHash(image.content),
    ]),
    [
      account.provider,
      account.host,
      account.port,
      account.security,
      account.username,
      account.address,
      account.auth,
    ],
    people.map((person) => [
      person.rowNo,
      person.to,
      person.cc,
      person.bcc,
      Object.entries(person.values),
      person.attachments.map((path) => [path, files.get(path)]),
    ]),
  ]);
  return {
    fingerprint: createHash('sha256').update(everything).digest('hex'),
    files: Object.fromEntries(files),
  };
}
