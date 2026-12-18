import { join } from 'node:path';
import type { MessageStore } from '../contract/store.js';
import type { TransportEvent, WhatsAppTransport } from '../transport/types.js';
import { SqliteMessageStore, type SqliteMessageStoreOptions } from './sqlite.js';

export {
  MAX_CONTEXT,
  MAX_PAGE_SIZE,
  SNIPPET_CLOSE,
  SNIPPET_ELLIPSIS,
  SNIPPET_OPEN,
  SQLITE_SCHEMA_VERSION,
  SqliteMessageStore,
  StoreError,
  buildFtsQuery,
  type SqliteMessageStoreOptions,
  type StoreErrorCode,
} from './sqlite.js';

/** File name of the store inside `$WHATSAPP_MCP_DATA_DIR`. */
export const STORE_FILE_NAME = 'whatsapp.db';

/** Open (creating if needed) the SQLite store at `<dataDir>/whatsapp.db`. */
export function openMessageStore(dataDir: string, options?: SqliteMessageStoreOptions): SqliteMessageStore {
  return new SqliteMessageStore(join(dataDir, STORE_FILE_NAME), options);
}

/**
 * Feed every transport event into the store. A failing event is reported to
 * `onError` instead of throwing into the transport's emit loop. Returns the
 * unsubscribe function.
 */
export function attachStore(
  store: MessageStore,
  transport: Pick<WhatsAppTransport, 'subscribe'>,
  onError: (error: unknown, event: TransportEvent) => void = () => {},
): () => void {
  return transport.subscribe((event) => {
    try {
      store.apply(event);
    } catch (error) {
      onError(error, event);
    }
  });
}
