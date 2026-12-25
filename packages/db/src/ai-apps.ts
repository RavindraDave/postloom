import { AppError, type Id } from '@postloom/core';
import type { Kysely } from 'kysely';
import type { Database } from './schema';

/** An AI app a person connected (ADR 0010). */
export interface AiApp {
  id: Id;
  name: string;
  /** SHA-256 of its key; null once a backup was restored, until it gets a new key. */
  keyHash: string | null;
  /** "Let this app see people's details". */
  seesPeople: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

/** A spreadsheet the person chose for one AI app. Its path never leaves the main process. */
export interface AiAppFile {
  id: Id;
  path: string;
}

/** One line of what AI apps did. Never addresses, cells or email text. */
export interface AiAppActivity {
  at: string;
  /** Null for a connection that was turned away. */
  appName: string | null;
  what: string;
  detail: string | null;
}

export function createAiAppRepository(db: Kysely<Database>, now: () => string, newId: () => Id) {
  const change = async (
    id: Id,
    set: { key_hash?: string; sees_people?: number; last_used_at?: string },
  ) => {
    const result = await db
      .updateTable('agent_clients')
      .set(set)
      .where('id', '=', id)
      .executeTakeFirst();
    if (result.numUpdatedRows === 0n) {
      throw new AppError({ code: 'NOT_FOUND', messageKey: 'errors.notFound' });
    }
  };

  return {
    async list(): Promise<AiApp[]> {
      const rows = await db
        .selectFrom('agent_clients')
        .selectAll()
        .orderBy('created_at')
        .orderBy('id')
        .execute();
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        keyHash: row.key_hash,
        seesPeople: row.sees_people === 1,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
      }));
    },
    async create(name: string, keyHash: string): Promise<Id> {
      const id = newId();
      await db
        .insertInto('agent_clients')
        .values({
          id,
          name,
          key_hash: keyHash,
          sees_people: 0,
          created_at: now(),
          last_used_at: null,
        })
        .execute();
      return id;
    },
    setKey: (id: Id, keyHash: string) => change(id, { key_hash: keyHash }),
    setSeesPeople: (id: Id, on: boolean) => change(id, { sees_people: on ? 1 : 0 }),
    used: (id: Id) => change(id, { last_used_at: now() }),
    /**
     * Its key stops working, its files are forgotten, and what it prepared
     * that still waits for approval ends unsent.
     */
    async remove(id: Id): Promise<void> {
      await db.transaction().execute(async (trx) => {
        await trx
          .updateTable('sends')
          .set({ status: 'stopped', closed_because: 'withdrawn' })
          .where('prepared_by_client_id', '=', id)
          .where('status', '=', 'draft')
          .execute();
        await trx.deleteFrom('agent_files').where('client_id', '=', id).execute();
        await trx.deleteFrom('agent_clients').where('id', '=', id).execute();
      });
    },

    async files(clientId: Id): Promise<AiAppFile[]> {
      return db
        .selectFrom('agent_files')
        .select(['id', 'path'])
        .where('client_id', '=', clientId)
        .orderBy('added_at')
        .orderBy('id')
        .execute();
    },
    /** Choosing the same file again changes nothing. */
    async addFile(clientId: Id, path: string): Promise<void> {
      await db
        .insertInto('agent_files')
        .values({ id: newId(), client_id: clientId, path, added_at: now() })
        .onConflict((oc) => oc.columns(['client_id', 'path']).doNothing())
        .execute();
    },
    async removeFile(clientId: Id, fileId: Id): Promise<void> {
      await db
        .deleteFrom('agent_files')
        .where('client_id', '=', clientId)
        .where('id', '=', fileId)
        .execute();
    },

    async record(entry: Omit<AiAppActivity, 'at'>): Promise<void> {
      await db
        .insertInto('agent_activity')
        .values({
          at: now(),
          client_name: entry.appName,
          what: entry.what,
          detail: entry.detail,
        })
        .execute();
    },
    /** What AI apps did, newest first. */
    async activity(limit: number): Promise<AiAppActivity[]> {
      const rows = await db
        .selectFrom('agent_activity')
        .selectAll()
        .orderBy('id', 'desc')
        .limit(limit)
        .execute();
      return rows.map((row) => ({
        at: row.at,
        appName: row.client_name,
        what: row.what,
        detail: row.detail,
      }));
    },
    async forgetActivityBefore(before: string): Promise<void> {
      await db.deleteFrom('agent_activity').where('at', '<', before).execute();
    },
  };
}
