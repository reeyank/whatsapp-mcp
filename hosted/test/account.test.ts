import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Message } from 'whatsapp-mcp';
import {
  api,
  authorize,
  connectMcp,
  registerClient,
  signUp,
  startTestServer,
  toolText,
  type TestServer,
  type TestUser,
  type TokenSet,
} from './helpers.js';

function message(chatId: string, id: string, text: string): Message {
  return {
    id,
    chatId,
    senderId: chatId,
    senderName: 'Friend',
    fromMe: false,
    timestamp: new Date('2026-12-01T12:00:00Z').toISOString(),
    kind: 'text',
    text,
    media: null,
    quotedMessageId: null,
    status: null,
    editedAt: null,
    deleted: false,
  } as unknown as Message;
}

describe('DELETE /api/account', () => {
  let server: TestServer;
  let base: string;
  let alice: TestUser;
  let bob: TestUser;
  let aliceTokens: TokenSet;
  let bobTokens: TokenSet;
  let clientId: string;
  let aliceDir: string;
  let bobDir: string;

  async function countWhere(table: string, column: string, value: string): Promise<number> {
    const result = await sql<{ count: number | string }>`
      select count(*)::int as "count" from ${sql.table(table)} where ${sql.id(column)} = ${value}
    `.execute(server.app.db);
    return Number(result.rows[0]?.count ?? 0);
  }

  async function mcpCallStatus(token: string): Promise<Response> {
    return fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
  }

  beforeAll(async () => {
    server = await startTestServer();
    base = server.base;
    alice = await signUp(base, 'alice-delete@example.com');
    bob = await signUp(base, 'bob-keep@example.com');
    const client = await registerClient(base, 'Account Test Client');
    clientId = client.client_id;
    aliceTokens = await authorize(base, alice, clientId);
    bobTokens = await authorize(base, bob, clientId);

    for (const user of [alice, bob]) {
      const pairing = await api(base, user, '/api/whatsapp/pairing', { method: 'POST', body: { method: 'qr' } });
      expect(pairing.status).toBe(200);
      server.factory.fake(user.id).completePairing();
      expect((await api(base, user, '/api/whatsapp/status')).body.status.state).toBe('connected');
    }
    expect((await api(base, alice, '/api/whatsapp/sending', { method: 'POST', body: { enabled: true } })).body.sendEnabled).toBe(true);

    aliceDir = join(server.dataDir, 'users', alice.id);
    bobDir = join(server.dataDir, 'users', bob.id);
    await mkdir(join(aliceDir, 'media'), { recursive: true });
    server.factory.fake(bob.id).receive([message('15550002222@s.whatsapp.net', 'BOB-1', 'still here for bob')]);

    // Create a pending password-reset token row for Alice.
    await fetch(`${base}/api/auth/request-password-reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ email: alice.email }),
    });
    expect(await countWhere('verification', 'value', alice.id)).toBeGreaterThanOrEqual(1);
  });

  afterAll(async () => {
    await server?.close();
  });

  it('requires a session cookie and {"confirm": true}', async () => {
    const unauthenticated = await fetch(`${base}/api/account`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ confirm: true }),
    });
    expect(unauthenticated.status).toBe(401);

    for (const body of [undefined, {}, { confirm: false }, { confirm: 'true' }]) {
      const response = await api(base, alice, '/api/account', { method: 'DELETE', ...(body === undefined ? {} : { body }) });
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body.error).toBe('invalid_argument');
    }

    const crossOrigin = await fetch(`${base}/api/account`, {
      method: 'DELETE',
      headers: { cookie: alice.cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    expect(crossOrigin.status).toBe(403);

    expect(existsSync(aliceDir)).toBe(true);
    expect(await countWhere('user', 'id', alice.id)).toBe(1);
  });

  it('deletes the user, session data, OAuth records, and leaves other users untouched', async () => {
    expect(await countWhere('session', 'userId', alice.id)).toBeGreaterThan(0);
    expect(await countWhere('account', 'userId', alice.id)).toBeGreaterThan(0);
    expect(await countWhere('oauthConsent', 'userId', alice.id)).toBeGreaterThan(0);
    expect(await countWhere('oauthRefreshToken', 'userId', alice.id)).toBeGreaterThan(0);
    expect(await countWhere('whatsapp_settings', 'user_id', alice.id)).toBe(1);
    expect(await countWhere('oauthConsent', 'userId', bob.id)).toBeGreaterThan(0);

    const deleted = await fetch(`${base}/api/account`, {
      method: 'DELETE',
      headers: { cookie: alice.cookie, origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ confirm: true }),
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
    expect(deleted.headers.getSetCookie().join('\n')).toMatch(/Max-Age=0/);

    expect(existsSync(aliceDir)).toBe(false);
    expect(server.app.sessions.peek(alice.id)).toBeUndefined();
    expect((await api(base, alice, '/api/me')).status).toBe(401);
    expect((await fetch(`${base}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ email: alice.email, password: 'correct-horse-battery' }) })).status).toBe(401);

    const refresh = await fetch(`${base}/api/auth/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: aliceTokens.refresh_token!, client_id: clientId, resource: `${base}/mcp` }),
    });
    expect(refresh.status).toBe(400);

    const staleToken = await mcpCallStatus(aliceTokens.access_token);
    expect(staleToken.status).toBe(401);
    expect(staleToken.headers.get('www-authenticate') ?? '').toContain('invalid_token');
    expect(await staleToken.text()).not.toContain('whatsapp_list_chats');

    for (const [table, column] of [
      ['user', 'id'],
      ['session', 'userId'],
      ['account', 'userId'],
      ['oauthConsent', 'userId'],
      ['oauthAccessToken', 'userId'],
      ['oauthRefreshToken', 'userId'],
      ['verification', 'value'],
      ['whatsapp_settings', 'user_id'],
    ] as const) {
      expect(await countWhere(table, column, alice.id), `${table}.${column}`).toBe(0);
    }

    // Bob's account, session, OAuth grants, WhatsApp link, and messages are untouched.
    expect(existsSync(join(bobDir, 'whatsapp.db'))).toBe(true);
    expect((await api(base, bob, '/api/me')).status).toBe(200);
    expect((await api(base, bob, '/api/whatsapp/status')).body.status.state).toBe('connected');
    const listed = await api(base, bob, '/api/clients');
    expect(listed.status).toBe(200);
    expect((listed.body.clients as Array<{ clientId: string }>).some((client) => client.clientId === clientId)).toBe(true);
    expect(await countWhere('oauthConsent', 'userId', bob.id)).toBeGreaterThan(0);
    expect((await mcpCallStatus(bobTokens.access_token)).status).toBe(200);

    const bobMcp = await connectMcp(base, bobTokens.access_token);
    const chats = (await bobMcp.callTool({ name: 'whatsapp_list_chats', arguments: {} })).structuredContent as { chats: unknown[] };
    expect(chats.chats).toHaveLength(1);
    const missing = await bobMcp.callTool({ name: 'whatsapp_get_message', arguments: { chatId: '15550001111@s.whatsapp.net', messageId: 'A-1' } });
    expect(missing.isError).toBe(true);
    expect(toolText(missing)).toMatch(/^not_found:/);
    await bobMcp.close();

    // A second delete with the old cookie is unauthenticated.
    expect((await api(base, alice, '/api/account', { method: 'DELETE', body: { confirm: true } })).status).toBe(401);
  });

  it('deletes an account with no WhatsApp session or OAuth rows, and lets the email sign up again', async () => {
    const charlie = await signUp(base, 'charlie-fresh@example.com');
    const gone = await api(base, charlie, '/api/account', { method: 'DELETE', body: { confirm: true } });
    expect(gone.status).toBe(200);
    expect(gone.body).toEqual({ ok: true });
    expect(await countWhere('user', 'id', charlie.id)).toBe(0);

    const again = await signUp(base, alice.email);
    expect(again.id).not.toBe(alice.id);
    const status = await api(base, again, '/api/whatsapp/status');
    expect(status.body).toMatchObject({ paired: false, sessionActive: false, sendEnabled: false });
  });
});
