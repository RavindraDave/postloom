import { win32 } from 'node:path';

/**
 * Windows paths that lead to another computer (`\\server\share\file`) or
 * straight to a device (`\\?\…`, `\\.\…`, `\??\…`). Even looking whether such
 * a file exists makes Windows connect to that server and offer it the
 * person's sign-in, so a path from a file someone sent must be checked with
 * this before the disk is touched.
 */
export function isNetworkPath(path: string): boolean {
  return /^[\\/](?:[\\/]|\?\?[\\/])/.test(path);
}

/** The server and share of a network path, to compare; null for device paths and anything else. */
export function networkShare(path: string): string | null {
  if (!isNetworkPath(path)) return null;
  const root = win32.parse(win32.normalize(path)).root.toLowerCase();
  // `\\server\share\`, never `\\?\UNC\`, which would match every server.
  return /^\\\\[^\\?.][^\\]*\\[^\\]+\\$/.test(root) ? root : null;
}
