import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from '@modelcontextprotocol/client';
import { createHttpApp, type HttpApp } from '../src/http/app.js';
import type { WhatsAppTransport } from '../src/transport/types.js';

export const TEST_TOKEN = 'test-token-0123456789abcdef0123456789abcdef';

export interface Running {
  app: HttpApp;
  address: AddressInfo;
  base: string;
  mcpUrl: URL;
}

export async function startApp(transport: WhatsAppTransport, options: { readOnly?: boolean } = {}): Promise<Running> {
  const app = createHttpApp({
    config: { token: TEST_TOKEN, host: '127.0.0.1', port: 0, allowedHosts: [], readOnly: options.readOnly ?? false },
    transport,
  });
  const address = await app.listen();
  const base = `http://127.0.0.1:${address.port}`;
  return { app, address, base, mcpUrl: new URL('/mcp', base) };
}

export async function connectClient(
  url: URL,
  options: { token?: string; mode?: VersionNegotiationMode } = {},
): Promise<Client> {
  const client = new Client(
    { name: 'whatsapp-mcp-test', version: '0.0.0' },
    { versionNegotiation: { mode: options.mode ?? 'legacy' } },
  );
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: `Bearer ${options.token ?? TEST_TOKEN}` } },
  });
  await client.connect(transport);
  return client;
}
