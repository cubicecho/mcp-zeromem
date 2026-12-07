#!/usr/bin/env node
import path from 'node:path';
import { type AppValues, DAEMON_DEFAULTS, defaultStateDir, runCli } from '@cubicecho/mcp-daemon';
import { sessionEndpoint } from './daemon/session.ts';
import { errorChainMessage } from './errors.ts';
import { SERVER_VERSION } from './version.ts';

// The bin: `mcp-zeromem` with no command is a stdio MCP server, bridged to a
// local daemon that owns the store and is started on first use. Every session
// in every client shares that one daemon, so the store's indexes are loaded
// once, and they stay loaded when the sessions close. `serve` runs the
// daemon's server in the foreground; `daemon start|stop|status` manage it.
//
// stdout is the MCP channel here: nothing in this file may write to it.

/** The folder under ~/.local/state the daemon's lock, state and log go in. */
const STATE_APP_NAME = 'mcp-zeromem';

/** A first start may download the ONNX model or migrate the store. */
const START_TIMEOUT_MS = 120_000;

/**
 * Reads the store from the flags.
 *
 * @param values - The parsed flags.
 * @returns `--data-dir`, else `DATA_DIR`, else `ZEROMEM_HOME`, else `./data`, made absolute.
 */
function dataDirOf(values: AppValues): string {
  const flag = values['data-dir'];
  const given = typeof flag === 'string' ? flag : (process.env.DATA_DIR ?? process.env.ZEROMEM_HOME ?? './data');
  return path.resolve(given.trim());
}

runCli({
  name: 'mcp-zeromem',
  version: SERVER_VERSION,
  options: { 'data-dir': { type: 'string', short: 'd' } },
  stateDir: (values) => defaultStateDir(STATE_APP_NAME, dataDirOf(values)),
  // Runs in the bridge: this session's scope, session and curator flag travel with each request.
  endpoint: () => sessionEndpoint(DAEMON_DEFAULTS.mcpPath, process.env),
  settings: { startTimeoutMs: START_TIMEOUT_MS },
  serve: async ({ host, port, bridgeToken }, values) => {
    // Imported here, not at the top: a bridge never opens the store, so it never loads the addon.
    const { startDaemonServer } = await import('./daemon/serve.ts');
    return startDaemonServer({
      dataDir: dataDirOf(values),
      host,
      port,
      bridgeToken,
      log: (line) => console.error(line),
    });
  },
})
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    console.error(`mcp-zeromem: ${errorChainMessage(err)}`);
    process.exit(1);
  });
