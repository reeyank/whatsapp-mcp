import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionStatus } from '../src/contract/models.js';
import { TOOL_CONTRACTS } from '../src/contract/tools.js';
import { FakeWhatsAppTransport } from '../src/transport/fake.js';
import { connectClient, startApp, TEST_TOKEN, type Running } from './helpers.js';

const initializeBody = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'curl', version: '0' } },
});

const postMcp = (running: Running, headers: Record<string, string>) =>
  fetch(running.mcpUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: initializeBody,
  });

describe('HTTP server', () => {
  let running: Running | undefined;
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    await running?.close();
    running = undefined;
  });

  const boot = async (transport = new FakeWhatsAppTransport({ paired: true }), readOnly = false) => {
    await transport.connect();
    running = await startApp(transport, { readOnly });
    return running;
  };

  it('serves /healthz without auth and without personal data', async () => {
    const { base } = await boot();
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, name: 'whatsapp-mcp', version: '0.1.0', transport: 'fake', whatsapp: 'connected' });
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });

  it('rejects /mcp with a missing or wrong bearer token', async () => {
    const r = await boot();
    const missing = await postMcp(r, {});
    expect(missing.status).toBe(401);
    expect(missing.headers.get('www-authenticate')).toBe('Bearer realm="whatsapp-mcp"');

    const wrong = await postMcp(r, { authorization: 'Bearer not-the-token-not-the-token-not-the-token' });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('www-authenticate')).toContain('invalid_token');

    const basic = await postMcp(r, { authorization: `Basic ${TEST_TOKEN}` });
    expect(basic.status).toBe(401);

    await expect(connectClient(r.mcpUrl, { token: 'wrong-token-wrong-token-wrong-token' })).rejects.toThrow();
  });

  it('accepts a raw 2025-era initialize with the right token', async () => {
    const r = await boot();
    const res = await postMcp(r, { authorization: `Bearer ${TEST_TOKEN}` });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('"serverInfo"');
  });

  it('rejects foreign Host headers (DNS rebinding guard)', async () => {
    const r = await boot();
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port: r.address.port, path: '/healthz', headers: { host: 'evil.example.com' } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  for (const mode of ['legacy', 'auto'] as const) {
    it(`speaks MCP over Streamable HTTP (${mode} negotiation) and exposes the full contract`, async () => {
      const r = await boot();
      const client = await connectClient(r.mcpUrl, { mode });
      cleanups.push(() => client.close());
      expect(client.getProtocolEra()).toBe(mode === 'auto' ? 'modern' : 'legacy');

      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual(TOOL_CONTRACTS.map((t) => t.name).sort());
      for (const t of tools) {
        expect(t.inputSchema.type).toBe('object');
        expect(t.outputSchema?.type).toBe('object');
      }

      const status = await client.callTool({ name: 'whatsapp_get_status', arguments: {} });
      expect(status.isError).toBeFalsy();
      const parsed = ConnectionStatus.parse((status.structuredContent as { status: unknown }).status);
      expect(parsed).toMatchObject({ state: 'connected', transport: 'fake' });

      const chats = await client.callTool({ name: 'whatsapp_list_chats', arguments: {} });
      expect(chats.isError).toBeFalsy();
      expect(chats.structuredContent).toEqual({ chats: [], nextCursor: null });
    });
  }

  it('pairs through whatsapp_start_pairing with the fake transport', async () => {
    const transport = new FakeWhatsAppTransport();
    const r = await startApp(transport);
    running = r;
    const client = await connectClient(r.mcpUrl);
    cleanups.push(() => client.close());

    const started = await client.callTool({ name: 'whatsapp_start_pairing', arguments: { method: 'qr' } });
    const out = started.structuredContent as { status: ConnectionStatus; challenge: { method: string; qr: string } };
    expect(out.status.state).toBe('awaiting_pairing');
    expect(out.challenge.method).toBe('qr');
    expect(out.challenge.qr).toMatch(/^FAKE-QR-/);

    transport.completePairing();
    const status = await client.callTool({ name: 'whatsapp_get_status', arguments: {} });
    expect((status.structuredContent as { status: ConnectionStatus }).status.state).toBe('connected');
  });

  it('hides send tools in read-only mode', async () => {
    const r = await boot(undefined, true);
    const client = await connectClient(r.mcpUrl);
    cleanups.push(() => client.close());
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('whatsapp_send_text');
    expect(names).not.toContain('whatsapp_send_media');
    expect(names).toContain('whatsapp_get_status');
  });
});
