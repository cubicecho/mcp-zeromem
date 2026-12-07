import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { type Request, Router } from 'express';
import type { Scope } from '../auth.ts';
import type { CuratorSettingsStore } from '../curator.ts';
import type { SessionSettings } from '../daemon/session.ts';
import { errorMessage } from '../errors.ts';
import { createGatewayServer, type GatewayDeps } from './server.ts';

/**
 * Streamable-HTTP MCP endpoint at `/mcp`. Stateless: a fresh `McpServer` and
 * transport per request, torn down when the response closes. Nothing here is
 * session-scoped — the engine is the only state and it is shared — so there
 * is no reason to keep sessions around.
 *
 * `router.all` rather than `router.post`: clients open a GET for the SSE stream
 * and send a DELETE to end a session, and a POST-only mount answers those with
 * a 404 that looks like a broken server.
 */
export interface McpRouterDeps extends Omit<GatewayDeps, 'curator'> {
  curatorSettings: CuratorSettingsStore;
  /**
   * The settings the caller's session brings with each request, which replace
   * the config's `scope`, `sessionId` and `curator`. Only the local daemon
   * passes one: its stdio bridges are many sessions behind one process.
   */
  sessionOf?: (req: Request) => SessionSettings;
}

/** The curator tools are served to the curator scope, or to every caller when the settings say so. */
export function createMcpRouter(deps: McpRouterDeps): Router {
  const router = Router();

  router.all('/', async (req, res) => {
    const session = deps.sessionOf?.(req);
    const config = session ? { ...deps.config, ...session } : deps.config;
    const scope = (res.locals.scope as Scope | undefined) ?? 'default';
    const curator =
      scope === 'curator' || session?.curator === true || (await deps.curatorSettings.config()).expose_to_all;
    // Only `initialize` carries the server's instructions, so only it pays for the read.
    const brief = isInitializeRequest(req.body) ? await deps.engine.brief(config.scope ?? '') : null;
    const server = createGatewayServer({ engine: deps.engine, config, curator, brief });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      transport.close().catch((err: unknown) => console.warn(`[mcp] transport close failed: ${errorMessage(err)}`));
      server.close().catch((err: unknown) => console.warn(`[mcp] server close failed: ${errorMessage(err)}`));
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  return router;
}
