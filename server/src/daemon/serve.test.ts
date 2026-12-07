import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { RunningServer } from '@cubicecho/mcp-daemon';
import { type QueryResult, queryResultSchema } from '@mcp-zeromem/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startDaemonServer } from './serve.ts';
import { sessionEndpoint, sessionFromQuery } from './session.ts';

const BRIDGE_TOKEN = 'bridge-token-for-tests';

let home: string;
let running: RunningServer | null;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'mcp-zeromem-daemon-'));
  running = null;
});

afterEach(async () => {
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

/** One JSON-RPC call to `/mcp`, the way a bridge sends it. */
async function call(
  server: RunningServer,
  method: string,
  params: Record<string, unknown>,
  options: { endpoint?: string; token?: string | null } = {},
): Promise<{ status: number; result?: Record<string, unknown> }> {
  const token = options.token === undefined ? BRIDGE_TOKEN : options.token;
  const res = await fetch(`http://127.0.0.1:${server.port}${options.endpoint ?? '/mcp'}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (res.status !== 200) {
    return { status: res.status };
  }
  const body = (await res.json()) as { result: Record<string, unknown> };
  return { status: res.status, result: body.result };
}

async function toolNames(server: RunningServer, endpoint?: string): Promise<string[]> {
  const { result = {} } = await call(server, 'tools/list', {}, { endpoint });
  return (result.tools as Array<{ name: string }>).map((tool) => tool.name);
}

async function callTool(
  server: RunningServer,
  endpoint: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const { result = {} } = await call(server, 'tools/call', { name, arguments: args }, { endpoint });
  expect(result.isError).toBeFalsy();
  return (result.content as Array<{ text: string }>)[0]?.text ?? '';
}

async function recall(server: RunningServer, endpoint: string): Promise<QueryResult> {
  return queryResultSchema.parse(
    JSON.parse(await callTool(server, endpoint, 'zeromem_recall', { query: 'who owns billing' })),
  );
}

const sessionsOf = (result: QueryResult) => result.evidence.map((item) => item.turn.session_id).sort();

describe('the daemon server', () => {
  it('serves /mcp to the bridge token only', async () => {
    const server = await start();
    expect((await call(server, 'tools/list', {}, { token: null })).status).toBe(401);
    expect((await call(server, 'tools/list', {}, { token: 'not-the-bridge-token' })).status).toBe(401);
    expect(await toolNames(server)).toContain('zeromem_recall');
  });

  it('adds the curator tools for a session that asks for them, and for no other', async () => {
    const server = await start({ ZEROMEM_CURATOR: 'true' });
    expect(await toolNames(server)).not.toContain('zeromem_curate_apply');
    expect(await toolNames(server, sessionEndpoint('/mcp', { ZEROMEM_CURATOR: 'true' }))).toContain(
      'zeromem_curate_apply',
    );
  });

  it("reads each session's scope from its request, never the spawning session's environment", async () => {
    // The first session spawned the daemon with its own scope; it must not become everyone's default.
    const server = await start({ ZEROMEM_SCOPE: 'project:spawner' });
    const atlas = sessionEndpoint('/mcp', { ZEROMEM_SCOPE: 'project:atlas' });
    const plain = sessionEndpoint('/mcp', {});
    const remember = (endpoint: string, session_id: string, text: string) =>
      callTool(server, endpoint, 'zeromem_remember', { session_id, turns: [{ speaker: 'user', text, ts: 1_000 }] });

    await remember(atlas, 'a', 'Maya owns billing on Atlas.');
    await remember(plain, 'p', 'Ravi owns billing everywhere else.');

    expect(sessionsOf(await recall(server, atlas))).toEqual(['a']);
    expect(sessionsOf(await recall(server, plain))).toEqual(['a', 'p']);
    expect(sessionsOf(await recall(server, sessionEndpoint('/mcp', { ZEROMEM_SCOPE: 'project:spawner' })))).toEqual([]);
  });

  it('leaves out the conversation in progress of the session that asks', async () => {
    const server = await start();
    const plain = sessionEndpoint('/mcp', {});
    for (const [session_id, text] of [
      ['s1', 'Maya owns billing.'],
      ['s2', 'Ravi owns billing now.'],
    ]) {
      await callTool(server, plain, 'zeromem_remember', { session_id, turns: [{ speaker: 'user', text, ts: 1_000 }] });
    }
    expect(sessionsOf(await recall(server, sessionEndpoint('/mcp', { ZEROMEM_SESSION_ID: 's1' })))).toEqual(['s2']);
    expect(sessionsOf(await recall(server, plain))).toEqual(['s1', 's2']);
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
