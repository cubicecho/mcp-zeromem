import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { RunningServer } from '@cubicecho/mcp-daemon';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import { type QueryResult, queryResultSchema } from '@mcp-zeromem/shared';
import type { Client } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ConnectEra, OVER_HTTP } from '../test-support.ts';
import { startDaemonServer } from './serve.ts';
import { sessionEndpoint, sessionFromQuery } from './session.ts';

const BRIDGE_TOKEN = 'bridge-token-for-tests';

let home: string;
let running: RunningServer | null;
const clients: Client[] = [];

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'mcp-zeromem-daemon-'));
  running = null;
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  await running?.close();
  rmSync(home, { recursive: true, force: true });
});

/** Starts the daemon's server on a temp store, as the session that spawned it would with `env`. */
async function start(env: NodeJS.ProcessEnv = {}): Promise<RunningServer> {
  running = await startDaemonServer({
    dataDir: home,
    port: 0,
    bridgeToken: BRIDGE_TOKEN,
    env: { ZEROMEM_EMBEDDER: 'hash', ...env },
    log: () => {},
  });
  return running;
}

/** A client of the daemon, as a bridge reaches it: a session's endpoint and a token. */
async function session(
  connect: ConnectEra,
  server: RunningServer,
  sessionEnv: NodeJS.ProcessEnv,
  token = BRIDGE_TOKEN,
): Promise<Client> {
  const url = `http://127.0.0.1:${server.port}${sessionEndpoint('/mcp', sessionEnv)}`;
  const client = await connect(OVER_HTTP, { url, headers: { authorization: `Bearer ${token}` } });
  clients.push(client);
  return client;
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  const content = result.content as Array<{ type: string; text?: string }>;
  return content.find((c) => c.type === 'text')?.text ?? '';
}

async function remember(client: Client, session_id: string, text: string): Promise<void> {
  const result = await client.callTool({
    name: 'zeromem_remember',
    arguments: { session_id, turns: [{ speaker: 'user', text, ts: 1_000 }] },
  });
  expect(result.isError).toBeFalsy();
}

async function recall(client: Client): Promise<QueryResult> {
  const result = await client.callTool({ name: 'zeromem_recall', arguments: { query: 'who owns billing' } });
  expect(result.isError).toBeFalsy();
  return queryResultSchema.parse(JSON.parse(textOf(result)));
}

const toolNames = async (client: Client) => (await client.listTools()).tools.map((tool) => tool.name);
const sessionsOf = (result: QueryResult) => result.evidence.map((item) => item.turn.session_id).sort();

describe.each(BOTH_ERAS)('the daemon server, %s era', (_era, connect) => {
  it('serves /mcp to the bridge token only', async () => {
    const server = await start();
    await expect(session(connect, server, {}, 'not-the-bridge-token')).rejects.toThrow();
    expect(await toolNames(await session(connect, server, {}))).toContain('zeromem_recall');
  });

  it('adds the curator tools for a session that asks for them, and for no other', async () => {
    // The spawning session's own flag must not reach the others.
    const server = await start({ ZEROMEM_CURATOR: 'true' });
    expect(await toolNames(await session(connect, server, {}))).not.toContain('zeromem_curate_apply');
    expect(await toolNames(await session(connect, server, { ZEROMEM_CURATOR: 'true' }))).toContain(
      'zeromem_curate_apply',
    );
  });

  it("reads each session's scope from its request, never the spawning session's environment", async () => {
    const server = await start({ ZEROMEM_SCOPE: 'project:spawner' });
    const atlas = await session(connect, server, { ZEROMEM_SCOPE: 'project:atlas' });
    const plain = await session(connect, server, {});
    await remember(atlas, 'a', 'Maya owns billing on Atlas.');
    await remember(plain, 'p', 'Ravi owns billing everywhere else.');

    expect(sessionsOf(await recall(atlas))).toEqual(['a']);
    expect(sessionsOf(await recall(plain))).toEqual(['a', 'p']);
    expect(sessionsOf(await recall(await session(connect, server, { ZEROMEM_SCOPE: 'project:spawner' })))).toEqual([]);
  });

  it('leaves out the conversation in progress of the session that asks', async () => {
    const server = await start();
    const plain = await session(connect, server, {});
    await remember(plain, 's1', 'Maya owns billing.');
    await remember(plain, 's2', 'Ravi owns billing now.');
    expect(sessionsOf(await recall(await session(connect, server, { ZEROMEM_SESSION_ID: 's1' })))).toEqual(['s2']);
    expect(sessionsOf(await recall(plain))).toEqual(['s1', 's2']);
  });
});

describe('session settings on the endpoint', () => {
  it('round-trips through the query string and leaves an empty session bare', () => {
    expect(sessionEndpoint('/mcp', { ZEROMEM_SCOPE: '  ', ZEROMEM_CURATOR: 'no' })).toBe('/mcp');
    const endpoint = sessionEndpoint('/mcp', {
      ZEROMEM_SCOPE: 'project:a b&c',
      ZEROMEM_SESSION_ID: 'sess-1',
      ZEROMEM_CURATOR: 'yes',
    });
    const query = Object.fromEntries(new URL(endpoint, 'http://x').searchParams);
    expect(sessionFromQuery(query)).toEqual({ scope: 'project:a b&c', sessionId: 'sess-1', curator: true });
    expect(sessionFromQuery({})).toEqual({ scope: null, sessionId: null, curator: false });
  });
});
