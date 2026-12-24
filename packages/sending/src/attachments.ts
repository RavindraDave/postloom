import { isSensitivePath, MAX_ATTACHMENT_BYTES } from '@postloom/core';
import type { FileAttachment } from '@postloom/email';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { basename, join, parse, sep } from 'node:path';

/** Why one person's email couldn't be made; recorded as their reason. */
export class BuildError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'BuildError';
    this.code = code;
  }
}

/** Stands for a file's exact content. */
export const contentHash = (content: Uint8Array): string =>
  createHash('sha256').update(content).digest('hex');

/** Opening for reading only, and (except on Windows) never through a shortcut. */
const READ_NO_SHORTCUT = constants.O_RDONLY | ((constants.O_NOFOLLOW as number | undefined) ?? 0);

/**
 * The file must still be exactly where it was found when the person checked
 * the send. If its path now leads somewhere else (it was replaced by a
 * shortcut, say), the person never saw or approved that file.
 */
async function checkPlace(path: string): Promise<void> {
  if (isSensitivePath(path)) throw new BuildError('attachmentBlocked');
  let real: string;
  try {
    // On Windows a shortcut can lead to another computer, and only following it
    // hands over the person's sign-in. A real path has none, so none is followed.
    let step = parse(path).root;
    for (const part of path.slice(step.length).split(sep).filter(Boolean)) {
      step = join(step, part);
      if ((await lstat(step)).isSymbolicLink()) throw new BuildError('attachmentMoved');
    }
    real = await realpath(path);
  } catch (error) {
    throw error instanceof BuildError ? error : new BuildError('attachmentMissing');
  }
  if (isSensitivePath(real)) throw new BuildError('attachmentBlocked');
  if (real !== path) throw new BuildError('attachmentMoved');
}

/**
 * Checks a person's attachments without reading them: each must still be
 * there and where it was, be a file, not be a private file, and together
 * they must fit in an email. `paths` are the real paths found at the Check
 * step. Throws a `BuildError` saying what is wrong.
 */
export async function checkAttachments(paths: string[]): Promise<void> {
  let total = 0;
  for (const path of paths) {
    await checkPlace(path);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new BuildError('attachmentMissing');
    total += info.size;
    if (total > MAX_ATTACHMENT_BYTES) throw new BuildError('attachmentTooBig');
  }
}

/**
 * Reads a person's attachments just before sending. They were checked when
 * the send started; they're checked again now, because files can change or
 * disappear in the meantime. The size and kind are taken from the open file
 * itself, so it can't be swapped between the check and the read.
 */
export async function readAttachments(
  paths: string[],
  /** The SHA-256 of each file a person approved, by path: only that very content may go. */
  approved?: Record<string, string>,
): Promise<FileAttachment[]> {
  await checkAttachments(paths);
  const files: FileAttachment[] = [];
  let left = MAX_ATTACHMENT_BYTES;
  for (const path of paths) {
    const file = await open(path, READ_NO_SHORTCUT).catch(() => {
      throw new BuildError('attachmentMissing');
    });
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile()) throw new BuildError('attachmentMissing');
      await checkPlace(path);
      // The open file is the one at that place, not one that was there for a moment.
      const there = await stat(path, { bigint: true }).catch(() => null);
      if (there?.dev !== info.dev || there.ino !== info.ino) {
        throw new BuildError('attachmentMoved');
      }
      if (info.size > BigInt(left)) throw new BuildError('attachmentTooBig');
      const content = new Uint8Array(await file.readFile());
      left -= content.byteLength;
      if (left < 0) throw new BuildError('attachmentTooBig');
      if (approved && contentHash(content) !== approved[path]) {
        throw new BuildError('attachmentChanged');
      }
      files.push({ filename: basename(path), content });
    } finally {
      await file.close();
    }
  }
  return files;
}
