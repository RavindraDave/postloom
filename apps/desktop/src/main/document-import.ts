import { AppError } from '@postloom/core';
import type { Repositories } from '@postloom/db';
import { MAX_IMAGE_WIDTH } from '@postloom/editor';
import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import * as nodePath from 'node:path';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { MAX_PICTURES_TRIED, type WordContent } from '../reader/word';
import { inProcessReader, type FileReader } from './file-reader';
import { prepareImage, type ImageCodec } from './images';
import { isNetworkPath } from './network-paths';

/** HTML emails are small; anything bigger is almost certainly not one. */
export const MAX_HTML_FILE_BYTES = 2 * 1024 * 1024;
/** Word files carry their pictures, so they may be bigger. */
export const MAX_WORD_FILE_BYTES = 25 * 1024 * 1024;
/** At most this many pictures come along from one file. */
export const MAX_IMPORTED_PICTURES = 30;

export interface ImportedFile {
  name: string;
  /** HTML for the renderer's import, where pictures are `<img data-asset>`. */
  html: string;
  kind: 'html' | 'docx';
  /** Pictures stored from the file; only these may appear as `data-asset`. */
  assetIds: string[];
}

interface ImportDeps {
  repos: Repositories;
  codec: ImageCodec;
  /** Reads Word files; the app does it in a process of its own. */
  reader?: FileReader;
}

/**
 * Reads an HTML email or a Word document the person picked. Pictures inside
 * it (embedded, or files next to an HTML email) are checked and re-encoded
 * like any picture added with "Picture", and stored with the template's
 * pictures. Pictures on the web are left for the person to add.
 */
export async function importDocumentFile(path: string, deps: ImportDeps): Promise<ImportedFile> {
  const extension = extname(path).toLowerCase();
  const name = basename(path);
  if (extension === '.doc') {
    throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.wordOldFormat' });
  }
  if (extension === '.docx') {
    const bytes = await readCapped(path, MAX_WORD_FILE_BYTES);
    if (!bytes) throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.wordTooBig' });
    return {
      name,
      kind: 'docx',
      ...(await keepWordPictures(await (deps.reader ?? inProcessReader).word(bytes), deps)),
    };
  }
  const bytes = await readCapped(path, MAX_HTML_FILE_BYTES);
  if (!bytes) throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.htmlTooBig' });
  const html = bytes.toString('utf8');
  return { name, kind: 'html', ...(await keepHtmlPictures(html, dirname(path), deps)) };
}

/**
 * Reads a file, or null when it is bigger than `max`. The size is checked on
 * the open file itself, so the file can't be swapped between check and read.
 */
