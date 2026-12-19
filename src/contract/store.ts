import type { Chat, ChatKind, Contact, Message, MessageRef } from './models.js';
import type { TransportEvent } from '../transport/types.js';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface ListChatsQuery {
  query?: string;
  kind?: ChatKind;
  unreadOnly: boolean;
  includeArchived: boolean;
  limit: number;
  cursor?: string;
}

export interface ListMessagesQuery {
  chatId: string;
  before?: string;
  after?: string;
  limit: number;
  cursor?: string;
}

export interface SearchMessagesQuery {
  query: string;
  chatId?: string;
  senderId?: string;
  before?: string;
  after?: string;
  hasMedia?: boolean;
  limit: number;
  cursor?: string;
}

export interface StoredMessage {
  message: Message;
  raw: string | null;
}

/**
 * Persistence and search contract implemented by the encrypted SQLite store
 * (node:sqlite with keyed HMAC search; see src/security/store.ts). The legacy
 * plaintext reference store uses FTS5 for migration and tests. The store is the
 * read side for every list/search/get tool; it is fed exclusively by
 * `apply(event)` from the transport subscription.
 */
export interface MessageStore {
  apply(event: TransportEvent): void;

  listChats(query: ListChatsQuery): Page<Chat>;
  searchContacts(query: string, limit: number): Contact[];
  listMessages(query: ListMessagesQuery): Page<Message>;
  searchMessages(query: SearchMessagesQuery): Page<{ message: Message; snippet: string }>;
  getMessage(ref: MessageRef): StoredMessage | null;
  getContext(ref: MessageRef, before: number, after: number): { before: Message[]; after: Message[] };

  close(): void;
}
