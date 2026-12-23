import { readSpreadsheet } from '@postloom/recipients';
import type { ReadRequest, ReadResults } from './protocol';
import { readWord } from './word';

/** Reads one file. The app runs this in its reading process, tests in their own. */
export function read(request: ReadRequest): Promise<ReadResults[keyof ReadResults]> {
  return request.kind === 'word'
    ? readWord(request.bytes)
    : readSpreadsheet(request.bytes, request.name);
}
