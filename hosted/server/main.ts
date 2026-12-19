import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import nextModule from 'next';
import { createHostedApp } from './app.js';
import { DataProtectionError } from 'whatsapp-mcp';
import { HostedConfigError, loadHostedConfig } from './config.js';

/** \`next\` is CommonJS; its default export is the server factory at runtime. */
const createNext = nextModule as unknown as typeof import('next/dist/server/next.js').default;

const log = (message: string) => console.error(`[hosted] ${message}`);

/** Directory holding hosted/package.json (works from server/*.ts under tsx and dist/server/*.js). */
function hostedRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i += 1) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg) && (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string }).name === '@whatsapp-mcp/hosted') return dir;
    dir = dirname(dir);
  }
  throw new Error('Could not locate the hosted app directory');
}

async function main(): Promise<void> {
  const config = loadHostedConfig();
  if (config.transport === 'fake' && config.nodeEnv === 'production') {
    log('WARNING: HOSTED_TRANSPORT=fake is for development, tests, and smoke checks only; set HOSTED_TRANSPORT=baileys for real users');
  }
  const app = await createHostedApp(config, { log });
  if (config.serveUi) {
    const dev = process.env.NODE_ENV !== 'production';
    const ui = createNext({ dev, dir: hostedRoot(), hostname: config.host, port: config.port });
    await ui.prepare();
    const handle = ui.getRequestHandler();
    app.setFallback((req, res) => handle(req, res));
    if (dev) {
      const upgrade = ui.getUpgradeHandler();
      app.server.on('upgrade', (req, socket, head) => void upgrade(req, socket, head));
    }
  }
  const address = await app.listen();
  log(`listening on http://${address.address}:${address.port} as ${config.appUrl} (mcp: ${config.resource}, transport: ${app.sessions.transportKind})`);
  if (config.reconnectOnBoot) {
    const count = await app.sessions.reconnectAll();
    if (count > 0) log(`reconnecting ${count} linked WhatsApp session(s)`);
  }

  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log(`${signal}: shutting down`);
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    app.close().then(
      () => process.exit(0),
      (error: unknown) => {
        log(`shutdown failed: ${String(error)}`);
        process.exit(1);
      },
    );
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

main().catch((error: unknown) => {
  log(
    error instanceof HostedConfigError
      ? `config error: ${error.message}`
      : error instanceof DataProtectionError
        ? `data protection error: ${error.message}`
        : `fatal: ${error instanceof Error ? error.stack : String(error)}`,
  );
  process.exit(1);
});
