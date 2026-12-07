import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RunningServer } from '@cubicecho/mcp-daemon';
import express from 'express';
import { createAuthMiddleware } from '../auth.ts';
import { type Config, loadConfig } from '../config.ts';
import { CuratorSettingsStore } from '../curator.ts';
import { EmbedWorker } from '../engine/embed-worker.ts';
import { ZeroMemEngine } from '../engine/index.ts';
import { createMcpGateway } from '../gateway/routes.ts';
import { sessionFromQuery } from './session.ts';

/** How the daemon's server is started. */
export interface DaemonServerOptions {
  /** The store, absolute. */
  dataDir: string;
  /** The address to listen on; loopback when undefined. */
  host?: string;
  /** The port; any free one when undefined or 0. */
  port?: number;
  /** The only credential `/mcp` accepts: the one the daemon's bridges send. */
  bridgeToken: string;
  /** The environment to read the rest of the config from. */
  env?: NodeJS.ProcessEnv;
  /** Writes progress lines. */
  log: (line: string) => void;
}

/**
 * The config the daemon runs with. The per-session settings are cleared: the
 * daemon inherits the environment of whichever session spawned it, and that
 * session's scope must not become every other session's default.
 */
export function daemonConfig(dataDir: string, env: NodeJS.ProcessEnv): Config {
  // The bridge token guards /mcp, so the HTTP server's token requirement does not apply.
  const config = loadConfig({ ...env, DATA_DIR: dataDir }, { transport: 'stdio' });
  return { ...config, scope: null, sessionId: null, curator: false };
}

/**
 * Opens the store and serves `/mcp` to the local stdio bridges: the one
 * process that owns the store while it runs as the daemon. No admin UI, no
 * `/api` and no LAN discovery, which stay with the HTTP server.
 *
 * @param options - Where the store is and how to listen.
 * @returns The server, once it listens.
 */
export async function startDaemonServer(options: DaemonServerOptions): Promise<RunningServer> {
  const config = daemonConfig(options.dataDir, options.env ?? process.env);
  const engine = ZeroMemEngine.open(config.dataDir, {
    embedder: config.embedder,
    allowEmbedderSwitch: config.allowEmbedderSwitch,
    remoteEmbedder: config.remoteEmbedder,
    embeddingApiKey: config.embeddingApiKey,
    // The one process on this store: it may wait on an endpoint, as the HTTP server does.
    followRemote: true,
  });
  // Pays for opening the store before the first session waits on it.
  const stats = await engine.stats();
  const worker = new EmbedWorker(engine);
  if (!config.readOnly) {
    worker.start();
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16mb' }));
  const bridgeOnly = createAuthMiddleware(() => ({ enabled: true, token: options.bridgeToken }));
  const mcp = createMcpGateway({
    engine,
    config,
    curatorSettings: new CuratorSettingsStore(engine, config.curatorToken),
    sessionOf: (req) => sessionFromQuery(req.query as Record<string, unknown>),
  });
  app.use('/mcp', bridgeOnly, mcp.router);

  const server = await new Promise<Server>((resolve, reject) => {
    const listening = app.listen(options.port ?? 0, options.host ?? '127.0.0.1', (err?: Error) =>
      err ? reject(err) : resolve(listening),
    );
  });
  server.keepAliveTimeout = config.keepAliveTimeoutMs;
  const { port } = server.address() as AddressInfo;
  options.log(
    `mcp-zeromem daemon on port ${port} (store: ${config.dataDir}, ${stats.turns} turns, embedder: ${stats.embedder ?? 'none'}${config.readOnly ? ', read-only' : ''})`,
  );

  return {
    port,
    close: async () => {
      server.close();
      // Before the connections go, so in-flight exchanges end cleanly.
      await mcp.close();
      server.closeAllConnections();
      await worker.stop();
    },
  };
}
