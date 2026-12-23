import { copyFileSync, existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PREFIX = 'postloom-';
const SUFFIX = '.sqlite';
/** Added to a backup's name until its passwords are removed. */
const UNFINISHED = '.unfinished';

export interface BackupInfo {
  path: string;
  fileName: string;
  /** e.g. "daily", "before-0002-sends", "manual". */
  kind: string;
  createdAt: Date;
  sizeBytes: number;
}

/**
 * Writes a consistent copy of the open database (`VACUUM INTO`) and removes
 * stored passwords from the copy: they are tied to this computer's keychain
 * and must never travel inside a backup file (PLAN.md §7.3). The copy only gets
 * a backup's name once they are gone, so a crash part-way never leaves a
 * backup with passwords in it.
 */
export function createBackup(raw: DatabaseSync, backupDir: string, kind: string, at: Date): string {
  const stamp = at.toISOString().replace(/[:.]/g, '-');
  const path = join(backupDir, `${PREFIX}${safeKind(kind)}-${stamp}${SUFFIX}`);
  removeUnfinished(backupDir);
  const unfinished = `${path}${UNFINISHED}`;
  try {
    raw.prepare('VACUUM INTO ?').run(unfinished);
    removeSecrets(unfinished);
    renameSync(unfinished, path);
  } catch (error) {
    rmSync(unfinished, { force: true });
    throw error;
  }
  return path;
}

function removeUnfinished(backupDir: string): void {
  if (!existsSync(backupDir)) return;
  for (const name of readdirSync(backupDir)) {
    if (name.startsWith(PREFIX) && /\.unfinished(-journal|-wal|-shm)?$/.test(name)) {
      rmSync(join(backupDir, name), { force: true });
    }
  }
}

function removeSecrets(file: string): void {
  const copy = new DatabaseSync(file);
  try {
    const hasAccounts = copy
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'email_accounts'")
      .get();
    if (hasAccounts) {
      copy.exec('UPDATE email_accounts SET secret_ciphertext = NULL;');
      copy.exec('VACUUM;');
    }
  } finally {
    copy.close();
  }
}

/**
 * Deletes finished and stopped sends, and their people, from every backup and
 * every kept older database too (all of them, or those made before `before`):
 * someone who clears History means everywhere. Returns the files it couldn't
 * change, e.g. damaged ones.
 */
export function deleteHistoryFromCopies(
  databaseFile: string,
  backupDir: string,
  before: string | null,
): string[] {
  const folder = dirname(databaseFile);
  const replaced = existsSync(folder)
    ? readdirSync(folder)
        .filter((name) => /\.replaced-[\dTZ-]+$/.test(name))
        .filter((name) => name.startsWith(basename(databaseFile)))
        .map((name) => join(folder, name))
    : [];
  const failed: string[] = [];
  for (const file of [...listBackups(backupDir).map((backup) => backup.path), ...replaced]) {
    try {
      deleteHistoryFrom(file, before);
    } catch {
      failed.push(basename(file));
    }
  }
  return failed;
}

function deleteHistoryFrom(file: string, before: string | null): void {
  const copy = new DatabaseSync(file);
  try {
    copy.exec('PRAGMA foreign_keys = ON;');
    const hasSends = copy
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sends'")
      .get();
    if (!hasSends) return;
    const { changes } = copy
      .prepare(
        "DELETE FROM sends WHERE status IN ('finished', 'stopped') AND (? IS NULL OR created_at < ?)",
      )
      .run(before, before);
    // Rewrites the file, so the deleted rows aren't still readable inside it.
    if (Number(changes) > 0) copy.exec('VACUUM;');
  } finally {
    copy.close();
  }
}

/** Takes today's daily backup if there isn't one yet, and keeps the newest `keep`. */
export function ensureDailyBackup(
  raw: DatabaseSync,
  backupDir: string,
  at: Date,
  keep = 7,
): string | null {
  const today = at.toISOString().slice(0, 10);
  const daily = listBackups(backupDir).filter((b) => b.kind === 'daily');
  const hasToday = daily.some((b) => b.createdAt.toISOString().slice(0, 10) === today);
  const created = hasToday ? null : createBackup(raw, backupDir, 'daily', at);

  const all = listBackups(backupDir).filter((b) => b.kind === 'daily');
  for (const old of all.slice(keep)) rmSync(old.path, { force: true });
  return created;
}

/** Backups in `backupDir`, newest first. */
export function listBackups(backupDir: string): BackupInfo[] {
  if (!existsSync(backupDir)) return [];
  return readdirSync(backupDir)
    .filter((name) => name.startsWith(PREFIX) && name.endsWith(SUFFIX))
    .map((fileName) => {
      const match = /^postloom-(.+)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.sqlite$/.exec(
        fileName,
      );
      if (!match?.[1] || !match[2]) return null;
      const iso = match[2].replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
      const path = join(backupDir, fileName);
      return {
        path,
        fileName,
        kind: match[1],
        createdAt: new Date(iso),
        sizeBytes: statSync(path).size,
      } satisfies BackupInfo;
    })
    .filter((b): b is BackupInfo => b !== null)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/**
 * Replaces the database file with a backup. The database must be closed.
 * The current file is kept alongside as "<name>.replaced-<time>" in case the
 * user changes their mind.
 */
export function restoreBackup(databaseFile: string, backupPath: string, at: Date): string {
  const check = new DatabaseSync(backupPath, { readOnly: true });
  try {
    const result = check.prepare('PRAGMA quick_check;').get() as { quick_check?: string };
    if (result.quick_check !== 'ok') throw new Error(`Backup ${basename(backupPath)} is damaged`);
  } finally {
    check.close();
  }

  const kept = `${databaseFile}.replaced-${at.toISOString().replace(/[:.]/g, '-')}`;
  if (existsSync(databaseFile)) copyFileSync(databaseFile, kept);
  for (const suffix of ['-wal', '-shm']) rmSync(`${databaseFile}${suffix}`, { force: true });
  copyFileSync(backupPath, databaseFile);
  return kept;
}

function safeKind(kind: string): string {
  return kind.replace(/[^a-z0-9-]/gi, '-').toLowerCase();
}
