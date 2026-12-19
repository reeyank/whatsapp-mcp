import { chmodSync, mkdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Config } from './config.js';
import type { ConnectionState } from './contract/models.js';
import type { MessageStore } from './contract/store.js';
import { createHttpApp, HEALTH_PATH, MCP_PATH, type HttpApp } from './http/app.js';
import type { MediaFetcher } from './media/fetch.js';
import {
  EncryptedSqliteMessageStore,
  SELF_HOSTED_USER_ID,
  createEncryptedAuthState,
  prepareUserData,
} from './security/index.js';
import { STORE_FILE_NAME, attachStore } from './store/index.js';
import { createTransport } from './transport/index.js';
import type { WhatsAppTransport } from './transport/types.js';

export interface RunningServer {
  app: HttpApp;
  address: AddressInfo;
  /** Base URL, e.g. http://127.0.0.1:8787 */
  url: string;
  transport: WhatsAppTransport;
  store: MessageStore;
  /** Stop accepting requests, close the WhatsApp socket (keeping credentials), and close the store. Idempotent. */
  close(): Promise<void>;
}

export interface StartServerOptions {
  log?: (message: string) => void;
  /** Transport factory (tests inject mocked sockets); defaults to {@link createTransport}. */
  createTransport?: typeof createTransport;
  fetchMedia?: MediaFetcher;
}

/**
 * Wire the whole server: SQLite store at `<dataDir>/whatsapp.db`, the
 * configured transport (fed into the store), the HTTP MCP app, then connect.
 * Connection failures do not stop the server: it stays up so the owner can
 * pair or inspect status through the MCP tools.
 */
export async function startServer(config: Config, options: StartServerOptions = {}): Promise<RunningServer> {
  const log = options.log ?? (() => {});
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  try {
    // auth/ (written by Baileys with default modes) and whatsapp.db are secret; keep the parent owner-only.
    chmodSync(config.dataDir, 0o700);
  } catch (error) {
    log(`could not restrict ${config.dataDir} to owner-only: ${error instanceof Error ? error.message : String(error)}`);
  }
  const retention = { maxAgeMs: config.retention.maxAgeMs, maxMessages: config.retention.maxMessages };
  const prepared = prepareUserData({
    dir: config.dataDir,
    userId: SELF_HOSTED_USER_ID,
    masterKey: config.dataEncryption.key,
    masterKeyId: config.dataEncryption.keyId,
    retention,
    log,
  });
  const store = new EncryptedSqliteMessageStore(join(config.dataDir, STORE_FILE_NAME), {
    protection: prepared.protection,
    retention,
  });
  store.enforceRetention({ vacuum: true });
  const authFactory = (folder: string) => createEncryptedAuthState(folder, prepared.protection);
  const transport = (options.createTransport ?? createTransport)(config, {
    loadMessage: (ref) => store.getMessage(ref)?.raw ?? null,
    authFactory,
  });
  const detachStore = attachStore(store, transport, (error, event) =>
    log(`store: failed to apply ${event.type} event: ${error instanceof Error ? error.message : String(error)}`),
  );
  let lastState: ConnectionState | null = null;
  const detachLog = transport.subscribe((event) => {
    if (event.type !== 'connection' || event.status.state === lastState) return;
    lastState = event.status.state;
    const detail = event.status.lastError ? ` (${event.status.lastError})` : '';
    log(`whatsapp: ${event.status.state}${detail}`);
    if (event.status.state === 'awaiting_pairing') {
      log('whatsapp: not linked yet; call whatsapp_start_pairing or run scripts/pair.mjs');
    }
  });

  const app = createHttpApp({ config, transport, store, fetchMedia: options.fetchMedia, log });
  let address: AddressInfo;
  try {
    address = await app.listen();
  } catch (error) {
    detachLog();
    detachStore();
    store.close();
    throw error;
  }
  const url = `http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}`;
  log(`listening on ${url} (mcp: ${MCP_PATH}, health: ${HEALTH_PATH}, transport: ${transport.kind}, read-only: ${config.readOnly})`);

  await transport.connect().catch((error: unknown) => {
    log(`whatsapp: connect failed: ${error instanceof Error ? error.message : String(error)}`);
  });

  const sweep = setInterval(() => {
    try {
      const cleaned = store.enforceRetention({ vacuum: true });
      if (cleaned.deletedTotal > 0) log(`retention: removed ${cleaned.deletedTotal} stored message(s)`);
    } catch (error) {
      log(`retention sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }, config.retention.sweepIntervalMs);
  sweep.unref();

  let closing: Promise<void> | null = null;
  const close = () =>
    (closing ??= (async () => {
      clearInterval(sweep);
      await app.close().catch((error: unknown) => log(`http close failed: ${String(error)}`));
      await transport.disconnect().catch((error: unknown) => log(`whatsapp disconnect failed: ${String(error)}`));
      detachLog();
      detachStore();
      store.close();
    })());

  return { app, address, url, transport, store, close };
}
