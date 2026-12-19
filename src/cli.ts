#!/usr/bin/env node
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { ConfigError, loadBridgeConfig, loadConfig } from './config.js';
import { DataProtectionError } from './security/index.js';
import { HEALTH_PATH, MCP_PATH } from './http/app.js';
import { startServer } from './serve.js';
import { bridgeTransports } from './stdio/bridge.js';

const log = (message: string) => process.stderr.write(`[whatsapp-mcp] ${message}\n`);

async function serve(): Promise<void> {
  const config = loadConfig();
  const running = await startServer(config, { log });

  const shutdown = async (signal: string) => {
    log(`received ${signal}, shutting down`);
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    await running.close();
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
    log(
      error instanceof ConfigError
        ? `config error: ${error.message}`
        : error instanceof DataProtectionError
          ? `data protection error: ${error.message}`
          : String(error instanceof Error ? error.stack : error),
    );
    process.exit(1);
  });
}
