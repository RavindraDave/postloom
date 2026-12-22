import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * The address an account sends from, kept apart from its sign-in name: some
 * services sign in with a fixed word or a name of their own. Accounts whose
 * sign-in name is an address keep sending from it; for the rest the column
 * stays empty and the sign-in name is used as before.
 */
export const accountAddress: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema.alterTable('email_accounts').addColumn('address', 'text').execute();
    await sql`update email_accounts set address = username where username like '%_@_%'`.execute(db);
  },
};
