import QRCode from 'qrcode';
import { TransportError, type ConnectionStatus } from 'whatsapp-mcp';
import { z } from 'zod';
import type { HostedAuth } from './auth.js';
import { MCP_SCOPES, type HostedConfig } from './config.js';
import { deleteUserAccountData, getSettings, listConnectedClients, revokeConnectedClient, setSendEnabled, type AppDb } from './db.js';
import type { UserLimiters } from './limits.js';
import { SessionCapacityError, type SessionManager } from './sessions.js';

export interface ApiDeps {
  config: HostedConfig;
  auth: HostedAuth;
  db: AppDb;
  sessions: SessionManager;
  limiters: UserLimiters;
  log: (message: string) => void;
}

/** Response body of GET /api/whatsapp/status, POST /api/whatsapp/pairing. */
export interface WhatsAppStatusBody {
  status: ConnectionStatus;
  /** Linked-device credentials exist on the server. */
  paired: boolean;
  /** A live session (socket + store) is open for this user. */
  sessionActive: boolean;
  /** Send tools are exposed to MCP clients (also needs the whatsapp:send OAuth scope). */
  sendEnabled: boolean;
  /** PNG data URL of the current QR challenge, when awaiting QR pairing. */
  qrPngDataUrl: string | null;
  limits: HostedConfig['limits'];
}

const PairingBody = z.object({
  method: z.enum(['qr', 'phone_code']).default('qr'),
  phoneNumber: z
    .string()
    .regex(/^\d{6,15}$/, 'phoneNumber must be 6-15 digits with country code')
    .optional(),
});
const SendingBody = z.object({ enabled: z.boolean() });
const LogoutBody = z.object({ confirm: z.literal(true) });
const DeleteAccountBody = z.object({ confirm: z.literal(true) });

const API_BODY_LIMIT = 64 * 1024;

/**
 * Dashboard JSON API under /api (outside Better Auth's /api/auth). Every
 * route requires a Better Auth session cookie and acts only on that user.
 * State-changing routes also require a same-origin `Origin` header.
 */
export function createApi(deps: ApiDeps): (request: Request) => Promise<Response> {
  const { config, auth, db, sessions, limiters } = deps;

  const statusBody = async (userId: string, status?: ConnectionStatus): Promise<WhatsAppStatusBody> => {
    const current = status ?? sessions.status(userId);
    const settings = await getSettings(db, userId);
    const qr = current.state === 'awaiting_pairing' && current.pairing?.method === 'qr' ? current.pairing.qr : null;
    return {
      status: current,
      paired: sessions.isPaired(userId) || current.state === 'connected',
      sessionActive: sessions.peek(userId) !== undefined,
      sendEnabled: settings.sendEnabled,
      qrPngDataUrl: qr ? await QRCode.toDataURL(qr, { errorCorrectionLevel: 'M', margin: 2, scale: 6 }) : null,
      limits: config.limits,
    };
  };

  return async (request) => {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (method !== 'GET' && method !== 'HEAD' && !isSameOrigin(request, config.appUrl)) {
      return json(403, { error: 'forbidden', message: 'Cross-origin request refused' });
    }

    if (path === '/api/config' && method === 'GET') {
      return json(200, publicConfig(config));
    }

    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) return json(401, { error: 'unauthorized', message: 'Sign in first' });
    const user = session.user;
    const userId = user.id;

    try {
      if (path === '/api/me' && method === 'GET') {
        return json(200, {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            image: user.image ?? null,
            emailVerified: user.emailVerified,
            createdAt: new Date(user.createdAt).toISOString(),
          },
          mcp: { url: config.resource, resource: config.resource, scopes: [...MCP_SCOPES] },
        });
      }

      if (path === '/api/whatsapp/status' && method === 'GET') {
        return json(200, await statusBody(userId));
      }

      if (path === '/api/whatsapp/pairing' && method === 'POST') {
        const body = PairingBody.safeParse(await readJson(request));
        if (!body.success) return invalid(body.error);
        if (sessions.status(userId).state !== 'connected') {
          const retryMs = limiters.pairing.take(userId);
          if (retryMs > 0) {
            return json(429, { error: 'rate_limited', message: 'Too many pairing attempts; try again later' }, {
              'retry-after': String(Math.ceil(retryMs / 1000)),
            });
          }
        }
        const status = await sessions.startPairing(userId, { method: body.data.method, phoneNumber: body.data.phoneNumber });
        return json(200, await statusBody(userId, status));
      }

      if (path === '/api/whatsapp/sending' && method === 'POST') {
        const body = SendingBody.safeParse(await readJson(request));
        if (!body.success) return invalid(body.error);
        const settings = await setSendEnabled(db, userId, body.data.enabled);
        deps.log(`[${userId}] sending ${settings.sendEnabled ? 'enabled' : 'disabled'}`);
        return json(200, settings);
      }

      if (path === '/api/whatsapp/logout' && method === 'POST') {
        const body = LogoutBody.safeParse(await readJson(request));
        if (!body.success) return json(400, { error: 'invalid_argument', message: 'Send {"confirm": true} to unlink WhatsApp and delete its data' });
        const status = await sessions.logout(userId);
        await setSendEnabled(db, userId, false);
        return json(200, { status });
      }

      if (path === '/api/account' && method === 'DELETE') {
        const body = DeleteAccountBody.safeParse(await readJson(request, { allowEmpty: true }));
        if (!body.success) return json(400, { error: 'invalid_argument', message: 'Send {"confirm": true} to delete your account and all of its data' });
        await sessions.logout(userId);
        await deleteUserAccountData(db, userId);
        deps.log(`[${userId}] account deleted`);
        return json(200, { ok: true }, { 'set-cookie': clearSessionCookies(config.appUrl) });
      }

      if (path === '/api/clients' && method === 'GET') {
        return json(200, { clients: await listConnectedClients(db, userId) });
      }

      const revoke = /^\/api\/clients\/([A-Za-z0-9_-]{1,128})$/.exec(path);
      if (revoke && method === 'DELETE') {
        const revoked = await revokeConnectedClient(db, userId, revoke[1]!);
        return revoked ? json(200, { revoked: true }) : json(404, { error: 'not_found', message: 'No such connected client' });
      }

      return json(404, { error: 'not_found', message: `No route for ${method} ${path}` });
    } catch (error) {
      if (error instanceof SessionCapacityError) return json(503, { error: 'capacity', message: error.message }, { 'retry-after': '60' });
      if (error instanceof TransportError) return json(error.code === 'rate_limited' ? 429 : 409, { error: error.code, message: error.message });
      if (error instanceof BodyError) return json(error.status, { error: 'invalid_body', message: error.message });
      deps.log(`api ${method} ${path} failed: ${error instanceof Error ? error.message : String(error)}`);
      return json(500, { error: 'internal', message: 'Internal error' });
    }
  };
}