async function readCapped(path: string, max: number): Promise<Buffer | null> {
  const file = await open(path, 'r');
  try {
    if ((await file.stat()).size > max) return null;
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/** Stores one picture; null when it isn't a picture Postloom can use. */
async function storePicture(
  bytes: Uint8Array,
  label: string,
  deps: ImportDeps,
): Promise<{ id: string; width: number } | null> {
  try {
    const prepared = prepareImage(bytes, deps.codec);
    const asset = await deps.repos.assets.put({ ...prepared, name: label.slice(0, 120) });
    return { id: asset.id, width: Math.min(prepared.width, MAX_IMAGE_WIDTH) };
  } catch {
    return null;
  }
}

/** The HTML from a Word file with its pictures stored, or left out when they can't be used. */
async function keepWordPictures(
  { html, pictures }: WordContent,
  deps: ImportDeps,
): Promise<{ html: string; assetIds: string[] }> {
  const stored: ({ id: string; width: number } | null)[] = [];
  let kept = 0;
  for (const picture of pictures) {
    if (kept >= MAX_IMPORTED_PICTURES) break;
    const result = await storePicture(picture, 'Word picture', deps);
    if (result) kept += 1;
    stored.push(result);
  }
  return {
    // The alt text stays as Word had it.
    html: html.replace(IMG_TAG, (tag) =>
      tag.replace(WORD_PICTURE, (_, number: string) => {
        const picture = stored[Number(number)];
        return picture
          ? `src="" data-asset="${picture.id}" width="${String(picture.width)}"`
          : 'src=""';
      }),
    ),
    assetIds: [...new Set(stored.flatMap((picture) => (picture ? [picture.id] : [])))],
  };
}

const WORD_PICTURE = /src="postloom-picture:(\d+)"/;
// Stops at the next "<" as well, so a file full of unfinished tags is still read in one pass.
const IMG_TAG = /<img\b[^<>]*>/gi;
const SRC = /\bsrc\s*=\s*(["'])(.*?)\1/i;
const ALT = /\balt\s*=\s*(["'])(.*?)\1/i;
const DATA_URL = /^data:image\/(?:png|jpe?g);base64,([A-Za-z0-9+/=\s]+)$/i;
const PICTURE_FILE = /\.(png|jpe?g)$/i;

/**
 * Pictures written into an HTML email (data: addresses) or kept next to it
 * (images/logo.png) are stored; web pictures are left as they are for the
 * renderer to count. Only files inside the email's own folder are read.
 */
async function keepHtmlPictures(
  html: string,
  folder: string,
  deps: ImportDeps,
): Promise<{ html: string; assetIds: string[] }> {
  const assetIds: string[] = [];
  const replacements = new Map<string, string>();
  const root = await realpath(folder);
  let tried = 0;

  for (const tag of new Set(html.match(IMG_TAG) ?? [])) {
    if (assetIds.length >= MAX_IMPORTED_PICTURES || tried >= MAX_PICTURES_TRIED) break;
    const src = SRC.exec(tag)?.[2]?.trim() ?? '';
    // Web pictures stay as they are and don't count.
    if (/^https?:/i.test(src)) continue;
    tried += 1;
    const bytes = await pictureBytes(src, root);
    if (!bytes) continue;
    const stored = await storePicture(bytes, basename(src).slice(0, 60) || 'Picture', deps);
    if (!stored) continue;
    assetIds.push(stored.id);
    const alt = escapeAttribute(ALT.exec(tag)?.[2] ?? '');
    replacements.set(
      tag,
      `<img data-asset="${stored.id}" width="${String(stored.width)}" alt="${alt}">`,
    );
  }
  return {
    html: html.replace(IMG_TAG, (tag) => replacements.get(tag) ?? tag),
    assetIds: [...new Set(assetIds)],
  };
}

/**
 * Where a picture named in an HTML email would be, or null when that isn't
 * inside the email's own folder. Decided from the text alone, after decoding:
 * on Windows, only looking for `\\server\picture.png` (which can be written
 * `%5C%5Cserver…`) already hands that server the person's sign-in.
 */
export function pictureFilePath(
  src: string,
  root: string,
  path: nodePath.PlatformPath = nodePath,
): string | null {
  let name: string;
  try {
    name = decodeURIComponent(src.split(/[?#]/)[0] ?? '');
  } catch {
    return null; // Not a real address.
  }
  // No web addresses, no absolute paths, no way out of the folder.
  if (/^[a-z][a-z0-9+.-]*:/i.test(name) || isNetworkPath(name) || path.isAbsolute(name))
    return null;
  if (!PICTURE_FILE.test(name)) return null;
  const wanted = path.resolve(root, name);
  const inside = path.relative(root, wanted);
  return inside.startsWith('..') || path.isAbsolute(inside) ? null : wanted;
}

async function pictureBytes(src: string, root: string): Promise<Uint8Array | null> {
  const embedded = DATA_URL.exec(src);
  if (embedded?.[1]) return Buffer.from(embedded[1].replace(/\s+/g, ''), 'base64');

  const wanted = pictureFilePath(src, root);
  if (!wanted) return null;
  try {
    // Looked at one step at a time and never followed: a shortcut that came with
    // the email could lead out of its folder, or to someone else's server.
    let step = root;
    for (const part of relative(root, wanted).split(sep)) {
      step = join(step, part);
      if ((await lstat(step)).isSymbolicLink()) return null;
    }
    return await readInside(root, wanted, 20 * 1024 * 1024);
  } catch {
    return null;
  }
}

/** Reads a file, or gives null when what was opened isn't inside `root` after all. */
async function readInside(root: string, path: string, max: number): Promise<Buffer | null> {
  const noShortcut = (constants.O_NOFOLLOW as number | undefined) ?? 0;
  const file = await open(path, constants.O_RDONLY | noShortcut);
  try {
    // Looked up again now that it's open: a folder may have been swapped in between.
    const real = await realpath(path);
    if (relative(root, real).startsWith('..') || nodePath.isAbsolute(relative(root, real)))
      return null;
    const opened = await file.stat({ bigint: true });
    const there = await stat(real, { bigint: true });
    if (opened.dev !== there.dev || opened.ino !== there.ino || opened.size > BigInt(max))
      return null;
    return await file.readFile();
  } finally {
    await file.close();
  }
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
