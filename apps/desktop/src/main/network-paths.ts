import { win32 } from 'node:path';

/** `\\?\C:\…`: the long way to write an ordinary path on this computer. */
const LONG_LOCAL = /^[\\/]{2}\?[\\/][a-z]:[\\/]/i;
/** `\\?\UNC\server\share\…`: the long way to write `\\server\share\…`. */
const LONG_SHARE = /^[\\/]{2}\?[\\/]UNC[\\/]/i;
/** Long paths aren't tidied by Windows, so one with `..` could be read two ways. */
const GOES_UP = /(^|[\\/])\.\.([\\/]|$)/;

/**
 * Windows paths that lead to another computer (`\\server\share\file`) or
 * straight to a device (`\\?\…`, `\\.\…`, `\??\…`). Even looking whether such
 * a file exists makes Windows connect to that server and offer it the
 * person's sign-in, so a path from a file someone sent must be checked with
 * this before the disk is touched. `\\?\C:\…` is an ordinary local path.
 */
export function isNetworkPath(path: string): boolean {
  if (LONG_LOCAL.test(path) && !GOES_UP.test(path)) return false;
  return /^[\\/](?:[\\/]|\?\?[\\/])/.test(path);
}

/**
 * The server and share of a network path, to compare: the same whether it is
 * written `\\server\share` or `\\?\UNC\server\share`. Null for device paths
 * and anything else.
 */
export function networkShare(path: string): string | null {
  if (!isNetworkPath(path)) return null;
  const long = LONG_SHARE.test(path);
  if (long && GOES_UP.test(path)) return null;
  const plain = long ? path.replace(LONG_SHARE, '\\\\') : path;
  // A trailing separator makes `\\server\share` itself a root too.
  const root = win32.parse(win32.normalize(`${plain}\\`)).root.toLowerCase();
  return /^\\\\[^\\?.][^\\]*\\[^\\]+\\$/.test(root) ? root : null;
}
