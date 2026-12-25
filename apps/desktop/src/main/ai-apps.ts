import { AppError } from '@postloom/core';
import { MAX_AI_APPS, type AiAppsStatus } from '@postloom/contracts';
import type { AiApp, Repositories } from '@postloom/db';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { IpcHandlers } from './ipc-router';
import { listen, type Listener, type Refusal } from './mcp/listener';
import { answerMessage } from './mcp/protocol';
import type { SpreadsheetFile } from './spreadsheet-file';

/** Settings keys: the master switch, and the port AI apps were given. */
const ON_KEY = 'aiAppsOn';
const PORT_KEY = 'aiAppsPort';
/** Days a line of activity is kept. */
const ACTIVITY_DAYS = 90;
const ACTIVITY_SHOWN = 50;
const MINUTE = 60_000;

type AiAppHandlers = Pick<IpcHandlers, Extract<keyof IpcHandlers, `aiapps:${string}`>>;

export interface AiAppsDeps {
  repos: Repositories;
  appVersion: string;
  pickSpreadsheetFile: () => Promise<SpreadsheetFile | null>;
  now?: () => number;
  /** A port to try the first time (tests choose their own). */
  newPort?: () => number;
}

/** A file's name and folder. Either kind of slash: a backup may come from another kind of computer. */
const placeOf = (path: string) => {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return { name: path.slice(cut + 1), folder: path.slice(0, Math.max(cut, 0)) };
};

const hashOf = (key: string) => createHash('sha256').update(key).digest('hex');
const sameHash = (a: string, b: string) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
const newKey = () => `postloom_${randomBytes(32).toString('base64url')}`;

/**
 * Settings → AI apps (ADR 0010): which AI apps may connect, and the local
 * address they connect to. The address exists only while the switch is on and
 * at least one connected app has a key.
 */
export function createAiApps({
  repos,
  appVersion,
  pickSpreadsheetFile,
  now = Date.now,
  // The range set aside for programs' own use.
  newPort = () => randomInt(49152, 65536),
}: AiAppsDeps) {
  const store = repos.aiApps;
  let listener: Listener | null = null;
  let blocked = false;
  let stopped = false;
  /** One change of the listener at a time. */
  let turn: Promise<unknown> = Promise.resolve();

  const appForKey = async (key: string): Promise<AiApp | null> => {
    const hash = hashOf(key);
    // Every app is compared, so the time taken says nothing about which is close.
    const matches = (await store.list()).filter(
      (app) => app.keyHash !== null && sameHash(app.keyHash, hash),
    );
    return matches[0] ?? null;
  };

  /** Refused connections are listed too, but a flood of them only once a minute each. */
  const lastRefused = new Map<string, number>();
  const refused = (why: Refusal, app: AiApp | null) => {
    const last = lastRefused.get(why);
    if (last !== undefined && last > now() - MINUTE) return;
    lastRefused.set(why, now());
    void store
      .record({ appName: app?.name ?? null, what: 'refused', detail: why })
      .catch((error: unknown) => {
        console.error('[ai-apps] activity not recorded', error);
      });
  };

  const open = async (port: number) =>
    listen<AiApp>(port, {
      appForKey,
      answer: async (app, message, version) => {
        await store.used(app.id);
        return answerMessage(message, version, {
          appVersion,
          onConnected: () => store.record({ appName: app.name, what: 'connected', detail: null }),
        });
      },
      onRefused: refused,
      now,
    });

  /** Opens or closes the local address to match the settings. */
  const settle = async () => {
    const wanted =
      !stopped &&
      (await repos.settings.get<boolean>(ON_KEY, false)) &&
      (await store.list()).some((app) => app.keyHash !== null);
    if (!wanted) {
      blocked = false;
      const closing = listener;
      listener = null;
      await closing?.close();
      return;
    }
    if (listener) return;
    const kept = await repos.settings.get<number | null>(PORT_KEY, null);
    // Once chosen the port stays, so the AI apps' settings stay right: never quietly another one.
    const ports = kept === null ? [newPort(), newPort(), newPort()] : [kept];
    for (const port of ports) {
      try {
        listener = await open(port);
        blocked = false;
        if (kept === null) await repos.settings.set(PORT_KEY, listener.port);
        return;
      } catch (error) {
        console.error('[ai-apps] could not listen', error);
      }
    }
    blocked = true;
  };
  const settleInTurn = () => {
    const next = turn.then(settle);
    turn = next.catch(() => undefined);
    return next;
  };

  const status = async (): Promise<AiAppsStatus> => {
    const apps = await store.list();
    return {
      on: await repos.settings.get<boolean>(ON_KEY, false),
      address: listener ? `http://127.0.0.1:${String(listener.port)}/mcp` : null,
      blocked,
      apps: await Promise.all(
        apps.map(async (app) => ({
          id: app.id,
          name: app.name,
          hasKey: app.keyHash !== null,
          seesPeople: app.seesPeople,
          lastUsedAt: app.lastUsedAt,
          files: (await store.files(app.id)).map((file) => ({
            id: file.id,
            ...placeOf(file.path),
          })),
        })),
      ),
      activity: await store.activity(ACTIVITY_SHOWN),
    };
  };

  const appNamed = async (id: string) => {
    const app = (await store.list()).find((one) => one.id === id);
    if (!app) throw new AppError({ code: 'NOT_FOUND', messageKey: 'errors.notFound' });
    return app;
  };

  const handlers: AiAppHandlers = {
    'aiapps:status': status,
    'aiapps:setOn': async ({ on }) => {
      await repos.settings.set(ON_KEY, on);
      await settleInTurn();
      return status();
    },
    'aiapps:connect': async ({ name }) => {
      const apps = await store.list();
      if (apps.length >= MAX_AI_APPS) {
        throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.tooManyAiApps' });
      }
      if (apps.some((app) => app.name.toLowerCase() === name.toLowerCase())) {
        throw new AppError({ code: 'VALIDATION_FAILED', messageKey: 'errors.aiAppNameTaken' });
      }
      const key = newKey();
      const id = await store.create(name, hashOf(key));
      await settleInTurn();
      return { id, key, status: await status() };
    },
    'aiapps:newKey': async ({ id }) => {
      await appNamed(id);
      const key = newKey();
      await store.setKey(id, hashOf(key));
      await settleInTurn();
      return { id, key, status: await status() };
    },
    'aiapps:setSeesPeople': async ({ id, on }) => {
      await store.setSeesPeople(id, on);
      return status();
    },
    'aiapps:addFile': async ({ id }) => {
      await appNamed(id);
      // Only the computer's own file picker names a file: never the screen, never an AI app.
      const picked = await pickSpreadsheetFile();
      if (picked?.path) await store.addFile(id, picked.path);
      return status();
    },
    'aiapps:removeFile': async ({ id, fileId }) => {
      await store.removeFile(id, fileId);
      return status();
    },
    'aiapps:remove': async ({ id }) => {
      await store.remove(id);
      await settleInTurn();
      return status();
    },
  };

  return {
    handlers,
    /** At start-up: tidies the activity list, and opens the address if it is switched on. */
    async start(): Promise<void> {
      await store.forgetActivityBefore(
        new Date(now() - ACTIVITY_DAYS * 24 * 60 * MINUTE).toISOString(),
      );
      await settleInTurn();
    },
    /** At quit. */
    async stop(): Promise<void> {
      stopped = true;
      await settleInTurn();
    },
  };
}

export type AiApps = ReturnType<typeof createAiApps>;
