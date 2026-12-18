import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authorize,
  authorizeRedirect,
  CALLBACK,
  cimdDocuments,
  connectMcp,
  decodeJwt,
  registerClient,
  signUp,
  startTestServer,
  type TestServer,
  type TestUser,
} from './helpers.js';

describe('OAuth discovery, registration, and token-protected /mcp', () => {
  let server: TestServer;
  let base: string;
  let alice: TestUser;

  beforeAll(async () => {
    server = await startTestServer();
    base = server.base;
    alice = await signUp(base, 'alice@example.com');
  });
  afterAll(async () => {
    await server?.close();
  });

  it('serves health without auth', async () => {
    const response = await fetch(`${base}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, database: 'ok', transport: 'fake' });
  });

  it('publishes RFC 9728 protected resource metadata at the root and resource-inserted paths', async () => {
    for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
      const response = await fetch(base + path);
      expect(response.status, path).toBe(200);
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.resource).toBe(`${base}/mcp`);
      expect(body.authorization_servers).toEqual([base]);
      expect(body.scopes_supported).toEqual(expect.arrayContaining(['whatsapp:read', 'whatsapp:send']));
    }
  });

  it('publishes RFC 8414 and OpenID metadata for the root issuer with CIMD and DCR', async () => {
    for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
      const response = await fetch(base + path);
      expect(response.status, path).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.issuer).toBe(base);
      expect(body.authorization_endpoint).toBe(`${base}/api/auth/oauth2/authorize`);
      expect(body.token_endpoint).toBe(`${base}/api/auth/oauth2/token`);
      expect(body.registration_endpoint).toBe(`${base}/api/auth/oauth2/register`);
      expect(body.client_id_metadata_document_supported).toBe(true);
      expect(body.code_challenge_methods_supported).toEqual(['S256']);
    }
  });

  it('answers CORS preflight for browser-based MCP clients', async () => {
    const response = await fetch(`${base}/mcp`, {
      method: 'OPTIONS',
      headers: { origin: 'https://inspector.example', 'access-control-request-method': 'POST' },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-headers')).toContain('authorization');
    expect(response.headers.get('access-control-expose-headers')).toContain('www-authenticate');
  });

  it('challenges unauthenticated MCP requests with resource_metadata', async () => {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
    const challenge = response.headers.get('www-authenticate') ?? '';
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
    expect(challenge).toContain('scope="whatsapp:read whatsapp:send"');
  });

  it('rejects garbage bearer tokens with invalid_token', async () => {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { authorization: 'Bearer not-a-real-token', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('sends a signed-out user from authorize to the sign-in page with a signed query', async () => {
    const client = await registerClient(base);
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: CALLBACK,
      scope: 'whatsapp:read',
      code_challenge: 'x'.repeat(43),
      code_challenge_method: 'S256',
      resource: `${base}/mcp`,
    });
    const location = await authorizeRedirect(base, `/api/auth/oauth2/authorize?${query}`);
    expect(location.pathname).toBe('/sign-in');
    expect(location.searchParams.get('sig')).toBeTruthy();
  });

  it('registers a client dynamically (DCR fallback) linked to the MCP resource', async () => {
    const client = await registerClient(base, 'Legacy Client');
    expect(client.client_id).toBeTruthy();
    expect(client.token_endpoint_auth_method).toBe('none');
    expect(client.application_type).toBe('native');
    expect(client.resources).toEqual([`${base}/mcp`]);
  });

  it('issues audience-bound JWT access tokens through sign-in, consent, and PKCE', async () => {
    const client = await registerClient(base);
    const tokens = await authorize(base, alice, client.client_id);
    const claims = decodeJwt(tokens.access_token);
    expect(claims.aud).toBe(`${base}/mcp`);
    expect(claims.iss).toBe(base);
    expect(claims.sub).toBe(alice.id);
    expect(String(claims.scope).split(' ')).toEqual(expect.arrayContaining(['whatsapp:read', 'whatsapp:send']));
    expect(tokens.refresh_token).toBeTruthy();

    const mcp = await connectMcp(base, tokens.access_token);
    const status = await mcp.callTool({ name: 'whatsapp_get_status', arguments: {} });
    expect(status.isError).toBeFalsy();
    expect((status.structuredContent as { status: { transport: string } }).status.transport).toBe('fake');
    await mcp.close();
  });

  it('serves the modern (2026-07-28) protocol era too', async () => {
    const client = await registerClient(base);
    const tokens = await authorize(base, alice, client.client_id);
    const mcp = await connectMcp(base, tokens.access_token, 'modern');
    const tools = await mcp.listTools();
    expect(tools.tools.map((t) => t.name)).toContain('whatsapp_list_chats');
    await mcp.close();
  });

  it('refreshes access tokens', async () => {
    const client = await registerClient(base);
    const tokens = await authorize(base, alice, client.client_id);
    const response = await fetch(`${base}/api/auth/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: client.client_id, resource: `${base}/mcp` }),
    });
    expect(response.status).toBe(200);
    const refreshed = (await response.json()) as { access_token: string };
    expect(decodeJwt(refreshed.access_token).aud).toBe(`${base}/mcp`);
  });

  it('rejects a validly signed token minted for another audience', async () => {
    const { token } = await server.app.auth.api.signJWT({
      body: { payload: { sub: alice.id, aud: 'https://other.example/mcp', iss: base, scope: 'whatsapp:read whatsapp:send' } },
    });
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('refuses to issue tokens for a resource the client is not linked to', async () => {
    const client = await registerClient(base);
    await expect(authorize(base, alice, client.client_id, { resource: 'https://other.example/mcp' })).rejects.toThrow();
  });

  it('answers insufficient_scope when the token lacks whatsapp:read', async () => {
    const client = await registerClient(base);
    const tokens = await authorize(base, alice, client.client_id, { scope: 'whatsapp:send' });
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(response.status).toBe(403);
    expect(response.headers.get('www-authenticate')).toContain('error="insufficient_scope"');
  });

  it('returns access_denied when the user declines consent', async () => {
    const client = await registerClient(base);
    await expect(authorize(base, alice, client.client_id, { accept: false })).rejects.toThrow(/no code|access_denied/);
  });

  it('accepts Client ID Metadata Document clients without registration', async () => {
    const clientId = 'https://client.example.com/oauth/whatsapp-mcp-client.json';
    cimdDocuments.set(clientId, {
      client_id: clientId,
      client_name: 'CIMD Client',
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    });
    const tokens = await authorize(base, alice, clientId, { scope: 'whatsapp:read' });
    const claims = decodeJwt(tokens.access_token);
    expect(claims.aud).toBe(`${base}/mcp`);
    expect(claims.azp ?? claims.client_id).toBe(clientId);
    const mcp = await connectMcp(base, tokens.access_token);
    expect((await mcp.listTools()).tools.length).toBeGreaterThan(0);
    await mcp.close();
  });
});

describe('DCR can be turned off', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startTestServer({ HOSTED_DCR_ENABLED: 'false' });
  });
  afterAll(async () => {
    await server?.close();
  });

  it('omits registration_endpoint and refuses anonymous registration', async () => {
    const meta = (await (await fetch(`${server.base}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(meta.registration_endpoint).toBeUndefined();
    expect(meta.client_id_metadata_document_supported).toBe(true);
    await expect(registerClient(server.base)).rejects.toThrow(/register failed/);
  });
});
