import { AppError } from '@postloom/core';
import { MAX_SPREADSHEET_BYTES } from '@postloom/recipients';
import { open, realpath } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { PickedFile } from './assets';

/** A spreadsheet as it is now, with where it is (which only the main process knows). */
export type SpreadsheetFile = PickedFile & { folder?: string; path?: string };

/** Reads the spreadsheet the person picked. */
export async function readSpreadsheet(path: string): Promise<SpreadsheetFile> {
  // Opened once, so the file that is measured is the file that is read.
  const file = await open(path);
  try {
    if ((await file.stat()).size > MAX_SPREADSHEET_BYTES) {
      throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.spreadsheetTooBig' });
    }
    return {
      name: basename(path),
      bytes: new Uint8Array(await file.readFile()),
      // Relative attachment paths in the list start from its folder: its real one, as it is now.
      folder: await realpath(dirname(path)),
      path,
    };
  } finally {
    await file.close();
  }
}

/** Reads a saved list's spreadsheet again, saying plainly when it isn't where it was. */
export async function readSavedSpreadsheet(path: string): Promise<SpreadsheetFile> {
  try {
    return await readSpreadsheet(path);
  } catch (error) {
    if (error instanceof AppError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    throw new AppError(
      {
        code: 'NOT_FOUND',
        messageKey:
          code === 'ENOENT' || code === 'ENOTDIR'
            ? 'errors.savedListMissing'
            : 'errors.savedListUnreadable',
      },
      { cause: error },
    );
  }
}
