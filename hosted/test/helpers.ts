import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from '@modelcontextprotocol/client';
import { PGliteDialect } from 'kysely';
import { FakeWhatsAppTransport } from 'whatsapp-mcp';
import { createHostedApp, type HostedApp } from '../server/app.js';
import { loadHostedConfig, type HostedConfig } from '../server/config.js';
import type { EmailMessage, EmailSender } from '../server/email.js';
import type { TransportFactory } from '../server/sessions.js';

export const TEST_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
export const TEST_DATA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
export const CALLBACK = 'http://127.0.0.1:53682/callback';

/** Fake per-user transports; pairing state survives a session close like real credentials would. */
export class FakeFactory implements TransportFactory {
  readonly kind = 'fake';
  readonly fakes = new Map<string, FakeWhatsAppTransport>();
  readonly paired = new Set<string>();

  create(userDir: string): FakeWhatsAppTransport {
    const userId = basename(userDir);
    const transport = new FakeWhatsAppTransport({ paired: this.paired.has(userId), accountId: `1555000${this.fakes.size}@s.whatsapp.net` });
    transport.subscribe((event) => {
      if (event.type !== 'connection') return;
      if (event.status.state === 'connected') this.paired.add(userId);
      if (event.status.state === 'logged_out') this.paired.delete(userId);
    });
    this.fakes.set(userId, transport);
    return transport;
  }

  hasCredentials(userDir: string): boolean {
    return this.paired.has(basename(userDir));
  }

  fake(userId: string): FakeWhatsAppTransport {
    const transport = this.fakes.get(userId);
    if (!transport) throw new Error(`no transport for ${userId}`);
    return transport;
  }
}

/** Captures outgoing mail in memory; no real emails leave the process. */
export class FakeMailer implements EmailSender {
  readonly kind = 'log' as const;
  readonly messages: EmailMessage[] = [];

  async send(message: EmailMessage): Promise<void> {
    this.messages.push(message);
  }

  close(): void {}

  last(): EmailMessage {
    const message = this.messages.at(-1);
    if (!message) throw new Error('no emails were sent');
    return message;
  }

  reset(): void {
    this.messages.length = 0;
  }
}

export interface TestServer {
  app: HostedApp;
  base: string;
  config: HostedConfig;
  factory: FakeFactory;
  /** Captured mail; null when the app's configured sender was left in place. */
  mailer: FakeMailer | null;
  logs: string[];
  dataDir: string;
  close(): Promise<void>;
}

export interface TestServerOptions {
  /** null = leave the app's real configured sender (for production-missing-mailer tests). */
  emailSender?: EmailSender | null;
  log?: (message: string) => void;
  /** Reuse an existing data dir (for migration/restart tests); caller cleans it up. */
  dataDir?: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = (probe.address() as { port: number }).port;
      probe.close(() => resolve(port));
    });
  });
}

/** Stub CIMD transport: serves a metadata document for any https client_id URL (no network). */
export const cimdDocuments = new Map<string, Record<string, unknown>>();
async function fetchClientMetadata(input: RequestInfo | URL): Promise<Response> {
  const url = String(input instanceof Request ? input.url : input);
  const doc = cimdDocuments.get(url);
  if (!doc) return new Response('not found', { status: 404 });
  return new Response(JSON.stringify(doc), { headers: { 'content-type': 'application/json' } });
}

export async function startTestServer(env: Record<string, string> = {}, options: TestServerOptions = {}): Promise<TestServer> {
  const port = await freePort();
  const ownDataDir = !options.dataDir;
  const dataDir = options.dataDir ?? (await mkdtemp(join(tmpdir(), 'wa-hosted-')));
  const base = `http://127.0.0.1:${port}`;
  const logs: string[] = [];
  const log = (message: string) => {
    logs.push(message);
    options.log?.(message);
  };
  let mailer: FakeMailer | null;
  let emailSender: EmailSender | undefined;
  if (options.emailSender === null) {
    mailer = null;
  } else if (options.emailSender) {
    emailSender = options.emailSender;
    mailer = options.emailSender instanceof FakeMailer ? options.emailSender : null;
  } else {
    mailer = new FakeMailer();
    emailSender = mailer;
  }
  const config = loadHostedConfig({
    APP_URL: base,
    BETTER_AUTH_SECRET: TEST_SECRET,
    HOSTED_DATA_ENCRYPTION_KEY: TEST_DATA_ENCRYPTION_KEY,
    DATABASE_URL: 'postgres://unused',
    HOST: '127.0.0.1',
    PORT: String(port),
    HOSTED_DATA_DIR: dataDir,
    HOSTED_TRANSPORT: 'fake',
    HOSTED_SERVE_UI: 'false',
    HOSTED_MESSAGE_RETENTION_DAYS: '3650',
    ...env,
  });
  const pglite = new PGlite();
  const factory = new FakeFactory();
  const app = await createHostedApp(config, {
    dialect: new PGliteDialect({ pglite: async () => pglite }),
    transportFactory: factory,
    fetchClientMetadata,
    ...(emailSender ? { emailSender } : {}),
    log,
  });
  await app.listen();
  return {
    app,
    base,
    config,
    factory,
    mailer,
    logs,
    dataDir,
    close: async () => {
      await app.close();
      await pglite.close().catch(() => {});
      if (ownDataDir) await rm(dataDir, { recursive: true, force: true });
    },
  };
}

