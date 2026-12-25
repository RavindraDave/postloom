import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRepositories, listBackups, openDatabase, type OpenedDatabase } from '@postloom/db';
import { ESLint } from 'eslint';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request, type OutgoingHttpHeaders, type Server } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAiApps, type AiApps } from './ai-apps';
import { CALLS_A_MINUTE, MAX_BODY_BYTES, WRONG_KEYS_A_MINUTE } from './mcp/listener';

let folder: string;
let opened: OpenedDatabase;
let repos: ReturnType<typeof createRepositories>;
let aiApps: AiApps;
let nowMs: number;
let picked: string | null;

const make = () =>
  createAiApps({
    repos,
    appVersion: '1.2.3',
    now: () => nowMs,
    // 0: any free port, so tests can run side by side.
    newPort: () => 0,
    pickSpreadsheetFile: () =>
      Promise.resolve(picked ? { name: 'x', bytes: new Uint8Array(), path: picked } : null),
  });

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'postloom-ai-'));
  opened = await openDatabase({
    file: join(folder, 'postloom.sqlite'),
    backupDir: join(folder, 'backups'),
  });
  repos = createRepositories(opened.db);
  nowMs = Date.parse('2026-12-25T09:00:00Z');
  picked = null;
  aiApps = make();
});
afterEach(async () => {
  await aiApps.stop();
  await opened.close();
  rmSync(folder, { recursive: true, force: true });
});

/** Switched on, with one app connected. */
async function connected(name = 'Helper') {
  await aiApps.handlers['aiapps:setOn']({ on: true });
  const { id, key, status } = await aiApps.handlers['aiapps:connect']({ name });
  if (!status.address) throw new Error('not listening');
  return { id, key, port: Number(new URL(status.address).port), address: status.address };
}

const PING = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });

/** A plain request, with exactly these headers. */
function call(
  port: number,
  headers: OutgoingHttpHeaders,
  { method = 'POST', path = '/mcp', body = PING, host = '127.0.0.1' } = {},
): Promise<{ status: number; body: string; headers: NodeJS.Dict<string | string[]> }> {
  return new Promise((resolve, reject) => {
    const sent = request(
      { host, port, path, method, headers: { 'Content-Type': 'application/json', ...headers } },
      (response) => {
        let text = '';
        response.on('data', (chunk: Buffer) => (text += chunk.toString()));
        response.on('end', () => {
          resolve({ status: response.statusCode ?? 0, body: text, headers: response.headers });
        });
      },
    );
    sent.on('error', reject);
    sent.end(method === 'POST' ? body : undefined);
  });
}
const bearer = (key: string) => ({ Authorization: `Bearer ${key}` });

it('listens only while switched on with an app connected, and only on this computer', async () => {
  expect(await aiApps.handlers['aiapps:status'](undefined)).toMatchObject({
    on: false,
    address: null,
  });
  // On, but nobody to let in: nothing listens yet.
  expect((await aiApps.handlers['aiapps:setOn']({ on: true })).address).toBeNull();
  const { key, port } = await connected();
  expect((await call(port, bearer(key))).status).toBe(200);
  const outside = Object.values(networkInterfaces())
    .flat()
    .find((address) => address && !address.internal && address.family === 'IPv4')?.address;
  if (outside) await expect(call(port, bearer(key), { host: outside })).rejects.toThrow();

  await aiApps.handlers['aiapps:setOn']({ on: false });
  await expect(call(port, bearer(key))).rejects.toThrow(/ECONNREFUSED/);
  // The same address again, so the AI app's settings stay right.
  const again = await aiApps.handlers['aiapps:setOn']({ on: true });
  expect(again.address).toBe(`http://127.0.0.1:${String(port)}/mcp`);
});

