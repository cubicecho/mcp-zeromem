import { MODERN_PROTOCOL_VERSION } from '@cubicecho/mcp-host';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import {
  forgetResponseSchema,
  recallResponseSchema,
  serverStatusSchema,
  sessionsResponseSchema,
} from '@mcp-zeromem/shared';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';
import { SERVER_NAME } from './gateway/server.ts';
import { listen, OVER_HTTP, tempEngine, testConfig } from './test-support.ts';

let rig: ReturnType<typeof tempEngine>;

beforeEach(() => {
  rig = tempEngine();
});

afterEach(() => {
  rig.cleanup();
});

/** A 2025-era opening, as a raw body for the refusals the auth guard answers before the door. */
const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { capabilities: {}, clientInfo: { name: 'test', version: '0' } },
};

const SERVER_INFO = 'io.modelcontextprotocol/serverInfo';
const TOKEN = { authorization: 'Bearer test-token' };

const discover = {
  jsonrpc: '2.0',
  id: 1,
  method: 'server/discover',
  // The 2026-07-28 envelope: every request names its revision and the client's capabilities.
  params: {
    _meta: {
      'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL_VERSION,
      'io.modelcontextprotocol/clientCapabilities': {},
    },
  },
};

/**
 * POST a 2026-07-28 request to /mcp with the headers that revision requires.
 *
 * @param app - The app under test.
 * @param body - The JSON-RPC request, or a batch of them.
 * @returns The pending supertest request, so a caller can add headers.
 */
function modernPost(app: ReturnType<typeof buildApp>, body: { method: string } | { method: string }[]) {
  const method = Array.isArray(body) ? (body[0]?.method ?? '') : body.method;
  return request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('MCP-Protocol-Version', MODERN_PROTOCOL_VERSION)
    .set('Mcp-Method', method)
    .send(body);
}

