import { toAppErrorShape } from '@postloom/core';
import type { ReadAnswer, ReadRequest } from './protocol';
import { read } from './read';

/**
 * The reading process. Word and Excel files come from other people, and a
 * harmful one can keep whatever reads it busy for hours or use up its memory.
 * Reading happens here, one file per process, so the app can simply end it:
 * the window, the schedule and a running send are never held up.
 */
process.parentPort.once('message', ({ data }: { data: ReadRequest }) => {
  read(data)
    .then(
      (result): ReadAnswer => ({ ok: true, result }),
      (error: unknown): ReadAnswer => ({ ok: false, error: toAppErrorShape(error) }),
    )
    .then((answer) => {
      process.parentPort.postMessage(answer);
    })
    // The answer couldn't be sent: ending without one tells the app.
    .catch(() => process.exit(1));
});
