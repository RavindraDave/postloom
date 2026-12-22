import { Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS } from './migrations';
import { nodeSqliteDialect } from './node-sqlite-dialect';
import { openDatabase } from './open';
import { createRepositories } from './repositories';
import { tempDir } from './test-helpers';

let cleanup = () => {};
afterEach(() => cleanup());

/** A database as the previous version of the app left it: migrated up to 0006. */
async function databaseBeforeAddress(file: string): Promise<void> {
  const raw = new DatabaseSync(file);
  const db = new Kysely<unknown>({ dialect: nodeSqliteDialect(raw) });
  const before = Object.fromEntries(
    Object.entries(MIGRATIONS).filter(([name]) => name < '0007-account-address'),
  );
  const migrator = new Migrator({ db, provider: { getMigrations: () => Promise.resolve(before) } });
  const { error } = await migrator.migrateToLatest();
  if (error) throw error as Error;
  const insert = raw.prepare(
    `insert into email_accounts
       (id, name, provider, auth, host, port, security, username, secret_ciphertext, created_at, updated_at)
     values (?, ?, ?, ?, ?, 587, 'starttls', ?, ?, 'then', 'then')`,
  );
  const secret = new Uint8Array([1, 2, 3]);
  insert.run(
    'a1',
    'Office Gmail',
    'gmail',
    'password',
    'smtp.gmail.com',
    'asha@example.com',
    secret,
  );
  insert.run(
    'a2',
    'Google sign-in',
    'gmail',
    'google',
    'smtp.gmail.com',
    'asha@gmail.example',
    secret,
  );
  insert.run(
    'a3',
    'Microsoft sign-in',
    'outlook',
    'microsoft',
    'smtp-mail.outlook.com',
    'asha@outlook.example',
    secret,
  );
  insert.run(
    'a4',
    'Company server',
    'other',
    'password',
    'smtp.brightlane.example',
    'apikey',
    secret,
  );
  await db.destroy();
}

describe('migration 0007: the address an account sends from', () => {
  it('keeps every existing account working, signed-in ones included', async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    const file = join(tmp.dir, 'postloom.sqlite');
    await databaseBeforeAddress(file);

    const opened = await openDatabase({ file, backupDir: join(tmp.dir, 'backups') });
    expect(opened.applied).toEqual(
      Object.keys(MIGRATIONS).filter((name) => name >= '0007-account-address'),
    );
    expect(opened.backupPath).toMatch(/before-0007-account-address/);

    const stored = await opened.db
      .selectFrom('email_accounts')
      .select(['id', 'username', 'address'])
      .orderBy('id')
      .execute();
    expect(stored).toEqual([
      { id: 'a1', username: 'asha@example.com', address: 'asha@example.com' },
      { id: 'a2', username: 'asha@gmail.example', address: 'asha@gmail.example' },
      { id: 'a3', username: 'asha@outlook.example', address: 'asha@outlook.example' },
      // A sign-in name that isn't an address: nothing to copy.
      { id: 'a4', username: 'apikey', address: null },
    ]);

    const repos = createRepositories(opened.db);
    const accounts = new Map((await repos.accounts.list()).map((account) => [account.id, account]));
    expect(accounts.get('a2')).toMatchObject({
      auth: 'google',
      username: 'asha@gmail.example',
      address: 'asha@gmail.example',
      hasSecret: true,
    });
    expect(accounts.get('a3')).toMatchObject({
      auth: 'microsoft',
      address: 'asha@outlook.example',
    });
    // Reads back the sign-in name, exactly as the app behaved before.
    expect(accounts.get('a4')).toMatchObject({ username: 'apikey', address: 'apikey' });
    await opened.close();
  });
});