describe('buildApp', () => {
  it('serves /api/status without a token', async () => {
    const app = buildApp({ engine: rig.engine, config: testConfig({ dataDir: rig.home }), appDistDir: '/nonexistent' });
    const res = await request(app).get('/api/status');
    expect(res.status).toBe(200);
    const status = serverStatusSchema.parse(res.body);
    expect(status.authEnabled).toBe(true);
    expect(status.engine).toMatchObject({ home: rig.home, turns: 0, sessions: 0 });
  });

  it('guards /mcp with the bearer token', async () => {
    const app = buildApp({ engine: rig.engine, config: testConfig({ dataDir: rig.home }), appDistDir: '/nonexistent' });
    const denied = await request(app).post('/mcp').send(initialize);
    expect(denied.status).toBe(401);
    const wrong = await request(app).post('/mcp').set('Authorization', 'Bearer nope').send(initialize);
    expect(wrong.status).toBe(401);
  });

  it.each(BOTH_ERAS)('serves a caller with the token, %s era', async (_era, connect) => {
    const app = buildApp({ engine: rig.engine, config: testConfig({ dataDir: rig.home }), appDistDir: '/nonexistent' });
    const served = await listen(app);
    try {
      const client = await connect(OVER_HTTP, { url: served.mcpUrl, headers: TOKEN });
      expect(client.getServerVersion()?.name).toBe(SERVER_NAME);
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toContain('zeromem_recall');
      const stats = await client.callTool({ name: 'zeromem_stats', arguments: {} });
      expect(stats.isError).toBeFalsy();
      await client.close();
    } finally {
      await served.close();
    }
  });

  it.each(BOTH_ERAS)('refuses a client without the token on its first real call, %s era', async (_era, connect) => {
    const app = buildApp({ engine: rig.engine, config: testConfig({ dataDir: rig.home }), appDistDir: '/nonexistent' });
    const served = await listen(app);
    try {
      // A 2026-era client may connect, since server/discover needs no key; a 2025-era one may not.
      const listed = connect(OVER_HTTP, { url: served.mcpUrl }).then((client) => client.listTools());
      await expect(listed).rejects.toThrow();
    } finally {
      await served.close();
    }
  });

  it('serves the REST routes the UI needs, behind the token', async () => {
    const app = buildApp({ engine: rig.engine, config: testConfig({ dataDir: rig.home }), appDistDir: '/nonexistent' });
    const auth = { Authorization: 'Bearer test-token' };
    expect((await request(app).get('/api/sessions')).status).toBe(401);

    const ingested = await request(app)
      .post('/api/ingest')
      .set(auth)
      .send({ turns: [{ session_id: 's1', speaker: 'user', text: 'Priya Raghunathan is based in Lisbon.', ts: 5 }] });
    expect(ingested.status).toBe(200);
    expect(ingested.body).toEqual({ indexed: 1, duplicates: 0, rejected: 0 });

    const sessions = await request(app).get('/api/sessions').set(auth);
    expect(sessionsResponseSchema.parse(sessions.body).sessions).toEqual([
      { session_id: 's1', turns: 1, first_ts: 5, last_ts: 5 },
    ]);
    const turns = await request(app).get('/api/sessions/s1/turns').set(auth);
    expect(turns.body.turns[0].text).toMatch(/Lisbon/);
    expect((await request(app).get('/api/sessions/nope/turns').set(auth)).status).toBe(404);

    const recalled = await request(app).post('/api/recall').set(auth).send({ query: 'where is Priya based?' });
    expect(recallResponseSchema.parse(recalled.body).evidence[0]?.turn.session_id).toBe('s1');
    const traced = await request(app).post('/api/recall/trace').set(auth).send({ query: 'where is Priya based?' });
    expect(traced.body.views.length).toBeGreaterThan(0);
    expect((await request(app).post('/api/recall').set(auth).send({ query: '' })).status).toBe(400);

    const forgotten = await request(app).delete('/api/sessions/s1').set(auth);
    expect(forgetResponseSchema.parse(forgotten.body)).toEqual({ session_id: 's1', removed: 1 });
    expect((await request(app).delete('/api/sessions/s1').set(auth)).status).toBe(404);
  });

  it('refuses the REST writes when read-only', async () => {
    const app = buildApp({
      engine: rig.engine,
      config: testConfig({ dataDir: rig.home, readOnly: true }),
      appDistDir: '/nonexistent',
    });
    const auth = { Authorization: 'Bearer test-token' };
    const ingested = await request(app)
      .post('/api/ingest')
      .set(auth)
      .send({ turns: [{ session_id: 's1', speaker: 'user', text: 'x' }] });
    expect(ingested.status).toBe(403);
    expect((await request(app).delete('/api/sessions/s1').set(auth)).status).toBe(403);
  });

  it('answers server/discover without a token, and nothing else', async () => {
    await rig.engine.ingestMany([{ session_id: 's1', speaker: 'user', text: 'Standup is at ten.', ts: 5 }]);
    await rig.engine.curateApply('r1', 'tester', [
      { op: 'brief', scope: '', text: 'Standup is at ten.', source_ids: [1], reason: 'first brief' },
    ]);
    const app = buildApp({ engine: rig.engine, config: testConfig({ dataDir: rig.home }), appDistDir: '/nonexistent' });

    const discovered = await modernPost(app, discover);
    expect(discovered.status).toBe(200);
    expect(discovered.body.result.supportedVersions).toContain(MODERN_PROTOCOL_VERSION);
    expect(discovered.body.result.capabilities.tools).toBeDefined();
    expect(discovered.body.result._meta[SERVER_INFO]).toMatchObject({ name: SERVER_NAME });
    // The brief is memory, so a caller without a token never gets it.
    expect(discovered.body.result.instructions).toBeUndefined();

    // A wrong token is no token: still a discover, still without the brief.
    const wrongToken = await modernPost(app, discover).set('Authorization', 'Bearer nope');
    expect(wrongToken.status).toBe(200);
    expect(wrongToken.body.result.instructions).toBeUndefined();

    const withToken = await modernPost(app, discover).set(TOKEN);
    expect(withToken.body.result.instructions).toContain('Standup is at ten.');

    expect((await modernPost(app, { ...discover, method: 'tools/list' })).status).toBe(401);
    expect((await modernPost(app, [discover])).status).toBe(401);
    // A 2025-era discover: no protocol header, no `_meta` envelope.
    const legacy = await request(app)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'server/discover' });
    expect(legacy.status).toBe(401);
    const get = await request(app)
      .get('/mcp')
      .set('Accept', 'text/event-stream')
      .set('MCP-Protocol-Version', MODERN_PROTOCOL_VERSION);
    expect(get.status).toBe(401);
  });

  it('serves a 2026-07-28 tools/list behind the token', async () => {
    const app = buildApp({ engine: rig.engine, config: testConfig({ dataDir: rig.home }), appDistDir: '/nonexistent' });
    const listed = await modernPost(app, { ...discover, method: 'tools/list' }).set(TOKEN);
    expect(listed.status).toBe(200);
    expect(listed.body.result.tools.map((tool: { name: string }) => tool.name)).toContain('zeromem_recall');
  });

  it.each(BOTH_ERAS)('leaves /mcp open when auth is disabled, %s era', async (_era, connect) => {
    const app = buildApp({
      engine: rig.engine,
      config: testConfig({ dataDir: rig.home, authToken: null }),
      appDistDir: '/nonexistent',
    });
    const served = await listen(app);
    try {
      const client = await connect(OVER_HTTP, { url: served.mcpUrl });
      expect((await client.listTools()).tools.length).toBeGreaterThan(0);
      await client.close();
    } finally {
      await served.close();
    }
  });
});
