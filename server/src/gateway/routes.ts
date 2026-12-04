import { AsyncLocalStorage } from 'node:async_hooks';
import type { StoredTurn } from '@mcp-zeromem/shared';
import { NodeStreamableHTTPServerTransport, toNodeHandler, toWebRequest } from '@modelcontextprotocol/node';
import { createMcpHandler, isInitializeRequest, isLegacyRequest } from '@modelcontextprotocol/server';
import { type Request, type Response, Router } from 'express';
import { isDiscoverRequest, type Scope } from '../auth.ts';
import type { CuratorSettingsStore } from '../curator.ts';
import { errorMessage } from '../errors.ts';
import { createGatewayServer, type GatewayDeps } from './server.ts';

/**
 * Streamable-HTTP MCP endpoint at `/mcp`. Stateless: a fresh `McpServer` per
 * request, torn down when the response closes. Nothing here is
 * session-scoped — the engine is the only state and it is shared — so there
 * is no reason to keep sessions around.
 *
 * Two eras share the endpoint. A 2026-07-28 request (it carries the protocol
 * version in `_meta`) goes to the SDK's `createMcpHandler`, which answers
 * `server/discover` itself. A 2025-era request keeps the transport it always
 * had: a stateless `NodeStreamableHTTPServerTransport` with JSON responses.
 *
 * `router.all` rather than `router.post`: clients open a GET for the SSE stream
 * and send a DELETE to end a session, and a POST-only mount answers those with
 * a 404 that looks like a broken server.
 */
export interface McpRouterDeps extends Omit<GatewayDeps, 'curator' | 'brief'> {
  curatorSettings: CuratorSettingsStore;
}

/** What one request's server serves, decided by the route before the SDK builds it. */
interface GatewayCall {
  curator: boolean;
  brief: StoredTurn | null;
}

/**
 * The `/mcp` router.
 *
 * @param deps - The engine, the config and the curator settings.
 * @returns The router; the curator tools go to the curator scope, or to every caller when the settings say so.
 */
export function createMcpRouter(deps: McpRouterDeps): Router {
  const router = Router();
  // The modern handler builds its server from a factory with no access to the
  // Express request, so the route hands the call over through the async context.
  const calls = new AsyncLocalStorage<GatewayCall>();
  const modern = toNodeHandler(
    createMcpHandler(
      () => {
        const call = calls.getStore();
        if (call === undefined) {
          throw new Error('an MCP server was built outside a /mcp request');
        }
        return createGatewayServer({ engine: deps.engine, config: deps.config, ...call });
      },
      { legacy: 'reject' },
    ),
    { onerror: (err) => console.warn(`[mcp] request failed: ${errorMessage(err)}`) },
  );

  router.all('/', async (req, res) => {
    const scope = (res.locals.scope as Scope | undefined) ?? 'default';
    const isLegacy = await isLegacyRequest(await toWebRequest(req, req.body), req.body);
    const call = await gatewayCall(deps, scope, req.body, isLegacy);
    if (isLegacy) {
      await serveLegacy(deps, call, req, res);
      return;
    }
    await calls.run(call, () => modern(req, res, req.body));
  });

  return router;
}

/**
 * Decide what one request's server serves.
 *
 * @param deps - The engine, the config and the curator settings.
 * @param scope - What the caller's token grants.
 * @param body - The parsed JSON-RPC body.
 * @param isLegacy - Whether the request is 2025-era traffic.
 * @returns Whether to serve the curator surface, and the brief to send as instructions.
 */
async function gatewayCall(deps: McpRouterDeps, scope: Scope, body: unknown, isLegacy: boolean): Promise<GatewayCall> {
  const isPublic = scope === 'public';
  const curator = scope === 'curator' || (isPublic === false && (await deps.curatorSettings.config()).expose_to_all);
  // Only the opening exchange carries the server's instructions (`initialize` in
  // 2025, `server/discover` in 2026), so only it pays for the read. A caller
  // without a token may discover the server, but the brief is memory: never theirs.
  const opensSession = isLegacy ? isInitializeRequest(body) : isDiscoverRequest(body);
  const isBriefWanted = opensSession && isPublic === false;
  const brief = isBriefWanted ? await deps.engine.brief(deps.config.scope ?? '') : null;
  return { curator, brief };
}

/**
 * Serve one 2025-era request on a stateless transport, as `/mcp` always has.
 *
 * @param deps - The engine and the config.
 * @param call - What this request's server serves.
 * @param req - The Express request, its body already parsed.
 * @param res - The Express response.
 * @returns Once the transport has answered.
 */
async function serveLegacy(deps: McpRouterDeps, call: GatewayCall, req: Request, res: Response): Promise<void> {
  const server = createGatewayServer({ engine: deps.engine, config: deps.config, ...call });
  const transport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    transport.close().catch((err: unknown) => console.warn(`[mcp] transport close failed: ${errorMessage(err)}`));
    server.close().catch((err: unknown) => console.warn(`[mcp] server close failed: ${errorMessage(err)}`));
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
