import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/** Only programs on this computer can reach this address. */
const LOCAL_ADDRESS = '127.0.0.1';
const PATH = '/mcp';
export const MAX_BODY_BYTES = 1024 * 1024;
/** Wrong keys accepted in a minute before every wrong key is simply turned away. */
export const WRONG_KEYS_A_MINUTE = 10;
export const CALLS_A_MINUTE = 60;
const MINUTE = 60_000;

export type Refusal = 'host' | 'browser' | 'key' | 'tooManyKeys' | 'tooManyCalls';

export interface ListenerDeps<App extends { id: string }> {
  /** The AI app this key belongs to, looked up afresh for every request. */
  appForKey: (key: string) => Promise<App | null>;
  /** Answers one JSON message; null when there is nothing to say back. */
  answer: (
    app: App,
    message: unknown,
    version: string | undefined,
  ) => Promise<{ status: number; body: unknown }>;
  onRefused?: (why: Refusal, app: App | null) => void;
  now?: () => number;
}

export interface Listener {
  port: number;
  close: () => Promise<void>;
}

/** Counts what happened in the last minute, for one key each. */
function minuteCounter(now: () => number) {
  const seen = new Map<string, number[]>();
  const recent = (key: string) => (seen.get(key) ?? []).filter((at) => at > now() - MINUTE);
  return {
    count: (key: string) => recent(key).length,
    add: (key: string) => {
      seen.set(key, [...recent(key), now()]);
    },
  };
}

/**
 * The door AI apps come in by (ADR 0010 §2). Every request is checked in this
 * order, and refused before anything of the person's is touched: it must be
 * addressed to this computer, not come from a web page, be a small JSON POST,
 * and carry the key of an AI app that is still connected.
 */
export async function listen<App extends { id: string }>(
  port: number,
  { appForKey, answer, onRefused = () => undefined, now = Date.now }: ListenerDeps<App>,
): Promise<Listener> {
  const wrongKeys = minuteCounter(now);
  const calls = minuteCounter(now);

  const handle = async (request: IncomingMessage): Promise<Reply> => {
    const actualPort = portOf(server);
    // A web page can point a name of its own at this computer ("DNS rebinding"): only these two count.
    const host = request.headers.host;
    if (
      host !== `${LOCAL_ADDRESS}:${String(actualPort)}` &&
      host !== `localhost:${String(actualPort)}`
    ) {
      onRefused('host', null);
      return refuse(403);
    }
    // Browsers name the page a request comes from; AI apps have no page.
    if (request.headers.origin !== undefined || request.method === 'OPTIONS') {
      onRefused('browser', null);
      return refuse(403);
    }
    if (request.url !== PATH) return refuse(404);
    if (request.method !== 'POST') return refuse(405, { Allow: 'POST' });
    const type = (request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/json') return refuse(415);
    if (Number(request.headers['content-length'] ?? 0) > MAX_BODY_BYTES) {
      return refuse(413);
    }

    const key = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const app = key ? await appForKey(key) : null;
    if (!app) {
      // A right key still gets in, so one app with an old key can't shut the others out.
      const tooMany = wrongKeys.count('') >= WRONG_KEYS_A_MINUTE;
      if (!tooMany) wrongKeys.add('');
      onRefused(tooMany ? 'tooManyKeys' : 'key', null);
      return tooMany
        ? refuse(429, { 'Retry-After': '60' })
        : refuse(401, { 'WWW-Authenticate': 'Bearer' });
    }
    if (calls.count(app.id) >= CALLS_A_MINUTE) {
      onRefused('tooManyCalls', app);
      return refuse(429, { 'Retry-After': '60' });
    }
    calls.add(app.id);

    const body = await readBody(request);
    if (body === null) return refuse(413);
    let message: unknown;
    try {
      message = JSON.parse(body);
    } catch {
      const error = { code: -32700, message: 'Not valid JSON' };
      return { status: 400, body: { jsonrpc: '2.0', id: null, error } };
    }
    const version = request.headers['mcp-protocol-version'];
    return answer(app, message, Array.isArray(version) ? version[0] : version);
  };

  const server = createServer((request, response) => {
    handle(request)
      .catch((error: unknown) => {
        console.error('[ai-apps] request failed', error);
        return refuse(500);
      })
      .then((reply) => {
        write(response, reply);
      })
      .catch(() => response.destroy());
  });
  // Nobody can hold the door open: slow or idle connections are dropped.
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxConnections = 32;

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: LOCAL_ADDRESS, exclusive: true }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.on('error', (error) => {
    console.error('[ai-apps] listener', error);
  });
  return {
    port: portOf(server),
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

function portOf(server: Server): number {
  const address = server.address();
  return typeof address === 'object' && address ? address.port : 0;
}

/** The text of the request, or null when it is too long. */
async function readBody(request: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const SAFE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

interface Reply {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** Turns a request away without saying why, and without reading the rest of it. */
const refuse = (status: number, headers: Record<string, string> = {}): Reply => ({
  status,
  body: null,
  headers: { Connection: 'close', ...headers },
});

function write(response: ServerResponse, { status, body, headers }: Reply) {
  const type = body === null ? {} : { 'Content-Type': 'application/json' };
  response.writeHead(status, { ...SAFE_HEADERS, ...type, ...headers });
  response.end(body === null ? undefined : JSON.stringify(body));
}
