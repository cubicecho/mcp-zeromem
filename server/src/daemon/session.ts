/**
 * What one stdio session asks of a daemon that many sessions share.
 *
 * A stdio process used to read `ZEROMEM_SCOPE`, `ZEROMEM_SESSION_ID` and
 * `ZEROMEM_CURATOR` from its own environment. Behind the daemon, the process
 * that holds the store was spawned by whichever session came first, so its
 * environment says nothing about the others. Each bridge therefore puts its
 * own values in the query string of the endpoint it forwards to, and the
 * daemon reads them per request. Both halves live here so the names cannot
 * drift apart.
 */

/** The per-session settings a request carries. */
export interface SessionSettings {
  /** The scope read and written when a call names none; null for the unscoped store. */
  scope: string | null;
  /** The conversation in progress, which recall leaves out by default. */
  sessionId: string | null;
  /** Serve the curator tools and prompts to this session. */
  curator: boolean;
}

const Param = { Scope: 'scope', SessionId: 'session_id', Curator: 'curator' } as const;

const TRUTHY = new Set(['1', 'true', 'yes', 'on']);

function trimmed(value: string | undefined): string | null {
  const text = value?.trim();
  return text ? text : null;
}

/**
 * Builds the bridge's endpoint path from the session's environment.
 *
 * @param mcpPath - The daemon's MCP path.
 * @param env - The bridge process's environment.
 * @returns The path, with a query string when the session sets anything.
 */
export function sessionEndpoint(mcpPath: string, env: NodeJS.ProcessEnv): string {
  const query = new URLSearchParams();
  const scope = trimmed(env.ZEROMEM_SCOPE);
  const sessionId = trimmed(env.ZEROMEM_SESSION_ID);
  if (scope !== null) {
    query.set(Param.Scope, scope);
  }
  if (sessionId !== null) {
    query.set(Param.SessionId, sessionId);
  }
  if (TRUTHY.has(env.ZEROMEM_CURATOR?.trim().toLowerCase() ?? '')) {
    query.set(Param.Curator, '1');
  }
  const text = query.toString();
  return text ? `${mcpPath}?${text}` : mcpPath;
}

/**
 * Reads a request's session settings. Absent means unset, never the daemon's
 * own environment.
 *
 * @param query - The request's parsed query (Express's `req.query`).
 * @returns The settings.
 */
export function sessionFromQuery(query: Record<string, unknown>): SessionSettings {
  const one = (key: string): string | undefined => {
    const value = query[key];
    return typeof value === 'string' ? value : undefined;
  };
  return {
    scope: trimmed(one(Param.Scope)),
    sessionId: trimmed(one(Param.SessionId)),
    curator: TRUTHY.has(one(Param.Curator)?.trim().toLowerCase() ?? ''),
  };
}
