import { requireMcpAuth } from '@better-auth/mcp';
import { createMcpHandler, type AuthInfo } from '@modelcontextprotocol/server';
import { createMcpServer, TransportError, type MediaFetcher, type WhatsAppTransport } from 'whatsapp-mcp';
import type { HostedAuth } from './auth.js';
import { SCOPE_READ, SCOPE_SEND, type HostedConfig } from './config.js';
import { getSettings, userExists, type AppDb } from './db.js';
import type { UserLimiters } from './limits.js';
import { SessionCapacityError, type SessionManager } from './sessions.js';

export interface McpEndpointDeps {
  config: HostedConfig;
  auth: HostedAuth;
  db: AppDb;
  sessions: SessionManager;
  limiters: UserLimiters;
  fetchMedia: MediaFetcher;
  log: (message: string) => void;
}

export interface HostedPrincipal {
  userId: string;
  clientId: string | null;
  scopes: Set<string>;
  sendEnabled: boolean;
}

/** Request body cap: base64 media up to mediaMaxBytes plus JSON-RPC overhead, never below 4 MiB. */
export function mcpBodyLimit(mediaMaxBytes: number): number {
  return Math.max(4 * 1024 * 1024, Math.ceil(mediaMaxBytes / 3) * 4 + 1024 * 1024);
}

/**
 * `POST /mcp`: verifies the Better Auth access token (signature, issuer,
 * audience = this resource, expiry, `whatsapp:read` scope), then serves a
 * fresh stateless MCP server bound to the token subject's own session.
 */
export function createMcpEndpoint(deps: McpEndpointDeps): { fetch: (request: Request) => Promise<Response>; close: () => Promise<void> } {
  const { config, sessions, limiters, log } = deps;

  const handler = createMcpHandler(
    async (ctx) => {
      const principal = ctx.authInfo?.extra?.principal as HostedPrincipal | undefined;
      if (!principal) throw new Error('MCP request reached the server without a verified principal');
      const session = await sessions.acquire(principal.userId);
      const canSend = principal.sendEnabled && principal.scopes.has(SCOPE_SEND);
      return createMcpServer({
        config: { readOnly: !canSend, dataDir: session.dir, mediaMaxBytes: config.limits.mediaMaxBytes },
        transport: guardTransport(session.transport, principal.userId, deps),
        store: session.store,
        fetchMedia: deps.fetchMedia,
        saveMediaToDisk: false,
        log: (message) => log(`[${principal.userId}] ${message}`),
      });
    },
    {
      maxRequestBodySize: mcpBodyLimit(config.limits.mediaMaxBytes),
      onerror: (error) => log(`mcp error: ${error.message}`),
    },
  );

  const protectedHandler = requireMcpAuth(
    deps.auth,
    async (request, claims) => {
      const userId = typeof claims.sub === 'string' ? claims.sub : '';
      if (!userId) return jsonRpcError(401, 'Token has no subject');
      if (!(await userExists(deps.db, userId))) {
        return jsonRpcError(401, 'Token subject no longer exists', {
          'www-authenticate': `Bearer error="invalid_token", resource_metadata="${config.appUrl}/.well-known/oauth-protected-resource/mcp"`,
        });
      }
      const retryMs = limiters.mcp.take(userId);
      if (retryMs > 0) {
        return jsonRpcError(429, 'Too many MCP requests; slow down', { 'retry-after': String(Math.ceil(retryMs / 1000)) });
      }
      try {
        await sessions.acquire(userId);
      } catch (error) {
        if (error instanceof SessionCapacityError) return jsonRpcError(503, error.message, { 'retry-after': '60' });
        throw error;
      }
      const scopes = new Set(typeof claims.scope === 'string' ? claims.scope.split(' ').filter(Boolean) : []);
      const settings = await getSettings(deps.db, userId);
      const clientId = typeof claims.azp === 'string' ? claims.azp : typeof claims.client_id === 'string' ? claims.client_id : null;
      const principal: HostedPrincipal = { userId, clientId, scopes, sendEnabled: settings.sendEnabled };
      const authInfo: AuthInfo = {
        token: '[redacted]',
        clientId: clientId ?? 'unknown',
        scopes: [...scopes],
        expiresAt: typeof claims.exp === 'number' ? claims.exp : undefined,
        resource: new URL(config.resource),
        extra: { principal },
      };
      return handler.fetch(request, { authInfo });
    },
    {
      issuer: config.appUrl,
      resource: config.resource,
      requiredScopes: [SCOPE_READ],
      challengeScopes: [SCOPE_READ, SCOPE_SEND],
    },
  );

  return { fetch: protectedHandler, close: () => handler.close() };
}

/**
 * Per-user wrapper around the shared session transport: send and pairing
 * calls are rate limited, and `whatsapp_logout` goes through the session
 * manager so the user's data directory is wiped as well.
 */
function guardTransport(transport: WhatsAppTransport, userId: string, deps: McpEndpointDeps): WhatsAppTransport {
  const { limiters, sessions } = deps;
  const limit = (limiter: { take(key: string): number }, what: string) => {
    const retryMs = limiter.take(userId);
    if (retryMs > 0) {
      throw new TransportError('rate_limited', `${what} limit reached; retry in ${Math.ceil(retryMs / 1000)} s`);
    }
  };
  const sendGate = () => {
    limit(limiters.sendDay, 'Daily send');
    limit(limiters.sendMinute, 'Per-minute send');
  };
  return {
    get kind() {
      return transport.kind;
    },
    status: () => transport.status(),
    connect: async () => {
      limit(limiters.pairing, 'Pairing');
      await transport.connect();
    },
    requestPairingCode: async (phoneNumber) => {
      limit(limiters.pairing, 'Pairing');
      return transport.requestPairingCode(phoneNumber);
    },
    disconnect: () => transport.disconnect(),
    logout: async () => {
      await sessions.logout(userId);
    },
    sendText: async (input) => {
      sendGate();
      return transport.sendText(input);
    },
    sendMedia: async (input) => {
      sendGate();
      return transport.sendMedia(input);
    },
    downloadMedia: (input) => transport.downloadMedia(input),
    subscribe: (listener) => transport.subscribe(listener),
  };
}

function jsonRpcError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}
