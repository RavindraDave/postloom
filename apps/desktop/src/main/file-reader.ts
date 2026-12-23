import { AppError } from '@postloom/core';
import type { SheetTable } from '@postloom/recipients';
import type { ReadAnswer, ReadRequest, ReadResults } from '../reader/protocol';
import { read } from '../reader/read';
import type { WordContent } from '../reader/word';

/** Reads files made by other people. */
export interface FileReader {
  sheets: (bytes: Uint8Array, name: string) => Promise<SheetTable[]>;
  word: (bytes: Uint8Array) => Promise<WordContent>;
}

/** The part of Electron's `UtilityProcess` this uses. */
export interface ReadingProcess {
  postMessage: (message: ReadRequest) => void;
  on: ((event: 'message', listener: (answer: ReadAnswer) => void) => unknown) &
    ((event: 'exit', listener: () => void) => unknown);
  kill: () => boolean;
}

/** An ordinary file takes a second or two, even a big one on a slow computer. */
export const READ_TIMEOUT_MS = 60_000;

const readerFor = (ask: (request: ReadRequest) => Promise<unknown>): FileReader => ({
  sheets: async (bytes, name) =>
    (await ask({ kind: 'sheets', bytes, name })) as ReadResults['sheets'],
  word: async (bytes) => (await ask({ kind: 'word', bytes })) as ReadResults['word'],
});

/** Reads in this process (tests). */
export const inProcessReader: FileReader = readerFor(read);

/**
 * Reads each file in a process of its own, which is ended when the file takes
 * too long. One that uses up its memory ends by itself. Either way the person
 * is told, and the app goes on as before.
 */
export function createFileReader(
  start: () => ReadingProcess,
  timeoutMs = READ_TIMEOUT_MS,
): FileReader {
  return readerFor(
    (request) =>
      new Promise((resolve, reject) => {
        const child = start();
        const gaveUp = () => {
          reject(new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.fileTooHard' }));
        };
        const timer = setTimeout(() => {
          gaveUp();
          child.kill();
        }, timeoutMs);
        child.on('message', (answer) => {
          clearTimeout(timer);
          if (answer.ok) resolve(answer.result);
          else reject(new AppError(answer.error));
          child.kill();
        });
        child.on('exit', () => {
          clearTimeout(timer);
          gaveUp(); // Does nothing when it already answered.
        });
        child.postMessage(request);
      }),
  );
}
