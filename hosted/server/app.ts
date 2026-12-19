import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ClientMetadataResourceFetch } from '@better-auth/oauth-provider';
import { hostHeaderValidation, toNodeHandler as toNodeMcpHandler } from '@modelcontextprotocol/node';
import { toNodeHandler as toNodeAuthHandler } from 'better-auth/node';
import { sql, type Dialect } from 'kysely';
import { createMediaFetcher, type MediaFetcher } from 'whatsapp-mcp';
import { createApi } from './api.js';
import { createAuth, migrateAuth, type HostedAuth } from './auth.js';
import { AUTH_BASE_PATH, HEALTH_PATH, HOSTED_VERSION, MCP_PATH, type HostedConfig } from './config.js';
import { createAppDb, createPostgresDialect, migrateAppDb, revokeUserOAuthGrants, type AppDb } from './db.js';
import { HostedDataProtection } from './data-protection.js';
import { createEmailSender, type EmailSender } from './email.js';
import { createUserLimiters, type UserLimiters } from './limits.js';
import { createMcpEndpoint, mcpBodyLimit } from './mcp.js';
import { baileysTransportFactory, fakeTransportFactory, SessionManager, type TransportFactory } from './sessions.js';

export type NodeRequestHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void;

export interface HostedAppDeps {
  /** Database dialect; defaults to PostgreSQL at DATABASE_URL. Tests pass PGlite. */
  dialect?: Dialect;
  transportFactory?: TransportFactory;
  fetchClientMetadata?: ClientMetadataResourceFetch;
  fetchMedia?: MediaFetcher;
  /** Injected in tests; defaults to SMTP or the non-production log sender. */
  emailSender?: EmailSender;
  /** Serves everything the API does not (the Next.js UI). */
  fallback?: NodeRequestHandler;
  log?: (message: string) => void;
}