export interface TestUser {
  id: string;
  email: string;
  cookie: string;
}

function cookieFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0]!)
    .join('; ');
}

export async function signUp(base: string, email: string, password = 'correct-horse-battery'): Promise<TestUser> {
  const response = await fetch(`${base}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ email, password, name: email.split('@')[0] }),
  });
  if (response.status !== 200) throw new Error(`sign-up failed: ${response.status} ${await response.text()}`);
  const body = (await response.json()) as { user: { id: string } };
  return { id: body.user.id, email, cookie: cookieFrom(response) };
}

export async function registerClient(base: string, name = 'Test MCP Client'): Promise<{ client_id: string; [key: string]: unknown }> {
  const response = await fetch(`${base}/api/auth/oauth2/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  if (response.status !== 201) throw new Error(`register failed: ${response.status} ${await response.text()}`);
  return (await response.json()) as { client_id: string };
}

export interface AuthorizeOptions {
  scope?: string;
  resource?: string;
  accept?: boolean;
}

export interface TokenSet {
  access_token: string;
  refresh_token?: string;
  scope?: string;
  token_type: string;
}

/** Run authorization code + PKCE through the real endpoints: authorize -> consent page -> consent API -> token. */
export async function authorize(base: string, user: TestUser, clientId: string, options: AuthorizeOptions = {}): Promise<TokenSet> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const resource = options.resource ?? `${base}/mcp`;
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: CALLBACK,
    scope: options.scope ?? 'whatsapp:read whatsapp:send offline_access',
    state: 'state-123',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource,
  });
  const consentUrl = await authorizeRedirect(base, `/api/auth/oauth2/authorize?${query}`, user.cookie);
  if (consentUrl.pathname !== '/consent') throw new Error(`authorize redirected to ${consentUrl.href}`);
  const consent = await fetch(`${base}/api/auth/oauth2/consent`, {
    method: 'POST',
    headers: { cookie: user.cookie, origin: base, 'content-type': 'application/json' },
    body: JSON.stringify({ accept: options.accept ?? true, oauth_query: consentUrl.search.slice(1) }),
  });
  const consentBody = (await consent.json()) as { url?: string };
  if (consent.status !== 200 || !consentBody.url) throw new Error(`consent failed: ${consent.status} ${JSON.stringify(consentBody)}`);
  const callback = new URL(consentBody.url);
  const code = callback.searchParams.get('code');
  if (!code) throw new Error(`consent returned no code: ${callback.href}`);
  if (callback.searchParams.get('state') !== 'state-123') throw new Error('state mismatch');
  const token = await fetch(`${base}/api/auth/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: clientId, code_verifier: verifier, resource }),
  });
  if (token.status !== 200) throw new Error(`token failed: ${token.status} ${await token.text()}`);
  return (await token.json()) as TokenSet;
}

/**
 * Follow /oauth2/authorize one hop. Browsers navigating (Sec-Fetch-Mode: navigate)
 * get a 302; fetch() callers get \`{ redirect: true, url }\` JSON. Accept both.
 */
export async function authorizeRedirect(base: string, path: string, cookie?: string): Promise<URL> {
  const response = await fetch(base + path, {
    headers: { ...(cookie ? { cookie } : {}), 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    redirect: 'manual',
  });
  if (response.status === 302) return new URL(response.headers.get('location')!, base);
  const text = await response.text();
  if (response.status === 200) {
    const body = JSON.parse(text) as { redirect?: boolean; url?: string };
    if (body.redirect && body.url) return new URL(body.url, base);
  }
  throw new Error(`authorize: unexpected ${response.status} ${text}`);
}

export function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
}

export async function connectMcp(base: string, accessToken: string, mode: VersionNegotiationMode = 'legacy'): Promise<Client> {
  const client = new Client({ name: 'hosted-test', version: '0.0.0' }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', base), {
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
  });
  await client.connect(transport);
  return client;
}

/** Signed-in dashboard API call with a same-origin Origin header. */
export async function api(base: string, user: TestUser, path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      cookie: user.cookie,
      origin: base,
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

export function toolText(result: unknown): string {
  const content = (result as { content?: Array<{ type: string; text?: string }> }).content ?? [];
  return content.find((c) => c.type === 'text')?.text ?? '';
}
