import { AppError, type Template } from '@postloom/core';
import { unsubscribeLine, writeDocumentSchema, type WriteDocument } from '@postloom/editor';

/** Stored documents are re-validated before use: the database is not trusted blindly. */
export function readDocument(template: Pick<Template, 'id' | 'document'>): WriteDocument {
  const parsed = writeDocumentSchema.safeParse(template.document);
  if (!parsed.success) {
    throw new AppError({
      code: 'TEMPLATE_INVALID',
      messageKey: 'errors.templateInvalid',
      details: { templateId: template.id },
    });
  }
  return parsed.data;
}

/**
 * Where "stop these emails" requests go for a template that adds that line:
 * the sender's reply address, or the address the emails come from. Nothing
 * when the template doesn't add the line.
 */
export function unsubscribeAddress(
  document: WriteDocument,
  sender: { replyTo?: string | null | undefined; fromAddress: string },
): string | undefined {
  if (!unsubscribeLine(document)) return undefined;
  return sender.replyTo?.trim() || sender.fromAddress;
}