/** Response body of the unauthenticated GET /api/config (what the auth pages need to render). */
export interface PublicConfigBody {
  appName: string;
  appUrl: string;
  mcpUrl: string;
  signupEnabled: boolean;
  socialProviders: Array<'github' | 'google'>;
}

function publicConfig(config: HostedConfig): PublicConfigBody {
  const socialProviders: PublicConfigBody['socialProviders'] = [];
  if (config.github) socialProviders.push('github');
  if (config.google) socialProviders.push('google');
  return { appName: config.appName, appUrl: config.appUrl, mcpUrl: config.resource, signupEnabled: config.signupEnabled, socialProviders };
}

class BodyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function readJson(request: Request, options: { allowEmpty?: boolean } = {}): Promise<unknown> {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const text = await request.text();
  if (type !== 'application/json') {
    if (options.allowEmpty && !type && !text.trim()) return {};
    throw new BodyError(415, 'Content-Type must be application/json');
  }
  if (Buffer.byteLength(text) > API_BODY_LIMIT) throw new BodyError(413, 'Body too large');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new BodyError(400, 'Body is not valid JSON');
  }
}

function clearSessionCookies(appUrl: string): string[] {
  const secure = appUrl.startsWith('https://');
  const attrs = `Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
  const names = secure
    ? ['__Secure-better-auth.session_token', 'better-auth.session_token', '__Secure-better-auth.session_data', 'better-auth.session_data']
    : ['better-auth.session_token', 'better-auth.session_data'];
  return names.map((name) => `${name}=; ${attrs}`);
}

function isSameOrigin(request: Request, appUrl: string): boolean {
  const origin = request.headers.get('origin');
  if (origin) return origin === appUrl;
  return request.headers.get('sec-fetch-site') === 'same-origin';
}

function invalid(error: z.ZodError): Response {
  return json(400, { error: 'invalid_argument', message: error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') });
}

function json(status: number, body: unknown, headers: Record<string, string | string[]> = {}): Response {
  const responseHeaders = new Headers({ 'content-type': 'application/json', 'cache-control': 'no-store' });
  for (const [key, value] of Object.entries(headers)) {
    if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
    else responseHeaders.set(key, value);
  }
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}
