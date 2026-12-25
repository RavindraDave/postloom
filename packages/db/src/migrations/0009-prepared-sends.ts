import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Sends prepared by an AI app (ADR 0010): which app prepared one, its note,
 * and the person's approval, tied to a fingerprint of the exact emails.
 * Empty for every send a person made themselves, which behaves as before.
 */
export const preparedSends: Migration = {
  async up(db: Kysely<unknown>) {
    for (const column of [
      'prepared_by_client_id',
      'prepared_by_name',
      'prepared_note',
      'approved_at',
      'approved_fingerprint',
      'approved_files_json',
      'closed_because',
    ]) {
      await db.schema.alterTable('sends').addColumn(column, 'text').execute();
    }
  },
};
