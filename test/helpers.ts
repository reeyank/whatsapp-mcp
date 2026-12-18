import type { AddressInfo } from 'node:net';
import { Client, StreamableHTTPClientTransport, type VersionNegotiationMode } from '@modelcontextprotocol/client';
import { DEFAULT_MEDIA_MAX_BYTES } from '../src/config.js';
import { createHttpApp, type HttpApp } from '../src/http/app.js';
import type { MediaFetcher } from '../src/media/fetch.js';
import { attachStore, SqliteMessageStore } from '../src/store/index.js';
import type { WhatsAppTransport } from '../src/transport/types.js';

export const TEST_TOKEN = 'test-token-0123456789abcdef0123456789abcdef';

export interface Running {
  app: HttpApp;
  address: AddressInfo;
  base: string;
  mcpUrl: URL;
  store: SqliteMessageStore;
  /** Close the HTTP app and the store. */
  close(): Promise<void>;
}

export interface StartAppOptions {
  readOnly?: boolean;
  dataDir?: string;
  mediaMaxBytes?: number;
  fetchMedia?: MediaFetcher;
  store?: SqliteMessageStore;
}

/** Boot the HTTP app on an ephemeral port with an in-memory store fed by `transport`. */
export async function startApp(transport: WhatsAppTransport, options: StartAppOptions = {}): Promise<Running> {
  const store = options.store ?? new SqliteMessageStore(':memory:');
  const detach = attachStore(store, transport);
  const app = createHttpApp({
    config: {
      token: TEST_TOKEN,
      host: '127.0.0.1',
      port: 0,
      allowedHosts: [],
      readOnly: options.readOnly ?? false,
      dataDir: options.dataDir ?? '/nonexistent-test-data-dir',
      mediaMaxBytes: options.mediaMaxBytes ?? DEFAULT_MEDIA_MAX_BYTES,
    },
    transport,
    store,
    fetchMedia: options.fetchMedia,
  });
  const address = await app.listen();
  const base = `http://127.0.0.1:${address.port}`;
  let closed = false;
  return {
    app,
    address,
    base,
    mcpUrl: new URL('/mcp', base),
    store,
    close: async () => {
      if (closed) return;
      closed = true;
      await app.close();
      detach();
      store.close();
    },
  };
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
