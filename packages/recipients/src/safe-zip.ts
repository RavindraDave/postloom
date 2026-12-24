import { zipSync } from 'fflate';
import { Buffer } from 'node:buffer';
import { inflateRawSync } from 'node:zlib';

/** Word and Excel files are zip archives; a tiny one can unpack to gigabytes. */
export interface ZipLimits {
  /** The most everything inside may add up to, unpacked. */
  maxTotalBytes: number;
  /**
   * The most any one part may be, unpacked (reading XML takes many times its
   * size). Whatever its name: the file itself says which part is the text.
   */
  maxPartBytes: number;
  maxEntries?: number;
}

export class UnsafeZipError extends Error {
  readonly reason: 'tooBig' | 'unreadable';

  constructor(reason: 'tooBig' | 'unreadable') {
    super(`Archive ${reason}`);
    this.name = 'UnsafeZipError';
    this.reason = reason;
  }
}

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

/**
 * Unpacks an archive, stopping as soon as it grows past the limits. The
 * sizes written in the file are never believed: unpacking itself is capped.
 */
export function unpackSafely(bytes: Uint8Array, limits: ZipLimits): Record<string, Uint8Array> {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Own keys only, so an entry called `__proto__` is just a name.
  const files = Object.create(null) as Record<string, Uint8Array>;
  let left = limits.maxTotalBytes;
  try {
    const end = findEnd(buffer);
    const count = buffer.readUInt16LE(end + 10);
    if (count > (limits.maxEntries ?? 5_000)) throw new UnsafeZipError('tooBig');
    let at = buffer.readUInt32LE(end + 16);
    for (let n = 0; n < count; n += 1) {
      if (buffer.readUInt32LE(at) !== DIRECTORY_ENTRY) throw new UnsafeZipError('unreadable');
      const encrypted = (buffer.readUInt16LE(at + 8) & 1) !== 0;
      const method = buffer.readUInt16LE(at + 10);
      const packedSize = buffer.readUInt32LE(at + 20);
      const nameLength = buffer.readUInt16LE(at + 28);
      const extraLength = buffer.readUInt16LE(at + 30);
      const commentLength = buffer.readUInt16LE(at + 32);
      const local = buffer.readUInt32LE(at + 42);
      const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
      at += 46 + nameLength + extraLength + commentLength;
      if (name.endsWith('/')) continue;
      if (encrypted || (method !== STORED && method !== DEFLATED) || name in files) {
        throw new UnsafeZipError('unreadable');
      }

      if (buffer.readUInt32LE(local) !== LOCAL_ENTRY) throw new UnsafeZipError('unreadable');
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      if (start + packedSize > buffer.length) throw new UnsafeZipError('unreadable');
      const packed = buffer.subarray(start, start + packedSize);
      const most = Math.min(left, limits.maxPartBytes);
      const content = method === STORED ? packed : inflate(packed, most);
      if (content.byteLength > most) throw new UnsafeZipError('tooBig');
      left -= content.byteLength;
      files[name] = content;
    }
  } catch (error) {
    if (error instanceof UnsafeZipError) throw error;
    throw new UnsafeZipError('unreadable'); // e.g. an offset outside the file
  }
  return files;
}

/**
 * The same archive holding only what `unpackSafely` checked, for libraries
 * that unpack by themselves (and may read parts the directory doesn't list).
 */
export function repack(files: Record<string, Uint8Array>): Uint8Array {
  return zipSync(files, { level: 0 });
}

function inflate(packed: Uint8Array, most: number): Uint8Array {
  try {
    return inflateRawSync(packed, { maxOutputLength: Math.max(1, most) });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new UnsafeZipError(code === 'ERR_BUFFER_TOO_LARGE' ? 'tooBig' : 'unreadable');
  }
}

/** The directory's end record: in the last 64 KB, after which only a comment may follow. */
function findEnd(buffer: Buffer): number {
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 65_557); at -= 1) {
    if (buffer.readUInt32LE(at) === END_OF_DIRECTORY) return at;
  }
  throw new UnsafeZipError('unreadable');
}
