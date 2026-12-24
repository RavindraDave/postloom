import { AppError } from '@postloom/core';

/** Pictures are stored at most this wide: plenty for a 600px email, even on sharp screens. */
export const STORED_IMAGE_MAX_WIDTH = 1200;
/** Files larger than this are refused before decoding. */
export const MAX_IMAGE_FILE_BYTES = 20 * 1024 * 1024;
/** Pictures with more pixels than this are refused before decoding (each pixel takes 4 bytes). */
export const MAX_IMAGE_PIXELS = 120_000_000;
/** Above this, a PNG is stored as a JPEG instead to keep every email light. */
const PNG_KEEP_LIMIT_BYTES = 800 * 1024;
const JPEG_QUALITY = 85;

/** The subset of Electron's NativeImage used here (keeps it testable). */
export interface CodecImage {
  getSize(): { width: number; height: number };
  resize(options: { width: number; quality?: 'good' | 'better' | 'best' }): CodecImage;
  toPNG(): Uint8Array;
  toJPEG(quality: number): Uint8Array;
}

export interface ImageCodec {
  /** Returns null when the bytes aren't a picture it can read. */
  decode(bytes: Uint8Array): CodecImage | null;
}

export interface PreparedImage {
  mime: 'image/png' | 'image/jpeg';
  bytes: Uint8Array;
  width: number;
  height: number;
}

/**
 * Checks and re-encodes a picture before it is stored. Re-encoding means
 * only plain pixels are kept: hidden data (like the GPS location in a phone
 * photo) is dropped, and anything that merely pretends to be a picture is
 * refused. Large pictures are made smaller.
 */
export function prepareImage(bytes: Uint8Array, codec: ImageCodec): PreparedImage {
  if (bytes.byteLength > MAX_IMAGE_FILE_BYTES) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.imageTooBig' });
  }
  const kind = sniff(bytes);
  if (!kind) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.imageType' });
  }
  const size = statedSize(bytes, kind);
  if (size && size.width * size.height > MAX_IMAGE_PIXELS) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.imageTooManyPixels' });
  }
  let image = codec.decode(bytes);
  if (!image) {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.imageUnreadable' });
  }
  if (image.getSize().width > STORED_IMAGE_MAX_WIDTH) {
    image = image.resize({ width: STORED_IMAGE_MAX_WIDTH, quality: 'best' });
  }
  const { width, height } = image.getSize();

  if (kind === 'png') {
    const png = image.toPNG();
    if (png.byteLength <= PNG_KEEP_LIMIT_BYTES) {
      return { mime: 'image/png', bytes: png, width, height };
    }
  }
  return { mime: 'image/jpeg', bytes: image.toJPEG(JPEG_QUALITY), width, height };
}

/**
 * The size a picture says it has, read from its first bytes without decoding
 * it; null when it doesn't say (the decoder then can't read it either).
 */
function statedSize(
  bytes: Uint8Array,
  kind: 'png' | 'jpeg',
): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (kind === 'png') {
    return bytes.byteLength < 24 ? null : { width: view.getUint32(16), height: view.getUint32(20) };
  }
  let at = 2;
  while (at + 9 < bytes.byteLength) {
    // As decoders do: skip to the next marker, and over padding before it.
    if (bytes[at] !== 0xff || bytes[at + 1] === 0xff || bytes[at + 1] === 0) {
      at += 1;
      continue;
    }
    const marker = bytes[at + 1] ?? 0;
    // Start of frame (SOF0 to SOF15, without the tables that share the range).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
    }
    const alone = marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);
    at += alone ? 2 : 2 + Math.max(2, view.getUint16(at + 2));
  }
  return null;
}

/** Recognises PNG and JPEG by their first bytes, never by the file name. */
function sniff(bytes: Uint8Array): 'png' | 'jpeg' | null {
  const starts = (...signature: number[]) => signature.every((value, i) => bytes[i] === value);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(0xff, 0xd8, 0xff)) return 'jpeg';
  return null;
}
