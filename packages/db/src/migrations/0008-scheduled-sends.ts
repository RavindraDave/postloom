import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Scheduled sends (ADR 0009): when a send starts by itself next, the time
 * zone that time was chosen in, and whether that start was missed (the
 * computer was off, asleep, or Postloom closed). All empty for existing
 * sends, which behave as before. No new status: a scheduled send is a send
 * that is `ready` (or paused at the daily limit) with a time set.
 */
export const scheduledSends: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema.alterTable('sends').addColumn('scheduled_for', 'text').execute();
    await db.schema.alterTable('sends').addColumn('scheduled_zone', 'text').execute();
    await db.schema.alterTable('sends').addColumn('missed_at', 'text').execute();
    await db.schema
      .createIndex('sends_scheduled_for')
      .on('sends')
      .column('scheduled_for')
      .execute();
  },
};
