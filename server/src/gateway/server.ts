import {
  createMcpServer,
  type McpServer,
  type McpServerFactory,
  ProtocolEra,
  ResourceTemplate,
} from '@cubicecho/mcp-host';
import type { StoredTurn } from '@mcp-zeromem/shared';
import { z } from 'zod';
import type { Config } from '../config.ts';
import type { ZeroMemEngine } from '../engine/index.ts';
import { errorChainMessage } from '../errors.ts';
import { SERVER_VERSION } from '../version.ts';
import { registerCuratorPrompts } from './prompts.ts';
import type { ToolDefinition } from './tool.ts';
import { curateTools } from './tools/curate.ts';
import { forgetTools } from './tools/forget.ts';
import { recallTools } from './tools/recall.ts';
import { rememberTools } from './tools/remember.ts';
import { sessionTools } from './tools/session.ts';
import { statsTools } from './tools/stats.ts';

export interface GatewayDeps {
  engine: ZeroMemEngine;
  config: Config;
  /** Serve the curator tools and prompts: the curator token, or everyone when configured. */
  curator?: boolean;
  /**
   * The standing brief of `config.scope`, read by the caller so building a
   * server stays synchronous. It goes out as the server's `instructions`,
   * which a client puts in context at initialize: no recall, no tool call.
   */
  brief?: StoredTurn | null;
}

/** What `zeromem://brief/{scope}` calls the unscoped store, which has no name of its own. */
export const UNSCOPED_BRIEF = '_';

/** A brief as a model should meet it: what it is, how old, and where the rest is. */
export function briefInstructions(brief: StoredTurn): string {
  const where = brief.scope ? `scope ${brief.scope}` : 'this memory';
  const day = new Date(brief.ts).toISOString().slice(0, 10);
  return [
    `Standing brief for ${where}, written by the memory's curator on ${day}. It summarises what earlier`,
    'conversations established; zeromem_recall has the turns behind it and whatever it leaves out or that',
    'came later.',
    '',
    brief.text,
  ].join('\n');
}

/**
 * Every tool this server serves, after the read-only gate.
 *
 * The listing is sent to the model before every request, so the surface stays
 * small and deliberate; see the plan for the six-tool budget. The curator's
 * tools are added only for the curator scope.
 *
 * `zeromem_read_session` is a sixth tool rather than a mode of recall: a model
 * holding a clipped hit has to find the way to the rest of it, and it does that
 * by name in the listing.
 */
export function allTools(deps: GatewayDeps): ToolDefinition[] {
  const { engine, config } = deps;
  const tools = [
    ...recallTools(engine, config),
    ...sessionTools(engine),
    ...rememberTools(engine, config),
    ...statsTools(engine),
    ...forgetTools(engine),
    ...(deps.curator ? curateTools(engine) : []),
  ];
  return deps.config.readOnly ? tools.filter((tool) => tool.kind === 'read') : tools;
}

/** The name clients show for this server. */
export const SERVER_NAME = 'mcp-zeromem';

/**
 * Describe the gateway once, as the factory the HTTP door and stdio build
 * instances from. Building an instance is cheap (the engine is shared and
 * opened once), so the HTTP door builds one per request.
 *
 * The factory reads nothing of the caller: a key-less `server/discover` is
 * answered from it too. That is why it declares its capabilities rather than
 * leaving them to the registrations, and why the brief, which is memory, is
 * only ever passed in by a caller that holds a key.
 *
 * @param deps - The engine, the config, whether to serve the curator surface, and the brief to send as instructions.
 * @returns The factory, for `createMcpHttpHandler`, `serveStdio` or an in-process connection.
 */
export function createGatewayFactory(deps: GatewayDeps): McpServerFactory {
  return createMcpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
    ...(deps.brief ? { instructions: briefInstructions(deps.brief) } : {}),
    capabilities: { tools: {}, resources: {}, ...(deps.curator ? { prompts: {} } : {}) },
    register: (server) => registerGateway(server, deps),
  });
}

/**
 * Build one instance for an in-process client on an `InMemoryTransport`,
 * which opens with the 2025-era handshake (the curator runner, the answer eval).
 *
 * @param deps - As for `createGatewayFactory`.
 * @returns An instance to `connect` to the server end of the transport.
 */
export function createInProcessServer(deps: GatewayDeps): ReturnType<McpServerFactory> {
  return createGatewayFactory(deps)({ era: ProtocolEra.Legacy });
}

/**
 * Register the tools, the brief resource and, for the curator scope, the
 * curator prompts on one fresh instance.
 *
 * @param server - The instance, fresh for each HTTP request or stdio connection.
 * @param deps - What to serve.
 */
function registerGateway(server: McpServer, deps: GatewayDeps): void {
  for (const tool of allTools(deps)) {
    const isRead = tool.kind === 'read';
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        // SDK 2 validates `arguments ?? {}`, so a tool with no inputs takes an empty object
        // schema and a call that carries no `arguments` at all still passes.
        inputSchema: z.object(tool.inputSchema),
        annotations: {
          readOnlyHint: isRead,
          destructiveHint: tool.destructive ?? false,
          // Re-remembering the same turns dedups by uuid, so every write here is idempotent.
          idempotentHint: true,
          // Everything is a local SQLite file; nothing reaches the network.
          openWorldHint: false,
        },
      },
      async (args: Record<string, unknown>) => {
        try {
          const result = await tool.run(args);
          // A string is already the text the tool means to send (recall's `text` format).
          const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
          return { content: [{ type: 'text' as const, text }] };
        } catch (err) {
          // A locked database or a malformed turn is something the model can
          // read and route around; tearing down the transport is not.
          return { content: [{ type: 'text' as const, text: errorChainMessage(err) }], isError: true };
        }
      },
    );
  }

  // A resource, not a seventh tool: a host that wants another scope's brief
  // (or this one's again, mid-session) reads it by URI.
  server.registerResource(
    'zeromem_brief',
    new ResourceTemplate('zeromem://brief/{scope}', { list: undefined }),
    {
      title: 'Standing brief',
      description: `The curator's standing brief of a scope, e.g. zeromem://brief/project:atlas; zeromem://brief/${UNSCOPED_BRIEF} for the unscoped store. Empty when the scope has none.`,
      mimeType: 'text/plain',
    },
    async (uri, variables) => {
      const given = decodeURIComponent(String(Array.isArray(variables.scope) ? variables.scope[0] : variables.scope));
      const brief = await deps.engine.brief(given === UNSCOPED_BRIEF ? '' : given);
      return { contents: [{ uri: uri.href, mimeType: 'text/plain', text: brief?.text ?? '' }] };
    },
  );

  if (deps.curator) {
    registerCuratorPrompts(server, { readOnly: deps.config.readOnly });
  }
}