it('the official client connects, and finds no tools yet', async () => {
  const { key, address } = await connected();
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(address), {
      requestInit: { headers: bearer(key) },
    }),
  );
  expect(client.getServerVersion()).toMatchObject({ name: 'postloom', version: '1.2.3' });
  expect(await client.listTools()).toEqual({ tools: [] });
  await client.ping();
  await expect(client.callTool({ name: 'send' })).rejects.toThrow(/Unknown tool/);
  await client.close();
  const { apps, activity } = await aiApps.handlers['aiapps:status'](undefined);
  expect(apps[0]?.lastUsedAt).not.toBeNull();
  expect(activity).toMatchObject([{ appName: 'Helper', what: 'connected' }]);
});

it('turns away web pages, wrong names, wrong shapes and wrong sizes', async () => {
  const { key, port } = await connected();
  const right = bearer(key);
  const status = async (...request: Parameters<typeof call>) => (await call(...request)).status;

  for (const Host of ['evil.example', `evil.example:${String(port)}`, '127.0.0.1', '[::1]']) {
    expect(await status(port, { ...right, Host })).toBe(403);
  }
  expect(await status(port, { ...right, Host: `localhost:${String(port)}` })).toBe(200);
  for (const Origin of ['https://evil.example', 'null', `http://127.0.0.1:${String(port)}`]) {
    const refused = await call(port, { ...right, Origin });
    expect(refused.status).toBe(403);
    expect(Object.keys(refused.headers).join()).not.toMatch(/access-control/i);
  }
  expect(await status(port, right, { method: 'OPTIONS' })).toBe(403);
  expect(await status(port, right, { method: 'GET' })).toBe(405);
  expect(await status(port, right, { method: 'DELETE' })).toBe(405);
  expect(await status(port, right, { path: '/' })).toBe(404);
  expect(await status(port, { ...right, 'Content-Type': 'text/plain' })).toBe(415);
  expect(await status(port, { ...right, 'Content-Length': MAX_BODY_BYTES + 1 }, { body: '' })).toBe(
    413,
  );
  expect(
    await status(
      port,
      { ...right, 'Transfer-Encoding': 'chunked' },
      {
        body: ' '.repeat(MAX_BODY_BYTES + 1),
      },
    ).catch(() => 413),
  ).toBe(413);
  expect(await status(port, right, { body: 'not json' })).toBe(400);
  expect(await status(port, right, { body: '[]' })).toBe(400);
  expect(await status(port, { ...right, 'MCP-Protocol-Version': '1999-01-01' })).toBe(400);
});

it('needs the key of an app that is still connected', async () => {
  const { id, key, port } = await connected();
  const other = await aiApps.handlers['aiapps:connect']({ name: 'Other' });
  const status = async (headers: OutgoingHttpHeaders) => (await call(port, headers)).status;
  expect(await status({})).toBe(401);
  expect(await status({ Authorization: key })).toBe(401);
  expect(await status(bearer(`${key}x`))).toBe(401);

  const { key: replaced } = await aiApps.handlers['aiapps:newKey']({ id });
  expect(await status(bearer(key))).toBe(401);
  expect(await status(bearer(replaced))).toBe(200);
  await aiApps.handlers['aiapps:remove']({ id });
  expect(await status(bearer(replaced))).toBe(401);
  expect(await status(bearer(other.key))).toBe(200);
});

it('slows down guessing and flooding, without shutting out a right key', async () => {
  const { key, port } = await connected();
  for (let wrong = 0; wrong < WRONG_KEYS_A_MINUTE; wrong += 1) {
    expect((await call(port, bearer('wrong'))).status).toBe(401);
  }
  expect((await call(port, bearer('wrong'))).status).toBe(429);
  for (let right = 0; right < CALLS_A_MINUTE; right += 1) {
    expect((await call(port, bearer(key))).status).toBe(200);
  }
  expect((await call(port, bearer(key))).status).toBe(429);
  nowMs += 61_000;
  expect((await call(port, bearer(key))).status).toBe(200);
  expect((await call(port, bearer('wrong'))).status).toBe(401);
  // A flood fills the list with a line a minute, not one each.
  await vi.waitFor(async () => {
    expect((await repos.aiApps.activity(100)).map((line) => line.detail)).toEqual([
      'key',
      'tooManyCalls',
      'tooManyKeys',
      'key',
    ]);
  });
});

