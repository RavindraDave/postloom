import type { AppErrorShape } from '@postloom/core';
import type { SheetTable } from '@postloom/recipients';
import type { WordContent } from './word';

/** What the app asks the reading process: one file, then the process ends. */
export type ReadRequest =
  { kind: 'sheets'; bytes: Uint8Array; name: string } | { kind: 'word'; bytes: Uint8Array };

export interface ReadResults {
  sheets: SheetTable[];
  word: WordContent;
}

export type ReadAnswer =
  { ok: true; result: ReadResults[keyof ReadResults] } | { ok: false; error: AppErrorShape };
