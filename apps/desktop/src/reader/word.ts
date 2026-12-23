import { repack, unpackSafely, UnsafeZipError } from '@postloom/recipients';
import { AppError } from '@postloom/core';
import { Buffer } from 'node:buffer';
import mammoth from 'mammoth';

/** What a Word file may unpack to: its pictures are already packed, its text is small. */
const WORD_LIMITS = { maxTotalBytes: 200 * 1024 * 1024, maxPartBytes: 25 * 1024 * 1024 };
/** At most this many pictures are handed over, so thousands of them can't keep the app busy. */
export const MAX_PICTURES_TRIED = 200;
const MAX_PICTURE_BYTES = 100 * 1024 * 1024;

export interface WordContent {
  /** Picture number N is written as `<img src="postloom-picture:N">`. */
  html: string;
  pictures: Uint8Array[];
}

/** Turns a Word document into plain HTML and its pictures, as they were in the file. */
export async function readWord(bytes: Uint8Array): Promise<WordContent> {
  const pictures: Uint8Array[] = [];
  let left = MAX_PICTURE_BYTES;
  const result = await mammoth.convertToHtml(
    { buffer: unpackedSafely(bytes) },
    {
      // Rules for the conversion are the app's to give, never the document's.
      includeEmbeddedStyleMap: false,
      convertImage: mammoth.images.imgElement(async (image) => {
        if (pictures.length >= MAX_PICTURES_TRIED) return { src: '' };
        const picture = await image.readAsBuffer();
        left -= picture.byteLength;
        if (left < 0) return { src: '' };
        pictures.push(new Uint8Array(picture));
        return { src: `postloom-picture:${String(pictures.length - 1)}` };
      }),
    },
  );
  return { html: result.value, pictures };
}

/** The Word file again, once it's known not to unpack to more than the app can hold. */
function unpackedSafely(bytes: Uint8Array): Buffer {
  try {
    return Buffer.from(repack(unpackSafely(bytes, WORD_LIMITS)));
  } catch (error) {
    if (!(error instanceof UnsafeZipError) || error.reason !== 'tooBig') throw error;
    throw new AppError(
      { code: 'VALIDATION_FAILED', messageKey: 'errors.wordTooBig' },
      { cause: error },
    );
  }
}
