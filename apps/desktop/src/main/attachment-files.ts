import { isSensitivePath } from '@postloom/core';
import { lstatSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { isNetworkPath, networkShare } from './network-paths';

/** One file named in the spreadsheet, as found (or not) on this computer. */
export interface AttachmentFile {
  /** As typed in the spreadsheet. */
  typed: string;
  /** The real path (shortcuts followed), or null when the file isn't there. */
  path: string | null;
  name: string;
  size: number;
  /** `network`: on another computer, so it wasn't even looked for (Windows). */
  problem: 'missing' | 'blocked' | 'network' | null;
  /** The folder it's in, when that's not one the person has approved. */
  outsideFolder: string | null;
}

export interface FileSystem {
  realpath: (path: string) => string;
  /** Size in bytes, or null when it isn't a regular file. */
  size: (path: string) => number | null;
  /** Where a shortcut leads, read without following it; null for anything else. */
  shortcut: (path: string) => string | null;
}

export const nodeFileSystem: FileSystem = {
  realpath: (path) => realpathSync.native(path),
  size: (path) => {
    const stat = statSync(path);
    return stat.isFile() ? stat.size : null;
  },
  shortcut: (path) => (lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null),
};

/**
 * Finds the files a spreadsheet row names. Paths may be absolute or relative
 * to the spreadsheet's folder. Files are checked where they really are (after
 * following shortcuts), so a shortcut can't smuggle out a key file. The
 * spreadsheet's own folder is approved. Folders are given by their real paths.
 *
 * On Windows, a path to another computer is refused without looking for it,
 * also when a shortcut leads there,
 * unless it is on the same share as the list or an approved folder: looking
 * would already hand that computer the person's sign-in.
 */
export function createAttachmentResolver(
  listFolder: string | null,
  approvedFolders: string[],
  fs: FileSystem = nodeFileSystem,
  platform: NodeJS.Platform = process.platform,
) {
  const windows = platform === 'win32';
  const disk = windows ? win32 : posix;
  const isInside = (folder: string, path: string) => {
    const rel = disk.relative(folder, path);
    return rel === '' || (!rel.startsWith('..') && !disk.isAbsolute(rel));
  };
  /**
   * Follows a path one step at a time by hand, asking about each shortcut
   * before anything follows it. True when `stop` said yes to one.
   */
  const meetsShortcut = (path: string, stop: (target: string) => boolean): boolean => {
    let { root: at } = disk.parse(path);
    let left = path.slice(at.length).split(disk.sep).filter(Boolean);
    for (let followed = 0; left.length > 0;) {
      const here = disk.join(at, left.shift() ?? '');
      let target: string | null;
      try {
        target = fs.shortcut(here);
      } catch {
        return false; // Not there.
      }
      if (target === null) {
        at = here;
        continue;
      }
      const leadsTo = disk.resolve(at, target);
      followed += 1;
      if (followed > 40 || stop(leadsTo)) return true;
      at = disk.parse(leadsTo).root;
      left = [...leadsTo.slice(at.length).split(disk.sep).filter(Boolean), ...left];
    }
    return false;
  };
  // Folders are remembered by their real path. One that has since been replaced
  // by a shortcut leads somewhere the person never approved.
  const approved = [...(listFolder ? [listFolder] : []), ...approvedFolders].filter(
    (folder) => !meetsShortcut(folder, () => true),
  );
  const shares = new Set(approved.map(networkShare).filter(Boolean));
  const elsewhere = (path: string) =>
    windows && isNetworkPath(path) && !shares.has(networkShare(path));
  const leadsElsewhere = (path: string) => windows && meetsShortcut(path, elsewhere);
  const cache = new Map<string, AttachmentFile>();

  return (typed: string): AttachmentFile => {
    const cached = cache.get(typed);
    if (cached) return cached;
    const name = disk.basename(typed.replace(/\\/g, '/'));
    let result: AttachmentFile;
    const wanted = disk.isAbsolute(typed) ? typed : disk.resolve(listFolder ?? '', typed);
    if (
      elsewhere(typed) ||
      (listFolder && elsewhere(disk.resolve(listFolder, typed))) ||
      ((listFolder ?? disk.isAbsolute(typed)) && leadsElsewhere(disk.resolve(wanted)))
    ) {
      result = { typed, path: null, name, size: 0, problem: 'network', outsideFolder: null };
    } else if (!disk.isAbsolute(typed) && !listFolder) {
      result = { typed, path: null, name, size: 0, problem: 'missing', outsideFolder: null };
    } else {
      let path: string | null = null;
      let size: number | null = null;
      try {
        path = fs.realpath(wanted);
        size = fs.size(path);
      } catch {
        path = null;
      }
      if (isSensitivePath(typed) || isSensitivePath(wanted) || (path && isSensitivePath(path))) {
        result = { typed, path: null, name, size: 0, problem: 'blocked', outsideFolder: null };
      } else if (!path || size === null) {
        result = { typed, path: null, name, size: 0, problem: 'missing', outsideFolder: null };
      } else {
        const folder = disk.dirname(path);
        result = {
          typed,
          path,
          name: disk.basename(path),
          size,
          problem: null,
          outsideFolder: approved.some((ok) => isInside(ok, path)) ? null : folder,
        };
      }
    }
    cache.set(typed, result);
    return result;
  };
}
