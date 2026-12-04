import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

export interface AuthConfig {
  enabled: boolean;
  token: string | null;
}

const TRUTHY_ENV = new Set(['1', 'true', 'yes', 'on']);

/**
 * `SECURE_LOCAL_NET=true` disables bearer auth entirely for both /api and /mcp
 * — an escape hatch for running on a trusted local network without minting or
 * passing tokens.
 */
export function authDisabledByEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.SECURE_LOCAL_NET;
  return value !== undefined && TRUTHY_ENV.has(value.trim().toLowerCase());
}

/** Constant-time comparison that does not leak token length (compares sha256 digests). */
export function tokensEqual(a: string, b: string): boolean {
  const digestA = createHash('sha256').update(a).digest();
  const digestB = createHash('sha256').update(b).digest();
  return timingSafeEqual(digestA, digestB);
}

function bearerToken(header: string | undefined): string | undefined {
  return header?.match(/^Bearer\s+(.+)$/i)?.[1];
}

/**
 * What an MCP caller may see: the curator scope adds the curation tools and
 * prompt; the public scope, a caller with no valid token, may only discover.
 */
export type Scope = 'default' | 'curator' | 'public';

/** The 2026-07-28 method a client opens with to learn the server's versions and capabilities. */
const DISCOVER_METHOD = 'server/discover';

/**
 * Whether a parsed body is a `server/discover` request.
 *
 * @param body - The parsed JSON-RPC body.
 * @returns True for a single request naming `server/discover`.
 */
export function isDiscoverRequest(body: unknown): boolean {
  const isObject = typeof body === 'object' && body !== null && Array.isArray(body) === false;
  return isObject && 'method' in body && body.method === DISCOVER_METHOD;
}

/**
 * Bearer-token middleware for /mcp that also sets `res.locals.scope`. The
 * curator token opens /mcp on its own and grants the curator scope; the main
 * token (or no auth at all) grants the default scope. The curator token is
 * read per request because it can change from the Settings page.
 *
 * `server/discover` is open without a token, as the Server Card is: it tells
 * a client which versions and capabilities `/mcp` has, never what it holds.
 * Such a caller gets the public scope.
 */
export function createMcpAuthMiddleware(
  getAuth: () => AuthConfig,
  getCuratorToken: () => Promise<string | null>,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const provided = bearerToken(req.headers.authorization);
      const curatorToken = provided ? await getCuratorToken() : null;
      if (provided && curatorToken && tokensEqual(provided, curatorToken)) {
        res.locals.scope = 'curator' satisfies Scope;
        next();
        return;
      }
      const { enabled, token } = getAuth();
      const isMainToken = provided !== undefined && token !== null && tokensEqual(provided, token);
      const isRefused = enabled && isMainToken === false;
      if (isRefused && isDiscoverRequest(req.body)) {
        res.locals.scope = 'public' satisfies Scope;
        next();
        return;
      }
      if (enabled && !token) {
        res.status(401).json({ error: 'Auth is enabled but no token is configured' });
        return;
      }
      if (isRefused) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      res.locals.scope = 'default' satisfies Scope;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Bearer-token middleware for /api and /mcp. Skipped entirely when auth is
 * disabled; otherwise rejects with a 401 JSON envelope.
 */
export function createAuthMiddleware(getAuth: () => AuthConfig): RequestHandler {
  return (req, res, next) => {
    const { enabled, token } = getAuth();
    if (!enabled) {
      next();
      return;
    }
    if (!token) {
      res.status(401).json({ error: 'Auth is enabled but no token is configured' });
      return;
    }
    const provided = bearerToken(req.headers.authorization);
    if (!provided || !tokensEqual(provided, token)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  };
}