export interface HostedApp {
  config: HostedConfig;
  server: Server;
  auth: HostedAuth;
  db: AppDb;
  sessions: SessionManager;
  limiters: UserLimiters;
  dataProtection: HostedDataProtection;
  /** Replace the fallback handler (the Next.js request handler is attached after it prepares). */
  setFallback(handler: NodeRequestHandler | undefined): void;
  listen(): Promise<AddressInfo>;
  close(): Promise<void>;
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** Better Auth endpoints that must send an email; refused in production when no mailer is configured. */
const EMAIL_FLOW_PATHS = new Set([
  `${AUTH_BASE_PATH}/request-password-reset`,
  `${AUTH_BASE_PATH}/send-verification-email`,
  `${AUTH_BASE_PATH}/change-email`,
]);

/** Public OAuth/MCP endpoints that browser-based MCP clients call cross-origin (no cookies involved). */
const CORS_PATHS = new Set([
  MCP_PATH,
  `${AUTH_BASE_PATH}/oauth2/token`,
  `${AUTH_BASE_PATH}/oauth2/register`,
  `${AUTH_BASE_PATH}/oauth2/revoke`,
  `${AUTH_BASE_PATH}/jwks`,
]);

/**
 * Build the hosted server: migrations, Better Auth, per-user session manager,
 * OAuth-protected /mcp, dashboard API, health, and an optional UI fallback.
 */
export async function createHostedApp(config: HostedConfig, deps: HostedAppDeps = {}): Promise<HostedApp> {
  const log = deps.log ?? (() => {});
  const dialect = deps.dialect ?? createPostgresDialect(config.databaseUrl, config.databasePoolMax);
  const db = createAppDb(dialect);
  const emailSender = deps.emailSender ?? createEmailSender(config.email, (message) => log(message));
  const authDeps = {
    dialect,
    fetchClientMetadata: deps.fetchClientMetadata,
    emailSender,
    revokeOAuthGrants: (userId: string) => revokeUserOAuthGrants(db, userId),
  };
  const dataProtection = new HostedDataProtection({
    dataRoot: config.dataDir,
    masterKey: config.dataEncryption.key,
    masterKeyId: config.dataEncryption.keyId,
    retention: { maxAgeMs: config.retention.maxAgeMs, maxMessages: config.retention.maxMessages },
    log,
  });
  try {
    await migrateAuth(config, authDeps);
    await migrateAppDb(db);
    await dataProtection.prepareAllUsers();
  } catch (error) {
    await db.destroy().catch(() => {});
    throw error;
  }
  const auth = createAuth(config, authDeps);
  const factory = deps.transportFactory ?? (config.transport === 'fake' ? fakeTransportFactory() : baileysTransportFactory());
  const sessions = new SessionManager({
    dataRoot: config.dataDir,
    factory,
    maxSessions: config.limits.maxSessions,
    prepareUser: async (userId) => {
      dataProtection.prepareUser(userId);
    },
    openStore: (userId, dir) => dataProtection.openStore(userId, dir),
    createAuthFactory: (userId) => dataProtection.createAuthFactory(userId),
    retentionSweepIntervalMs: config.retention.sweepIntervalMs,
    log,
  });
  const limiters = createUserLimiters(config.limits);
  const fetchMedia = deps.fetchMedia ?? createMediaFetcher({ maxBytes: config.limits.mediaMaxBytes });

  const mcp = createMcpEndpoint({ config, auth, db, sessions, limiters, fetchMedia, log });
  const api = createApi({ config, auth, db, sessions, limiters, log });

  const authNode = toNodeAuthHandler(auth);
  const mcpNode = toNodeMcpHandler(mcp, {
    maxRequestBodySize: mcpBodyLimit(config.limits.mediaMaxBytes),
    onerror: (error) => log(`mcp adapter error: ${error.message}`),
  });
  const apiNode = toNodeMcpHandler({ fetch: api }, { maxRequestBodySize: 64 * 1024 });
  const production = config.nodeEnv === 'production';
  const baseValidateHost = hostHeaderValidation([
    ...new Set([new URL(config.appUrl).hostname, ...config.allowedHosts, ...(production ? [] : LOOPBACK_HOSTS)]),
  ]);
  const validateHost = (req: IncomingMessage, res: ServerResponse): boolean => {
    if (production && isLoopbackAddress(req.socket.remoteAddress) && LOOPBACK_HOSTS.includes(hostnameOf(req.headers.host))) return true;
    return baseValidateHost(req, res);
  };
  if (production && emailSender.kind === 'unconfigured') {
    log('email delivery is not configured; password reset and verification requests will fail until SMTP is set');
  }
  let fallback = deps.fallback;

  const health = async (): Promise<{ status: number; body: Record<string, unknown> }> => {
    let database = 'ok';
    try {
      await sql`select 1`.execute(db);
    } catch {
      database = 'unavailable';
    }
    return {
      status: database === 'ok' ? 200 : 503,
      body: {
        ok: database === 'ok',
        name: 'whatsapp-mcp-hosted',
        version: HOSTED_VERSION,
        database,
        transport: sessions.transportKind,
        dataEncryption: 'ok',
        activeSessions: sessions.activeCount,
      },
    };
  };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://local').pathname;
    if (!validateHost(req, res)) return;

    if (path === HEALTH_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      const { status, body } = await health();
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
      return;
    }

    if (CORS_PATHS.has(path) || path.startsWith('/.well-known/')) {
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-expose-headers', 'www-authenticate, mcp-session-id, mcp-protocol-version, retry-after');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers':
            'authorization, content-type, dpop, mcp-protocol-version, mcp-session-id, last-event-id, accept',
          'access-control-max-age': '600',
        });
        res.end();
        return;
      }
    }

    if (production && emailSender.kind === 'unconfigured' && EMAIL_FLOW_PATHS.has(path)) {
      res.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: 'email_unavailable', message: 'Email delivery is not configured on this server' }));
      return;
    }

    if (path.startsWith('/.well-known/') || path === AUTH_BASE_PATH || path.startsWith(`${AUTH_BASE_PATH}/`)) {
      await authNode(req, res);
      return;
    }

    if (path === MCP_PATH) {
      await mcpNode(req, res);
      return;
    }

    if (path === '/api' || path.startsWith('/api/')) {
      await apiNode(req, res);
      return;
    }

    if (fallback) {
      await fallback(req, res);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  }

  const server = createServer((req, res) => {
    void Promise.resolve(route(req, res)).catch((error: unknown) => {
      log(`request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal_error' }));
    });
  });

  let closing: Promise<void> | null = null;
  return {
    config,
    server,
    auth,
    db,
    sessions,
    limiters,
    dataProtection,
    setFallback: (handler) => {
      fallback = handler;
    },
    listen: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, config.host, () => {
          server.off('error', reject);
          resolve(server.address() as AddressInfo);
        });
      }),
    close: () =>
      (closing ??= (async () => {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
        await mcp.close().catch((error: unknown) => log(`mcp close failed: ${String(error)}`));
        await sessions.closeAll();
        await db.destroy().catch((error: unknown) => log(`db close failed: ${String(error)}`));
        emailSender.close();
      })()),
  };
}

function hostnameOf(hostHeader: string | undefined): string {
  const host = (hostHeader ?? '').trim().toLowerCase();
  if (!host) return '';
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return end === -1 ? host : host.slice(0, end + 1);
  }
  return host.split(':')[0] ?? '';
}

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return address === '::1' || /^127\./.test(address) || /^::ffff:127\./.test(address);
}
