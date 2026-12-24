import { MAX_SPREADSHEET_BYTES } from '@postloom/recipients';
import { mkdtemp, realpath, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readSavedSpreadsheet } from './spreadsheet-file';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'postloom-list-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true });
});

it('reads a saved list’s file as it is now, with its folder', async () => {
  const path = join(folder, 'people.csv');
  await writeFile(path, 'Email');
  const file = await readSavedSpreadsheet(path);
  expect(file).toMatchObject({ name: 'people.csv', path, folder: await realpath(folder) });
  expect(new TextDecoder().decode(file.bytes)).toBe('Email');
});

it('tells a file that has gone from one that can’t be opened', async () => {
  await expect(readSavedSpreadsheet(join(folder, 'gone.csv'))).rejects.toMatchObject({
    messageKey: 'errors.savedListMissing',
  });
  await expect(readSavedSpreadsheet(folder)).rejects.toMatchObject({
    messageKey: 'errors.savedListUnreadable',
  });
});

it('refuses a file that is too big, before reading it', async () => {
  const path = join(folder, 'big.csv');
  await writeFile(path, '');
  await truncate(path, MAX_SPREADSHEET_BYTES + 1);
  await expect(readSavedSpreadsheet(path)).rejects.toMatchObject({
    messageKey: 'errors.spreadsheetTooBig',
  });
});
