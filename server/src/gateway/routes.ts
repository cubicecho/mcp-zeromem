import {
  createMcpHttpHandler,
  currentNodeRequest,
  isDiscoverRequest,
  type McpServerFactory,
  type NodeRequest,
} from '@cubicecho/mcp-host';
import type { StoredTurn } from '@mcp-zeromem/shared';
import { type Request, Router } from 'express';
import type { Scope } from '../auth.ts';
import type { Config } from '../config.ts';
import type { CuratorSettingsStore } from '../curator.ts';
import type { SessionSettings } from '../daemon/session.ts';
import { errorMessage } from '../errors.ts';
import { createGatewayFactory, type GatewayDeps } from './server.ts';

/**
 * Streamable-HTTP MCP endpoint at `/mcp`, through `@cubicecho/mcp-host`'s
 * door: 2026-07-28 clients per request, 2025-era clients without sessions,
 * on one URL. Nothing here is session-scoped (the engine is the only state,
 * and it is shared), so there is nothing to keep between requests.
 *
 * What a request is served depends on its caller (the curator surface, the
 * brief), so the route picks one of a few cached factories before the door
 * and hands it over keyed on the Node request.
 *
 * `router.all` rather than `router.post`: a 2025-era client also sends GET and
 * DELETE, and gets the door's 405 instead of Express's HTML 404.
 */
export interface McpRouterDeps extends Omit<GatewayDeps, 'curator' | 'brief'> {
  curatorSettings: CuratorSettingsStore;
  /**
   * The settings the caller's session brings with each request, which replace
   * the config's `scope`, `sessionId` and `curator`. Only the local daemon
   * passes one: its stdio bridges are many sessions behind one process.
   */
  sessionOf?: (req: Request) => SessionSettings;
}

/** The `/mcp` router, and the door's `close` for shutdown. */
export interface McpGateway {
  router: Router;
  /**
   * End in-flight 2026-era exchanges. Call it once, on shutdown, before the engine goes.
   *
   * @returns When they have ended.
   */
  close(): Promise<void>;
}

/** What one request's server serves, decided by the route before the door builds it. */
interface GatewayCall {
  curator: boolean;
  brief: StoredTurn | null;
  /** The config with the caller's session settings applied. */
  config: Config;
}

/**
 * How many factories the cache keeps. One per curator flag is all the HTTP
 * server needs; the daemon needs one per session it serves, and a session id
 * is new with every conversation, so the oldest are dropped.
 */
const MAX_FACTORIES = 64;

/** The 2025-era request a session opens with, and the only one that carries instructions in that era. */
const INITIALIZE_METHOD = 'initialize';

/**
 * Build the `/mcp` router.
 *
 * @param deps - The engine, the config and the curator settings.
 * @returns The router and its `close`; the curator tools go to the curator scope, or to every caller when the settings say so.
 */
export function createMcpGateway(deps: McpRouterDeps): McpGateway {
  const factoryFor = createFactoryCache(deps);
  // A request the route has not resolved (none should reach the door) gets the
  // public server: no brief, no curator surface.
  const publicFactory = factoryFor({ curator: false, brief: null, config: deps.config });
  const chosen = new WeakMap<NodeRequest, McpServerFactory>();
  const door = createMcpHttpHandler(
    (ctx) => {
      const request = currentNodeRequest();
      const factory = (request === undefined ? undefined : chosen.get(request)) ?? publicFactory;
      return factory(ctx);
    },
    {},
    (err) => console.warn(`[mcp] request failed: ${errorMessage(err)}`),
  );

  const router = Router();
  router.all('/', async (req, res) => {
    const scope = (res.locals.scope as Scope | undefined) ?? 'default';
    const session = deps.sessionOf?.(req);
    chosen.set(req, factoryFor(await gatewayCall(deps, scope, req.body, session)));
    await door(req, res);
  });

  return { router, close: () => door.close() };
}

/**
 * Decide what one request's server serves.
 *
 * @param deps - The engine, the config and the curator settings.
 * @param scope - What the caller's token grants.
 * @param body - The parsed JSON-RPC body.
 * @param session - The caller's session settings, when the route reads them.
 * @returns Whether to serve the curator surface, the brief to send as instructions, and the config to serve with.
 */
async function gatewayCall(
  deps: McpRouterDeps,
  scope: Scope,
  body: unknown,
  session: SessionSettings | undefined,
): Promise<GatewayCall> {
  const config = session === undefined ? deps.config : { ...deps.config, ...session };
  // A caller without a key may discover the server, but the brief is memory and
  // the curator surface is not theirs either.
  const isPublic = scope === 'public';
  if (isPublic) {
    return { curator: false, brief: null, config };
  }
  const curator =
    scope === 'curator' || session?.curator === true || (await deps.curatorSettings.config()).expose_to_all;
  // Only the opening exchange carries the server's instructions (`initialize` in
  // 2025, `server/discover` in 2026), so only it pays for the read.
  const opensSession = isInitializeRequest(body) || isDiscoverRequest(body);
  const brief = opensSession ? await deps.engine.brief(config.scope ?? '') : null;
  return { curator, brief, config };
}

/**
 * Whether a parsed body is a single 2025-era `initialize` request.
 *
 * @param body - The parsed JSON-RPC body.
 * @returns True for a single request naming `initialize`.
 */
function isInitializeRequest(body: unknown): boolean {
  const isObject = typeof body === 'object' && body !== null && Array.isArray(body) === false;
  return isObject && 'method' in body && body.method === INITIALIZE_METHOD;
}

/**
 * The factories `/mcp` serves from, each built once: `createMcpServer` is for
 * boot, not for every request. A factory is fixed to a curator flag and to the
 * session settings it serves (the scope and the session recall leaves out), so
 * they key the cache. Instructions are fixed per factory too, so a briefed
 * server keeps the factory of the last brief it saw, per key, and builds a new
 * one when the curator writes another. At most `MAX_FACTORIES` are kept, the
 * least recently used dropped first.
 *
 * @param deps - The engine.
 * @returns The factory for one call.
 */
function createFactoryCache(deps: McpRouterDeps): (call: GatewayCall) => McpServerFactory {
  const cache = new Map<string, { brief: StoredTurn | null; factory: McpServerFactory }>();
  return ({ curator, brief, config }) => {
    const key = JSON.stringify([curator, brief !== null, config.scope, config.sessionId]);
    const last = cache.get(key);
    const isSameBrief =
      last !== undefined &&
      (last.brief === brief || (last.brief?.text === brief?.text && last.brief?.ts === brief?.ts));
    if (last !== undefined && isSameBrief) {
      // Most recently used goes last, so the first key is the one to drop.
      cache.delete(key);
      cache.set(key, last);
      return last.factory;
    }
    const factory = createGatewayFactory({ engine: deps.engine, config, curator, brief });
    cache.delete(key);
    cache.set(key, { brief, factory });
    if (cache.size > MAX_FACTORIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) {
        cache.delete(oldest);
      }
    }
    return factory;
  };
}
