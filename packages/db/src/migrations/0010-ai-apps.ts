import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * AI apps a person connected (ADR 0010): each with its own key, of which only
 * the hash is stored (empty after restoring a backup), the spreadsheets it may
 * use, and a list of what AI apps did.
 */
export const aiApps: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('agent_clients')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('name', 'text', (c) => c.notNull())
      .addColumn('key_hash', 'text')
      .addColumn('sees_people', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('last_used_at', 'text')
      .execute();
    await db.schema
      .createTable('agent_files')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('client_id', 'text', (c) =>
        c.notNull().references('agent_clients.id').onDelete('cascade'),
      )
      .addColumn('path', 'text', (c) => c.notNull())
      .addColumn('added_at', 'text', (c) => c.notNull())
      .addUniqueConstraint('agent_files_once', ['client_id', 'path'])
      .execute();
    // The app's name rather than a link to it: the list outlives a removed app.
    await db.schema
      .createTable('agent_activity')
      .addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement())
      .addColumn('at', 'text', (c) => c.notNull())
      .addColumn('client_name', 'text')
      .addColumn('what', 'text', (c) => c.notNull())
      .addColumn('detail', 'text')
      .execute();
    await db.schema.createIndex('agent_activity_at').on('agent_activity').column('at').execute();
  },
};
