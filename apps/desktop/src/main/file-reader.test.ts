import { AppError } from '@postloom/core';
import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { ReadAnswer, ReadRequest } from '../reader/protocol';
import { read } from '../reader/read';
import { createFileReader, type ReadingProcess } from './file-reader';

/** A pretend reading process that does `work` with what it's asked. */
function pretend(work: (request: ReadRequest, child: EventEmitter) => void) {
  const child = new EventEmitter();
  const kill = vi.fn(() => child.emit('exit'));
  const reading = {
    on: child.on.bind(child),
    postMessage: (request: ReadRequest) => {
      work(request, child);
    },
    kill,
  } as unknown as ReadingProcess;
  return { reading, kill };
}

const csv = new TextEncoder().encode('Email\nasha@example.com');

describe('reading files in a process of their own', () => {
  it('gives back what was read, and ends the process', async () => {
    const { reading, kill } = pretend((request, child) => {
      void read(request).then((result) =>
        child.emit('message', { ok: true, result } satisfies ReadAnswer),
      );
    });
    expect(await createFileReader(() => reading).sheets(csv, 'list.csv')).toEqual([
      { name: 'list', rows: [['Email'], ['asha@example.com']] },
    ]);
    expect(kill).toHaveBeenCalledOnce();
  });

  it('passes on why a file can’t be read', async () => {
    const { reading } = pretend((_, child) => {
      child.emit('message', {
        ok: false,
        error: { code: 'VALIDATION_FAILED', messageKey: 'errors.wordTooBig' },
      } satisfies ReadAnswer);
    });
    const error = await createFileReader(() => reading)
      .word(csv)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ messageKey: 'errors.wordTooBig' });
  });

  it('ends one that takes too long, and copes with one that ends by itself', async () => {
    const stuck = pretend(() => undefined);
    await expect(createFileReader(() => stuck.reading, 20).word(csv)).rejects.toMatchObject({
      messageKey: 'errors.fileTooHard',
    });
    expect(stuck.kill).toHaveBeenCalledOnce();

    const outOfMemory = pretend((_, child) => child.emit('exit'));
    await expect(createFileReader(() => outOfMemory.reading).word(csv)).rejects.toMatchObject({
      messageKey: 'errors.fileTooHard',
    });
  });
});