it('says so when another program has the address, and never moves to another', async () => {
  const { port } = await connected();
  await aiApps.stop();
  const squatter: Server = createServer();
  await new Promise<void>((resolve) => squatter.listen(port, '127.0.0.1', resolve));
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  aiApps = make();
  await aiApps.start();
  expect(await aiApps.handlers['aiapps:status'](undefined)).toMatchObject({
    on: true,
    blocked: true,
    address: null,
  });
  await new Promise((resolve) => squatter.close(resolve));
  const again = await aiApps.handlers['aiapps:setOn']({ on: true });
  expect(again).toMatchObject({
    blocked: false,
    address: `http://127.0.0.1:${String(port)}/mcp`,
  });
  quiet.mockRestore();
});

it('stores and shows no key, and leaves even its hash out of backups', async () => {
  const { key } = await connected();
  const status = JSON.stringify(await aiApps.handlers['aiapps:status'](undefined));
  expect(status).not.toContain(key);
  const hash = (await repos.aiApps.list())[0]!.keyHash!;
  expect(status).not.toContain(hash);
  opened.backupNow('manual');
  const file = listBackups(join(folder, 'backups')).find((one) => one.kind === 'manual')!.path;
  for (const secret of [key, hash]) expect(readFileSync(file).includes(secret)).toBe(false);
  const copy = new DatabaseSync(file, { readOnly: true });
  expect(copy.prepare('SELECT name, key_hash FROM agent_clients').all()).toEqual([
    { name: 'Helper', key_hash: null },
  ]);
  copy.close();
});

it('lets an app use only files the person picked, by name', async () => {
  const { id } = await connected();
  picked = join(folder, 'Private', 'customers.xlsx');
  await aiApps.handlers['aiapps:addFile']({ id });
  const status = await aiApps.handlers['aiapps:addFile']({ id });
  expect(status.apps[0]?.files).toEqual([
    { id: expect.any(String) as string, name: 'customers.xlsx' },
  ]);
  expect(JSON.stringify(status)).not.toContain('Private');
  picked = null;
  const file = (await aiApps.handlers['aiapps:addFile']({ id })).apps[0]!.files[0]!;
  const after = await aiApps.handlers['aiapps:removeFile']({ id, fileId: file.id });
  expect(after.apps[0]?.files).toEqual([]);
});

it('connects at most five apps, each with its own name', async () => {
  await connected('A');
  await expect(aiApps.handlers['aiapps:connect']({ name: 'a' })).rejects.toMatchObject({
    messageKey: 'errors.aiAppNameTaken',
  });
  for (const name of ['B', 'C', 'D', 'E']) await aiApps.handlers['aiapps:connect']({ name });
  await expect(aiApps.handlers['aiapps:connect']({ name: 'F' })).rejects.toMatchObject({
    messageKey: 'errors.tooManyAiApps',
  });
});

it('forgets activity after 90 days', async () => {
  await repos.aiApps.record({ appName: 'Helper', what: 'connected', detail: null });
  await aiApps.start();
  expect(await repos.aiApps.activity(10)).toHaveLength(1);
  nowMs = Date.now() + 91 * 24 * 60 * 60_000;
  await aiApps.start();
  expect(await repos.aiApps.activity(10)).toEqual([]);
});

it('the part that talks to AI apps may not import what can send or approve', async () => {
  const eslint = new ESLint({ cwd: join(import.meta.dirname, '../../../..') });
  const rules = (
    (await eslint.calculateConfigForFile(join(import.meta.dirname, 'mcp/protocol.ts'))) as {
      rules: Record<string, unknown>;
    }
  ).rules;
  const rule = JSON.stringify(rules['no-restricted-imports']);
  for (const what of ['../*', '@postloom/db', '@postloom/sending', '@postloom/email', 'electron']) {
    expect(rule).toContain(what);
  }
});
