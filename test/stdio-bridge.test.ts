import { Client, InMemoryTransport, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { bridgeTransports, type Bridge } from '../src/stdio/bridge.js';
import { FakeWhatsAppTransport } from '../src/transport/fake.js';
import { startApp, TEST_TOKEN, type Running } from './helpers.js';

describe('stdio bridge', () => {
  let running: Running | undefined;
  let bridge: Bridge | undefined;

  afterEach(async () => {
    await bridge?.close();
    await running?.app.close();
  });

  for (const mode of ['legacy', 'auto'] as const) {
    it(`relays a ${mode} MCP session to the HTTP server with the bearer token`, async () => {
      const transport = new FakeWhatsAppTransport({ paired: true });
      await transport.connect();
      running = await startApp(transport);

      const [clientSide, localSide] = InMemoryTransport.createLinkedPair();
      const remote = new StreamableHTTPClientTransport(running.mcpUrl, {
        requestInit: { headers: { authorization: `Bearer ${TEST_TOKEN}` } },
      });
      bridge = await bridgeTransports(localSide, remote);

      const client = new Client({ name: 'bridge-test', version: '0.0.0' }, { versionNegotiation: { mode } });
      await client.connect(clientSide);
      const status = await client.callTool({ name: 'whatsapp_get_status', arguments: {} });
      expect((status.structuredContent as { status: { state: string } }).status.state).toBe('connected');
      expect((await client.listTools()).tools.length).toBeGreaterThan(5);
      await client.close();
    });
  }

  it('surfaces auth failures to the local client instead of hanging', async () => {
    running = await startApp(new FakeWhatsAppTransport({ paired: true }));
    const [clientSide, localSide] = InMemoryTransport.createLinkedPair();
    const remote = new StreamableHTTPClientTransport(running.mcpUrl, {
      requestInit: { headers: { authorization: 'Bearer wrong-wrong-wrong-wrong-wrong-wrong' } },
    });
    bridge = await bridgeTransports(localSide, remote);
    const client = new Client({ name: 'bridge-test', version: '0.0.0' });
    await expect(client.connect(clientSide)).rejects.toThrow();
  });
});
