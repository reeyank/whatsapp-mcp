import { describe, expect, it } from 'vitest';
import { api, authorize, connectMcp, decodeJwt, registerClient, signUp } from './helpers.js';

/**
 * Black-box smoke against a running deployment with HOSTED_TRANSPORT=fake
 * (e.g. the Compose stack). Skipped unless HOSTED_E2E_URL is set:
 *   HOSTED_E2E_URL=http://localhost:3911 pnpm vitest run test/e2e.test.ts
 */
const base = process.env.HOSTED_E2E_URL;

describe.skipIf(!base)('deployed hosted app (fake transport)', () => {
  it('signs up, authorizes an MCP client, pairs, and serves tools', async () => {
    const url = base!;
    const health = await fetch(`${url}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, database: 'ok', transport: 'fake' });

    for (const page of ['/', '/sign-in', '/sign-up', '/consent', '/dashboard']) {
      const response = await fetch(url + page);
      expect(response.status, page).toBe(200);
      expect(response.headers.get('x-frame-options'), page).toBe('DENY');
    }

    const user = await signUp(url, `e2e-${Date.now()}@example.com`);
    const client = await registerClient(url, 'E2E Client');
    const tokens = await authorize(url, user, client.client_id);
    expect(decodeJwt(tokens.access_token).aud).toBe(`${url}/mcp`);

    const pairing = await api(url, user, '/api/whatsapp/pairing', { method: 'POST', body: { method: 'qr' } });
    expect(pairing.body.qrPngDataUrl).toMatch(/^data:image\/png;base64,/);
    let state = pairing.body.status.state as string;
    for (let i = 0; i < 20 && state !== 'connected'; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      state = (await api(url, user, '/api/whatsapp/status')).body.status.state;
    }
    expect(state).toBe('connected');

    const mcp = await connectMcp(url, tokens.access_token);
    const status = (await mcp.callTool({ name: 'whatsapp_get_status', arguments: {} })).structuredContent as { status: { state: string } };
    expect(status.status.state).toBe('connected');
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    expect(names).toContain('whatsapp_list_chats');
    expect(names).not.toContain('whatsapp_send_text');
    await mcp.close();
  });
});
