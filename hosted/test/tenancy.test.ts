import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/client';
import type { Message } from 'whatsapp-mcp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, authorize, connectMcp, registerClient, signUp, startTestServer, toolText, type TestServer, type TestUser } from './helpers.js';

const SEND_TOOLS = ['whatsapp_send_text', 'whatsapp_send_media'];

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

describe('per-user WhatsApp sessions behind OAuth', () => {
  let server: TestServer;
  let base: string;
  let alice: TestUser;
  let bob: TestUser;
  let aliceMcp: Client;
  let bobMcp: Client;

  beforeAll(async () => {
    server = await startTestServer({ HOSTED_SEND_RATE_PER_MINUTE: '2', HOSTED_PAIRING_RATE_PER_HOUR: '5' });
    base = server.base;
    alice = await signUp(base, 'alice@example.com');
    bob = await signUp(base, 'bob@example.com');
    const client = await registerClient(base);
    aliceMcp = await connectMcp(base, (await authorize(base, alice, client.client_id)).access_token);
    bobMcp = await connectMcp(base, (await authorize(base, bob, client.client_id)).access_token);
  });
  afterAll(async () => {
    await aliceMcp?.close();
    await bobMcp?.close();
    await server?.close();
  });

  it('requires a session cookie for the dashboard API', async () => {
    const response = await fetch(`${base}/api/whatsapp/status`);
    expect(response.status).toBe(401);
    const me = await api(base, alice, '/api/me');
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ id: alice.id, email: 'alice@example.com' });
    expect(me.body.mcp.url).toBe(`${base}/mcp`);
  });

  it('refuses cross-origin state changes', async () => {
    const response = await fetch(`${base}/api/whatsapp/sending`, {
      method: 'POST',
      headers: { cookie: alice.cookie, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(response.status).toBe(403);
    expect((await api(base, alice, '/api/whatsapp/status')).body.sendEnabled).toBe(false);
  });

  it('pairs each user separately through the dashboard QR flow', async () => {
    const before = await api(base, alice, '/api/whatsapp/status');
    expect(before.body).toMatchObject({ paired: false, sendEnabled: false });

    const pairing = await api(base, alice, '/api/whatsapp/pairing', { method: 'POST', body: { method: 'qr' } });
    expect(pairing.status).toBe(200);
    expect(pairing.body.status.state).toBe('awaiting_pairing');
    expect(pairing.body.status.pairing.method).toBe('qr');
    expect(pairing.body.qrPngDataUrl).toMatch(/^data:image\/png;base64,/);

    // Bob is untouched by Alice's pairing.
    expect((await api(base, bob, '/api/whatsapp/status')).body.status.state).toBe('disconnected');

    server.factory.fake(alice.id).completePairing();
    const after = await api(base, alice, '/api/whatsapp/status');
    expect(after.body.status.state).toBe('connected');
    expect(after.body.paired).toBe(true);
    expect(after.body.qrPngDataUrl).toBeNull();

    const code = await api(base, bob, '/api/whatsapp/pairing', { method: 'POST', body: { method: 'phone_code', phoneNumber: '15551234567' } });
    expect(code.body.status.pairing).toMatchObject({ method: 'phone_code', code: 'FAKE1234' });
    server.factory.fake(bob.id).completePairing();
    expect((await api(base, bob, '/api/whatsapp/status')).body.status.state).toBe('connected');
  });

  it('keeps each user in their own directory and database', () => {
    const aliceDir = join(server.dataDir, 'users', alice.id);
    const bobDir = join(server.dataDir, 'users', bob.id);
    expect(existsSync(join(aliceDir, 'whatsapp.db'))).toBe(true);
    expect(existsSync(join(bobDir, 'whatsapp.db'))).toBe(true);
    expect(server.app.sessions.peek(alice.id)!.store).not.toBe(server.app.sessions.peek(bob.id)!.store);
  });

  it("never shows one user's chats or messages to another", async () => {
    server.factory.fake(alice.id).receive([message('15550001111@s.whatsapp.net', 'A-1', 'secret for alice only')]);
    server.factory.fake(bob.id).receive([message('15550002222@s.whatsapp.net', 'B-1', 'hello bob')]);

    const aliceChats = (await aliceMcp.callTool({ name: 'whatsapp_list_chats', arguments: {} })).structuredContent as { chats: Array<{ id: string }> };
    const bobChats = (await bobMcp.callTool({ name: 'whatsapp_list_chats', arguments: {} })).structuredContent as { chats: Array<{ id: string }> };
    expect(aliceChats.chats.map((c) => c.id)).toEqual(['15550001111@s.whatsapp.net']);
    expect(bobChats.chats.map((c) => c.id)).toEqual(['15550002222@s.whatsapp.net']);

    const bobSearch = await bobMcp.callTool({ name: 'whatsapp_search_messages', arguments: { query: 'secret' } });
    expect((bobSearch.structuredContent as { results: unknown[] }).results).toEqual([]);

    const bobGet = await bobMcp.callTool({ name: 'whatsapp_get_message', arguments: { chatId: '15550001111@s.whatsapp.net', messageId: 'A-1' } });
    expect(bobGet.isError).toBe(true);
    expect(toolText(bobGet)).toMatch(/^not_found:/);

    const aliceStatus = (await aliceMcp.callTool({ name: 'whatsapp_get_status', arguments: {} })).structuredContent as { status: { account: { id: string } } };
    const bobStatus = (await bobMcp.callTool({ name: 'whatsapp_get_status', arguments: {} })).structuredContent as { status: { account: { id: string } } };
    expect(aliceStatus.status.account.id).not.toBe(bobStatus.status.account.id);
  });

  it('starts read-only: send tools are hidden until the user enables sending', async () => {
    const names = (await aliceMcp.listTools()).tools.map((t) => t.name);
    for (const tool of SEND_TOOLS) expect(names).not.toContain(tool);
    await expect(
      aliceMcp.callTool({ name: 'whatsapp_send_text', arguments: { chatId: '15550001111@s.whatsapp.net', text: 'hi' } }),
    ).rejects.toThrow(/not found/);
    expect(server.factory.fake(alice.id).sent).toHaveLength(0);
  });

  it('exposes send tools after enabling sending, only for that user', async () => {
    const enabled = await api(base, alice, '/api/whatsapp/sending', { method: 'POST', body: { enabled: true } });
    expect(enabled.body).toEqual({ sendEnabled: true });

    expect((await aliceMcp.listTools()).tools.map((t) => t.name)).toEqual(expect.arrayContaining(SEND_TOOLS));
    expect((await bobMcp.listTools()).tools.map((t) => t.name)).not.toContain('whatsapp_send_text');

    const sent = await aliceMcp.callTool({ name: 'whatsapp_send_text', arguments: { chatId: '15550001111@s.whatsapp.net', text: 'hi from alice' } });
    expect(sent.isError).toBeFalsy();
    expect(server.factory.fake(alice.id).sent).toHaveLength(1);
    expect(server.factory.fake(bob.id).sent).toHaveLength(0);
  });

  it('rate limits sends per user', async () => {
    const second = await aliceMcp.callTool({ name: 'whatsapp_send_text', arguments: { chatId: '15550001111@s.whatsapp.net', text: 'two' } });
    expect(second.isError).toBeFalsy();
    const third = await aliceMcp.callTool({ name: 'whatsapp_send_text', arguments: { chatId: '15550001111@s.whatsapp.net', text: 'three' } });
    expect(third.isError).toBe(true);
    expect(toolText(third)).toMatch(/^rate_limited:/);
    expect(server.factory.fake(alice.id).sent).toHaveLength(2);
  });

  it('returns media inline and never writes server-side files for remote clients', async () => {
    const image = {
      ...message('15550002222@s.whatsapp.net', 'IMG-1', ''),
      kind: 'image',
      text: null,
      media: { kind: 'image', mimeType: 'image/png', fileName: 'p.png', sizeBytes: 64, sha256: null, durationSeconds: null, width: 1, height: 1, downloadable: true },
    } as unknown as Message;
    server.factory.fake(bob.id).receive([image], { media: [{ mimeType: 'image/png', fileName: 'p.png', data: new Uint8Array(64).fill(7) }] });

    const inline = await bobMcp.callTool({ name: 'whatsapp_download_media', arguments: { chatId: '15550002222@s.whatsapp.net', messageId: 'IMG-1' } });
    expect(inline.isError).toBeFalsy();
    expect(inline.structuredContent).toMatchObject({ inline: true, savedPath: null });

    const tooBig = await bobMcp.callTool({
      name: 'whatsapp_download_media',
      arguments: { chatId: '15550002222@s.whatsapp.net', messageId: 'IMG-1', maxInlineBytes: 10 },
    });
    expect(tooBig.isError).toBe(true);
    expect(toolText(tooBig)).toMatch(/^media_unavailable: .*maxInlineBytes/);
    expect(existsSync(join(server.dataDir, 'users', bob.id, 'media'))).toBe(false);
  });

  it('keeps send tools hidden for tokens without the whatsapp:send scope', async () => {
    const client = await registerClient(base, 'Read Only Client');
    const readOnly = await connectMcp(base, (await authorize(base, alice, client.client_id, { scope: 'whatsapp:read' })).access_token);
    expect((await readOnly.listTools()).tools.map((t) => t.name)).not.toContain('whatsapp_send_text');
    await readOnly.close();
  });

  it('lists and revokes connected clients', async () => {
    const listed = await api(base, alice, '/api/clients');
    expect(listed.status).toBe(200);
    const clients = listed.body.clients as Array<{ consentId: string; name: string; scopes: string[] }>;
    expect(clients.length).toBeGreaterThanOrEqual(1);
    expect(clients[0]!.scopes).toEqual(expect.arrayContaining(['whatsapp:read']));
    expect(clients.map((c) => c.name)).toContain('Test MCP Client');

    expect((await api(base, bob, `/api/clients/${clients[0]!.consentId}`, { method: 'DELETE' })).status).toBe(404);
    expect((await api(base, alice, `/api/clients/${clients[0]!.consentId}`, { method: 'DELETE' })).body).toEqual({ revoked: true });
    const after = (await api(base, alice, '/api/clients')).body.clients as Array<{ consentId: string }>;
    expect(after.map((c) => c.consentId)).not.toContain(clients[0]!.consentId);
  });

  it('unlinks WhatsApp, wipes the user directory, and resets sending', async () => {
    const aliceDir = join(server.dataDir, 'users', alice.id);
    expect((await api(base, alice, '/api/whatsapp/logout', { method: 'POST', body: {} })).status).toBe(400);
    const out = await api(base, alice, '/api/whatsapp/logout', { method: 'POST', body: { confirm: true } });
    expect(out.status).toBe(200);
    expect(out.body.status.state).toBe('logged_out');
    expect(existsSync(aliceDir)).toBe(false);
    const status = await api(base, alice, '/api/whatsapp/status');
    expect(status.body).toMatchObject({ paired: false, sendEnabled: false, sessionActive: false });
    // Bob is still connected and keeps his data.
    expect((await api(base, bob, '/api/whatsapp/status')).body.status.state).toBe('connected');
    const bobChats = (await bobMcp.callTool({ name: 'whatsapp_list_chats', arguments: {} })).structuredContent as { chats: unknown[] };
    expect(bobChats.chats).toHaveLength(1);
  });

  it('starts a fresh, empty session after re-linking', async () => {
    const chats = (await aliceMcp.callTool({ name: 'whatsapp_list_chats', arguments: {} })).structuredContent as { chats: unknown[] };
    expect(chats.chats).toEqual([]);
  });
});

describe('MCP request rate limit', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startTestServer({ HOSTED_MCP_RATE_PER_MINUTE: '3' });
  });
  afterAll(async () => {
    await server?.close();
  });

  it('answers 429 with Retry-After once a user exceeds the per-minute budget', async () => {
    const user = await signUp(server.base, 'carol@example.com');
    const client = await registerClient(server.base);
    const { access_token } = await authorize(server.base, user, client.client_id);
    const call = () =>
      fetch(`${server.base}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await call()).status);
    expect(statuses.slice(0, 3).every((s) => s !== 429)).toBe(true);
    const limited = await call();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('sign-up gate', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startTestServer({ HOSTED_SIGNUP_ALLOWLIST: '@allowed.example,vip@other.example' });
  });
  afterAll(async () => {
    await server?.close();
  });

  it('only creates accounts on the allowlist', async () => {
    await expect(signUp(server.base, 'someone@allowed.example')).resolves.toMatchObject({ email: 'someone@allowed.example' });
    await expect(signUp(server.base, 'vip@other.example')).resolves.toBeTruthy();
    await expect(signUp(server.base, 'stranger@other.example')).rejects.toThrow(/sign-up failed: 403/);
  });
});
