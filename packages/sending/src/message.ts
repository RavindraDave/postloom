import type { SendRecipient } from '@postloom/db';
import type { FileAttachment, InlineImage, OutgoingEmail } from '@postloom/email';
import { readAttachments } from './attachments';
import { createPersonaliser, type PreparedTemplate } from './personalise';

export interface MessageParts {
  template: PreparedTemplate;
  from: { name: string; address: string };
  replyTo?: string | undefined;
  /** Where "stop these emails" requests go, when the template adds that line. */
  unsubscribeTo?: string | undefined;
  inlineImages: InlineImage[];
  /** For a send that needed approval: the SHA-256 of each file approved, by path. */
  approvedFiles?: Record<string, string> | undefined;
  /** Reads a person's attachments (tests fake it). */
  readFiles?: (paths: string[]) => Promise<FileAttachment[]>;
}

/** Builds each person's email: their details, their addresses, the shared pictures. */
export function createMessageBuilder(parts: MessageParts) {
  const personalise = createPersonaliser(parts.template);
  const readFiles =
    parts.readFiles ?? ((paths: string[]) => readAttachments(paths, parts.approvedFiles));
  return async (person: SendRecipient): Promise<OutgoingEmail> => {
    const { subject, html, text } = await personalise(person.values);
    return {
      from: parts.from,
      to: person.to,
      cc: person.cc,
      bcc: person.bcc,
      replyTo: parts.replyTo,
      // Only ever the sender's address: a person's details never reach this header.
      unsubscribeTo: parts.unsubscribeTo,
      subject,
      html,
      text,
      inlineImages: parts.inlineImages,
      attachments: person.attachments.length ? await readFiles(person.attachments) : [],
    };
  };
}
