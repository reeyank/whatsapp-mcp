#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { ConfigError, loadBridgeConfig, loadConfig } from './config.js';
import { createHttpApp, MCP_PATH, HEALTH_PATH } from './http/app.js';
import { bridgeTransports } from './stdio/bridge.js';
import { createTransport } from './transport/index.js';

const log = (message: string) => process.stderr.write(`[whatsapp-mcp] ${message}\n`);

async function serve(): Promise<void> {
  const config = loadConfig();
  mkdirSync(config.dataDir, { recursive: true });
  const transport = createTransport(config);
  const app = createHttpApp({ config, transport, log });
  const address = await app.listen();
  await transport.connect();
  const base = `http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}`;
  log(`listening on ${base} (mcp: ${MCP_PATH}, health: ${HEALTH_PATH}, transport: ${transport.kind})`);

  const shutdown = async (signal: string) => {
    log(`received ${signal}, shutting down`);
    await transport.disconnect().catch(() => {});
    await app.close().catch(() => {});
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

async function stdio(): Promise<void> {
  const { url, token } = loadBridgeConfig();
  const remote = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  const bridge = await bridgeTransports(new StdioServerTransport(), remote, (error) => log(`bridge: ${error.message}`));
  await bridge.closed;
}

const usage = `Usage: whatsapp-mcp <command>

Commands:
  serve   Run the HTTP MCP server (Streamable HTTP at ${MCP_PATH}, health at ${HEALTH_PATH})
  stdio   Bridge stdio MCP clients to a running server (WHATSAPP_MCP_URL, WHATSAPP_MCP_TOKEN)
`;

const command = process.argv[2];
const run = command === 'serve' ? serve : command === 'stdio' ? stdio : undefined;
if (!run) {
  process.stderr.write(usage);
  process.exit(command ? 1 : 0);
} else {
  run().catch((error: unknown) => {
    log(error instanceof ConfigError ? `config error: ${error.message}` : String(error instanceof Error ? error.stack : error));
    process.exit(1);
  });
}
