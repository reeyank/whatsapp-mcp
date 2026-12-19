import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementSync } from 'node:sqlite';
import type { Chat, ChatKind, Contact, DeliveryStatus, MediaInfo, Message, MessageKind, MessageRef } from '../contract/models.js';
import type {
  ListChatsQuery,
  ListMessagesQuery,
  MessageStore,
  Page,
  SearchMessagesQuery,
  StoredMessage,
} from '../contract/store.js';
import type { TransportEvent, TransportMessage } from '../transport/types.js';
import {
  CHAT_KINDS,
  MAX_CONTEXT,
  MAX_PAGE_SIZE,
  MESSAGE_KINDS,
  STATUS_BROADCAST_JID,
  StoreError,
  asCount,
  asInt,
  asStatus,
  clampCount,
  clampLimit,
  decodeCursor,
  encodeCursor,
  fold,
  inferChatKind,
  isNonEmptyString,
  isPhoneJid,
  isRecord,
  isUserJidLike,
  jidUser,
  maxNullable,
  mergeStatus,
  normalizeMessage,
  parseMedia,
  parseTimestamp,
  stripNul,
  toIso,
  type NormalizedMessage,
} from '../store/sqlite.js';
import { DataProtectionError, safeEqual } from './crypto.js';
import type { UserDataProtection } from './context.js';
import {
  buildSnippet,
  exactQueryTokens,
  foldedTokens,
  hasPrefixTerm,
  messageMatchesItems,
  parseSearchQuery,
  uniqueFoldedTokens,
} from './search.js';

export const ENCRYPTED_STORE_FORMAT = 'encrypted-sqlite';
export const ENCRYPTED_STORE_VERSION = 1;

export interface RetentionPolicy {
  maxAgeMs?: number;
  maxMessages?: number;
}

export interface RetentionCleanupResult {
  deletedExpired: number;
  deletedOverCap: number;
  deletedTotal: number;
  vacuumed: boolean;
}

export interface EncryptedSqliteMessageStoreOptions {
  protection: UserDataProtection;
  retention?: RetentionPolicy;
  now?: () => number;
  busyTimeoutMs?: number;
}

interface MessageRecord {
  chatId: string;
  id: string;
  senderId: string;
  senderName: string | null;
  fromMe: boolean;
  ts: number;
  kind: MessageKind;
  text: string | null;
  media: MediaInfo | null;
  quotedMessageId: string | null;
  status: DeliveryStatus | null;
  editedAt: number | null;
  deleted: boolean;
}

interface ChatRecord {
  id: string;
  kind: ChatKind;
  name: string | null;
  unreadCount: number;
  lastMessageAt: number | null;
  archived: boolean;
  pinned: boolean;
  mutedUntil: number | null;
}

interface MessageRow {
  pk: number;
  chat_idx: string;
  id_idx: string;
  ts: number;
  payload: string;
  raw?: string | null;
}

interface ChatRow {
  id_idx: string;
  blob: string;
}

const SCHEMA_SQL = `
  CREATE TABLE enc_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE chats (
    id_idx TEXT PRIMARY KEY,
    blob   TEXT NOT NULL
  );
  CREATE TABLE contacts (
    id_idx TEXT PRIMARY KEY,
    blob   TEXT NOT NULL
  );
  CREATE TABLE messages (
    pk       INTEGER PRIMARY KEY,
    chat_idx TEXT NOT NULL,
    id_idx   TEXT NOT NULL,
    ts       INTEGER NOT NULL,
    payload  TEXT NOT NULL,
    raw      TEXT,
    UNIQUE (chat_idx, id_idx)
  );
  CREATE INDEX messages_chat_ts ON messages (chat_idx, ts, pk);
  CREATE INDEX messages_ts ON messages (ts, pk);
  CREATE TABLE message_tokens (
    pk         INTEGER NOT NULL REFERENCES messages(pk) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    PRIMARY KEY (pk, token_hash)
  );
  CREATE INDEX message_tokens_hash ON message_tokens (token_hash);
`;

const META_SENTINEL_AAD = 'meta:sentinel';

function chatAad(idIdx: string): string {
  return `row:chats:${idIdx}`;
}
function contactAad(idIdx: string): string {
  return `row:contacts:${idIdx}`;
}
function messageAad(chatIdx: string, idIdx: string, field: 'payload' | 'raw'): string {
  return `row:messages:${chatIdx}:${idIdx}:${field}`;
}
function sentinelValue(userId: string): string {
  return `whatsapp-mcp-store:v${ENCRYPTED_STORE_VERSION}:${userId}`;
}

/**
 * Encrypted SQLite message store for hosted and self-hosted deployments.
 *
 * Every sensitive column is AES-256-GCM ciphertext under the per-user data key
 * (HKDF-derived store subkey): chat/contact identifiers and metadata, message
 * ids, senders, text, captions, media metadata, status, quoted ids, and the
 * raw WAMessage payload. SQLite only sees opaque HMAC blind indexes (for
 * equality/joins), message timestamps, row ids, and keyed token hashes used by
 * the search index. Search decrypts candidate rows in memory and matches with
 * the same term/phrase/prefix/AND semantics as the FTS5 store.
 */
export class EncryptedSqliteMessageStore implements MessageStore {
  readonly path: string;
  private readonly protection: UserDataProtection;
  private readonly retentionMaxAgeMs: number | undefined;
  private readonly retentionMaxMessages: number | undefined;
  private readonly now: () => number;
  private db: DatabaseSync | null;
  private readonly statements = new Map<string, StatementSync>();

  constructor(path: string, options: EncryptedSqliteMessageStoreOptions) {
    this.protection = options.protection;
    this.retentionMaxAgeMs = options.retention?.maxAgeMs;
    this.retentionMaxMessages = options.retention?.maxMessages;
    this.now = options.now ?? Date.now;
    const inMemory = path === ':memory:' || path === '';
    this.path = inMemory ? ':memory:' : resolve(path);
    let created = false;
    if (!inMemory) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      created = !existsSync(this.path);
    }
    this.db = new DatabaseSync(this.path);
    try {
      if (!inMemory) {
        try {
          if (created) chmodSync(this.path, 0o600);
        } catch {
          // Best effort: the parent directory is already private.
        }
      }
      this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(options.busyTimeoutMs ?? 5000))}`);
      if (!inMemory) {
        this.db.exec('PRAGMA journal_mode = WAL');
        this.db.exec('PRAGMA synchronous = NORMAL');
      }
      this.db.exec('PRAGMA foreign_keys = ON');
      this.db.exec('PRAGMA secure_delete = ON');
      this.initialize();
    } catch (error) {
      try {
        this.db.close();
      } catch {
        // ignore
      }
      this.db = null;
      throw error;
    }
  }

  schemaVersion(): number {
    const row = this.stmt('SELECT value FROM enc_meta WHERE key = ?').get('format_version') as { value?: SQLOutputValue } | undefined;
    return Number(row?.value ?? 0);
  }

  /** Run a WAL checkpoint (used before closing migration temp files). */
  checkpoint(): void {
    try {
      this.conn.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // Best effort; close still flushes.
    }
  }

  close(): void {
    if (!this.db) return;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // ignore (e.g. inside an open transaction)
    }
    this.statements.clear();
    this.db.close();
    this.db = null;
  }

  // ---------------------------------------------------------------- writes

  apply(event: TransportEvent): void {
    if (!event || typeof event !== 'object') return;
    switch (event.type) {
      case 'messages':
        if (Array.isArray(event.items)) {
          this.transaction(() => event.items.forEach((item) => this.upsertMessage(item)));
          this.maybeEnforceRetention();
        }
        return;
      case 'message_update':
        this.transaction(() => this.updateMessage(event.ref, event.patch));
        this.maybeEnforceRetention();
        return;
      case 'chats':
        if (Array.isArray(event.chats)) this.transaction(() => event.chats.forEach((chat) => this.upsertChat(chat)));
        return;
      case 'chat_update':
        this.transaction(() => this.updateChat(event.chatId, event.patch));
        return;
      case 'contacts':
        if (Array.isArray(event.contacts)) {
          this.transaction(() => event.contacts.forEach((contact) => this.upsertContact(contact)));
        }
        return;
      default:
        return;
    }
  }

  private upsertMessage(item: TransportMessage): void {
    const m = normalizeMessage(item?.message);
    if (!m) return;
    const raw = typeof item.raw === 'string' ? item.raw : null;
    const chatIdx = this.protection.indexId('chat', m.chatId);
    const idIdx = this.protection.indexId('message', m.id);
    const existing = this.stmt(
      'SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages WHERE chat_idx = ? AND id_idx = ?',
    ).get(chatIdx, idIdx) as MessageRow | undefined;

    if (!existing) {
      const record = recordFromNormalized(m);
      const payload = this.protection.sealStoreString(messageAad(chatIdx, idIdx, 'payload'), JSON.stringify(record));
      const sealedRaw = raw === null ? null : this.protection.sealStoreString(messageAad(chatIdx, idIdx, 'raw'), raw);
      const result = this.stmt(
        'INSERT INTO messages (chat_idx, id_idx, ts, payload, raw) VALUES (?, ?, ?, ?, ?)',
      ).run(chatIdx, idIdx, record.ts, payload, sealedRaw);
      const pk = Number(result.lastInsertRowid);
      this.setTokens(pk, record.text);
    } else {
      const prev = this.decodeMessageRow(existing);
      const prevEdited = prev.editedAt;
      const keepEditedText = prevEdited !== null && (m.editedAt === null || m.editedAt < prevEdited);
      const text = keepEditedText ? prev.text : stripNul(m.text);
      const media = parseMedia(m.mediaJson) ?? prev.media;
      const next: MessageRecord = {
        chatId: prev.chatId,
        id: prev.id,
        senderId: m.senderId,
        senderName: m.senderName ?? prev.senderName,
        fromMe: m.fromMe,
        ts: m.ts,
        kind: m.kind,
        text,
        media,
        quotedMessageId: m.quotedId ?? prev.quotedMessageId,
        status: mergeStatus(prev.status, m.status),
        editedAt: maxNullable(prevEdited, m.editedAt),
        deleted: prev.deleted || m.deleted,
      };
      const payload = this.protection.sealStoreString(messageAad(chatIdx, idIdx, 'payload'), JSON.stringify(next));
      let sealedRaw = existing.raw ?? null;
      if (raw !== null) sealedRaw = this.protection.sealStoreString(messageAad(chatIdx, idIdx, 'raw'), raw);
      this.stmt('UPDATE messages SET ts = ?, payload = ?, raw = ? WHERE pk = ?').run(next.ts, payload, sealedRaw, existing.pk);
      if (text !== prev.text) this.setTokens(existing.pk, text);
    }

    this.ensureChat(m.chatId);
    if (m.kind !== 'reaction') this.touchChatLastMessage(m.chatId, m.ts);
  }

  private updateMessage(ref: MessageRef, patch: unknown): void {
    if (!ref || !isNonEmptyString(ref.chatId) || !isNonEmptyString(ref.messageId) || !isRecord(patch)) return;
    const chatIdx = this.protection.indexId('chat', ref.chatId);
    const idIdx = this.protection.indexId('message', ref.messageId);
    const row = this.stmt('SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages WHERE chat_idx = ? AND id_idx = ?').get(
      chatIdx,
      idIdx,
    ) as MessageRow | undefined;
    if (!row) return;
    const prev = this.decodeMessageRow(row);
    const next: MessageRecord = { ...prev };
    let changed = false;
    if ('status' in patch) {
      const status = asStatus(patch.status);
      if (status) {
        const merged = mergeStatus(prev.status, status);
        if (merged !== prev.status) {
          next.status = merged;
          changed = true;
        }
      }
    }
    if ('text' in patch && (patch.text === null || typeof patch.text === 'string')) {
      const text = stripNul(patch.text);
      if (text !== prev.text) {
        next.text = text;
        changed = true;
      }
    }
    if ('editedAt' in patch) {
      if (patch.editedAt === null) {
        if (prev.editedAt !== null) {
          next.editedAt = null;
          changed = true;
        }
      } else {
        const editedAt = parseTimestamp(patch.editedAt);
        if (editedAt !== null && editedAt !== prev.editedAt) {
          next.editedAt = editedAt;
          changed = true;
        }
      }
    }
    if ('deleted' in patch && typeof patch.deleted === 'boolean') {
      if (patch.deleted !== prev.deleted) {
        next.deleted = patch.deleted;
        changed = true;
      }
    }
    if (!changed) return;
    const payload = this.protection.sealStoreString(messageAad(chatIdx, idIdx, 'payload'), JSON.stringify(next));
    this.stmt('UPDATE messages SET payload = ? WHERE pk = ?').run(payload, row.pk);
    if (next.text !== prev.text) this.setTokens(row.pk, next.text);
  }

  private upsertChat(input: Chat): void {
    if (!isRecord(input) || !isNonEmptyString(input.id)) return;
    const id = input.id;
    const kind = CHAT_KINDS.has(input.kind as string) ? (input.kind as ChatKind) : inferChatKind(id);
    const name = typeof input.name === 'string' ? stripNul(input.name) : null;
    const unreadCount = asCount(input.unreadCount) ?? 0;
    const lastMessageAt = parseTimestamp(input.lastMessageAt);
    const mutedUntil = parseTimestamp(input.mutedUntil);
    const existing = this.getChatRecord(id);
    if (!existing) {
      this.putChatRecord({
        id,
        kind,
        name,
        unreadCount,
        lastMessageAt,
        archived: input.archived === true,
        pinned: input.pinned === true,
        mutedUntil,
      });
      return;
    }
    this.putChatRecord({
      id,
      kind,
      name: name ?? existing.name,
      unreadCount,
      lastMessageAt:
        existing.lastMessageAt === null
          ? lastMessageAt
          : lastMessageAt === null
            ? existing.lastMessageAt
            : Math.max(existing.lastMessageAt, lastMessageAt),
      archived: input.archived === true,
      pinned: input.pinned === true,
      mutedUntil,
    });
  }

  private updateChat(chatId: string, patch: unknown): void {
    if (!isNonEmptyString(chatId) || !isRecord(patch)) return;
    const rec = this.ensureChat(chatId);
    let changed = false;
    if ('kind' in patch && CHAT_KINDS.has(patch.kind as string)) {
      rec.kind = patch.kind as ChatKind;
      changed = true;
    }
    if ('name' in patch && typeof patch.name === 'string' && patch.name.length > 0) {
      rec.name = stripNul(patch.name);
      changed = true;
    }
    if ('unreadCount' in patch) {
      const unread = asCount(patch.unreadCount);
      if (unread !== null) {
        rec.unreadCount = unread;
        changed = true;
      }
    }
    if ('lastMessageAt' in patch) {
      const value = parseTimestamp(patch.lastMessageAt);
      if (value !== null && (rec.lastMessageAt === null || value > rec.lastMessageAt)) {
        rec.lastMessageAt = value;
        changed = true;
      }
    }
    if ('mutedUntil' in patch) {
      if (patch.mutedUntil === null) {
        rec.mutedUntil = null;
        changed = true;
      } else {
        const value = parseTimestamp(patch.mutedUntil);
        if (value !== null) {
          rec.mutedUntil = value;
          changed = true;
        }
      }
    }
    if ('archived' in patch && typeof patch.archived === 'boolean') {
      rec.archived = patch.archived;
      changed = true;
    }
    if ('pinned' in patch && typeof patch.pinned === 'boolean') {
      rec.pinned = patch.pinned;
      changed = true;
    }
    if (changed) this.putChatRecord(rec);
  }

  private ensureChat(chatId: string): ChatRecord {
    const existing = this.getChatRecord(chatId);
    if (existing) return existing;
    const rec: ChatRecord = {
      id: chatId,
      kind: inferChatKind(chatId),
      name: null,
      unreadCount: 0,
      lastMessageAt: null,
      archived: false,
      pinned: false,
      mutedUntil: null,
    };
    this.putChatRecord(rec);
    return rec;
  }

  private touchChatLastMessage(chatId: string, ts: number): void {
    const rec = this.getChatRecord(chatId);
    if (!rec) return;
    if (rec.lastMessageAt === null || rec.lastMessageAt < ts) {
      rec.lastMessageAt = ts;
      this.putChatRecord(rec);
    }
  }

  private upsertContact(input: Contact): void {
    if (!isRecord(input) || !isNonEmptyString(input.id)) return;
    const str = (value: unknown) => (typeof value === 'string' && value.length > 0 ? stripNul(value) : null);
    const id = input.id;
    const existing = this.getContactRecord(id);
    const next: Contact = {
      id,
      phoneJid: str(input.phoneJid) ?? existing?.phoneJid ?? null,
      lid: str(input.lid) ?? existing?.lid ?? null,
      name: str(input.name) ?? existing?.name ?? null,
      pushName: str(input.pushName) ?? existing?.pushName ?? null,
      isBusiness: input.isBusiness === true,
    };
    this.putContactRecord(next);
    this.mergeContactAliases(id);
  }

  private mergeContactAliases(id: string): string {
    const self = this.getContactRecord(id);
    if (!self) return id;
    const lid = self.lid;
    const phone = self.phoneJid;
    if (!lid && !phone) return id;
    const all = this.allContactRecords();
    const others = all.filter(
      (other) =>
        other.id !== id &&
        ((lid !== null && (other.id === lid || other.lid === lid)) ||
          (phone !== null && (other.id === phone || other.phoneJid === phone))),
    );
    if (others.length === 0) {
      if (lid && isPhoneJid(id)) this.moveIdentity(lid, id);
      return id;
    }
    const rows = [self, ...others];
    const survivorRow = rows.find((row) => isPhoneJid(row.id)) ?? self;
    const survivor = survivorRow.id;
    const ordered = [self, ...(survivorRow === self ? [] : [survivorRow]), ...others.filter((row) => row !== survivorRow)];
    const pick = (key: 'phoneJid' | 'lid' | 'name' | 'pushName') => {
      for (const row of ordered) {
        const value = row[key];
        if (value !== null && value !== undefined && value !== '') return value;
      }
      return null;
    };
    const merged: Contact = {
      id: survivor,
      phoneJid: pick('phoneJid') ?? (isPhoneJid(survivor) ? survivor : null),
      lid: pick('lid'),
      name: pick('name'),
      pushName: pick('pushName'),
      isBusiness: self.isBusiness,
    };
    for (const row of rows) {
      if (row.id === survivor) continue;
      this.deleteContactRecord(row.id);
      this.moveIdentity(row.id, survivor);
    }
    this.putContactRecord(merged);
    if (merged.lid && merged.lid !== survivor) this.moveIdentity(merged.lid, survivor);
    return survivor;
  }

  private moveIdentity(from: string, to: string): void {
    if (from === to || !isUserJidLike(from)) return;
    const fromChatIdx = this.protection.indexId('chat', from);
    const toChatIdx = this.protection.indexId('chat', to);
    const sourceRows = this.stmt('SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages WHERE chat_idx = ?').all(
      fromChatIdx,
    ) as unknown as MessageRow[];
    for (const row of sourceRows) {
      const duplicate = this.stmt('SELECT pk FROM messages WHERE chat_idx = ? AND id_idx = ?').get(toChatIdx, row.id_idx);
      if (duplicate) {
        this.deleteMessagePk(row.pk);
        continue;
      }
      const rec = this.decodeMessageRow(row);
      const next: MessageRecord = { ...rec, chatId: to };
      const payload = this.protection.sealStoreString(messageAad(toChatIdx, row.id_idx, 'payload'), JSON.stringify(next));
      let sealedRaw: string | null = null;
      if (row.raw !== null && row.raw !== undefined) {
        const rawText = this.protection.openStoreString(messageAad(fromChatIdx, row.id_idx, 'raw'), row.raw, 'Encrypted message payload');
        sealedRaw = this.protection.sealStoreString(messageAad(toChatIdx, row.id_idx, 'raw'), rawText);
      }
      this.stmt('UPDATE messages SET chat_idx = ?, payload = ?, raw = ? WHERE pk = ?').run(toChatIdx, payload, sealedRaw, row.pk);
    }
    // Re-key authored messages everywhere.
    const authored = this.stmt(
      'SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages WHERE chat_idx <> ?',
    ).all(fromChatIdx) as unknown as MessageRow[];
    for (const row of authored) {
      const rec = this.decodeMessageRow(row);
      if (rec.senderId !== from) continue;
      const next: MessageRecord = { ...rec, senderId: to };
      const payload = this.protection.sealStoreString(messageAad(row.chat_idx, row.id_idx, 'payload'), JSON.stringify(next));
      this.stmt('UPDATE messages SET payload = ? WHERE pk = ?').run(payload, row.pk);
    }
    const old = this.getChatRecord(from);
    if (!old) return;
    const target = this.getChatRecord(to);
    if (!target) {
      this.deleteChatRecord(from);
      this.putChatRecord({ ...old, id: to });
      return;
    }
    const merged: ChatRecord = {
      ...target,
      name: target.name ?? old.name,
      unreadCount: Math.max(target.unreadCount, old.unreadCount),
      lastMessageAt:
        target.lastMessageAt === null
          ? old.lastMessageAt
          : old.lastMessageAt === null
            ? target.lastMessageAt
            : Math.max(target.lastMessageAt, old.lastMessageAt),
      mutedUntil: target.mutedUntil ?? old.mutedUntil,
    };
    this.putChatRecord(merged);
    this.deleteChatRecord(from);
  }

  // ----------------------------------------------------------------- reads

  listChats(query: ListChatsQuery): Page<Chat> {
    const limit = clampLimit(query.limit, MAX_PAGE_SIZE);
    const text = typeof query.query === 'string' ? fold(query.query.trim()) : '';
    if (query.kind !== undefined && !CHAT_KINDS.has(query.kind)) {
      throw new StoreError('invalid_argument', `Unknown chat kind: ${String(query.kind)}`);
    }
    const contacts = new Map<string, Contact>();
    for (const contact of this.allContactRecords()) contacts.set(contact.id, contact);
    let items: Array<{ chat: Chat; pinned: number; lastAt: number | null; id: string }> = [];
    for (const rec of this.allChatRecords()) {
      if (query.kind !== undefined && rec.kind !== query.kind) continue;
      if (query.kind !== 'broadcast' && rec.id === STATUS_BROADCAST_JID) continue;
      if (query.unreadOnly && rec.unreadCount <= 0) continue;
      if (!query.includeArchived && rec.archived) continue;
      const contact = contacts.get(rec.id);
      const displayName = rec.name ?? contact?.name ?? contact?.pushName ?? null;
      if (text) {
        const chatSearch = fold(`${rec.name ?? ''}\n${rec.id}`);
        const contactSearch = contact
          ? fold([contact.name, contact.pushName, contact.id, contact.phoneJid, contact.lid].filter((v) => v !== null).join('\n'))
          : '';
        if (!chatSearch.includes(text) && !contactSearch.includes(text)) continue;
      }
      const chat: Chat = {
        id: rec.id,
        kind: rec.kind,
        name: displayName,
        unreadCount: Math.max(0, rec.unreadCount),
        lastMessageAt: rec.lastMessageAt === null ? null : toIso(rec.lastMessageAt),
        archived: rec.archived,
        pinned: rec.pinned,
        mutedUntil: rec.mutedUntil === null ? null : toIso(rec.mutedUntil),
      };
      items.push({ chat, pinned: rec.pinned ? 1 : 0, lastAt: rec.lastMessageAt, id: rec.id });
    }
    items.sort((a, b) => compareChats(a, b));
    if (query.cursor) {
      const cur = decodeCursor(query.cursor, 'c');
      const cursorItem = {
        pinned: cursorIntSafe(cur, 0),
        lastAt: cursorNullableIntSafe(cur, 1),
        id: cursorStringSafe(cur, 2),
        chat: null as unknown as Chat,
      };
      items = items.filter((item) => compareChatKeys(item, cursorItem) > 0);
    }
    const page = items.slice(0, limit).map((item) => item.chat);
    const last = items.length > limit ? items[limit - 1] : undefined;
    return {
      items: page,
      nextCursor: last ? encodeCursor('c', [last.pinned, last.lastAt, last.id]) : null,
    };
  }

  searchContacts(query: string, limit: number): Contact[] {
    const max = clampLimit(limit, MAX_PAGE_SIZE);
    const q = typeof query === 'string' ? fold(query.trim()) : '';
    if (!q) return [];
    const digits = /^[\d\s+\-().]+$/.test(q) ? q.replace(/\D/g, '') : '';
    const ranked: Array<{ contact: Contact; rank: number; sortA: string; id: string }> = [];
    for (const contact of this.allContactRecords()) {
      const nameFold = contact.name === null ? null : fold(contact.name);
      const pushFold = contact.pushName === null ? null : fold(contact.pushName);
      const phoneSource = contact.phoneJid ?? (isPhoneJid(contact.id) ? contact.id : null);
      const contactDigits = phoneSource ? jidUser(phoneSource).replace(/\D/g, '') : '';
      const searchKey = fold(
        [contact.name, contact.pushName, contact.id, contact.phoneJid, contact.lid].filter((v) => v !== null).join('\n'),
      );
      const matches = searchKey.includes(q) || (digits.length >= 3 && contactDigits.includes(digits));
      if (!matches) continue;
      const rank =
        nameFold === q || pushFold === q
          ? 0
          : (nameFold !== null && nameFold.startsWith(q)) || (pushFold !== null && pushFold.startsWith(q))
            ? 1
            : contact.name !== null || contact.pushName !== null
              ? 2
              : 3;
      ranked.push({ contact, rank, sortA: nameFold ?? pushFold ?? contact.id, id: contact.id });
    }
    ranked.sort((a, b) => a.rank - b.rank || compareStrings(a.sortA, b.sortA) || compareStrings(a.id, b.id));
    return ranked.slice(0, max).map((item) => item.contact);
  }

  listMessages(query: ListMessagesQuery): Page<Message> {
    const limit = clampLimit(query.limit, MAX_PAGE_SIZE);
    if (!isNonEmptyString(query.chatId)) throw new StoreError('invalid_argument', 'chatId is required');
    const { before, after } = parseTimeBounds(query.before, query.after);
    let cursor: { ts: number; id: string } | undefined;
    if (query.cursor) {
      const c = decodeCursor(query.cursor, 'm');
      cursor = { ts: cursorIntSafe(c, 0), id: cursorStringSafe(c, 1) };
    }
    const chatIdx = this.protection.indexId('chat', query.chatId);
    const rows = this.stmt('SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages WHERE chat_idx = ?').all(
      chatIdx,
    ) as unknown as MessageRow[];
    const records: Array<{ message: Message; ts: number; id: string }> = [];
    for (const row of rows) {
      if (before !== undefined && row.ts >= before) continue;
      if (after !== undefined && row.ts <= after) continue;
      const rec = this.decodeMessageRow(row);
      if (cursor && !(rec.ts < cursor.ts || (rec.ts === cursor.ts && rec.id < cursor.id))) continue;
      records.push({ message: toMessage(rec), ts: rec.ts, id: rec.id });
    }
    records.sort((a, b) => b.ts - a.ts || compareStrings(b.id, a.id));
    const last = records.length > limit ? records[limit - 1] : undefined;
    return {
      items: records.slice(0, limit).map((r) => r.message),
      nextCursor: last ? encodeCursor('m', [last.ts, last.id]) : null,
    };
  }

  searchMessages(query: SearchMessagesQuery): Page<{ message: Message; snippet: string }> {
    const limit = clampLimit(query.limit, MAX_PAGE_SIZE);
    const items = parseSearchQuery(typeof query.query === 'string' ? query.query : '');
    if (!items) {
      if (query.cursor) decodeCursor(query.cursor, 's');
      return { items: [], nextCursor: null };
    }
    const { before, after } = parseTimeBounds(query.before, query.after);
    let cursor: { ts: number; chatId: string; id: string } | undefined;
    if (query.cursor) {
      const c = decodeCursor(query.cursor, 's');
      cursor = { ts: cursorIntSafe(c, 0), chatId: cursorStringSafe(c, 1), id: cursorStringSafe(c, 2) };
    }
    const exactTokens = exactQueryTokens(items);
    let rows: MessageRow[];
    if (exactTokens && exactTokens.length > 0 && exactTokens.length <= 100) {
      const hashes = [...new Set(exactTokens.map((token) => this.protection.tokenHash(token)))];
      const placeholders = hashes.map(() => '?').join(', ');
      const sql =
        `SELECT m.pk, m.chat_idx, m.id_idx, m.ts, m.payload, m.raw FROM messages m ` +
        `JOIN (SELECT pk FROM message_tokens WHERE token_hash IN (${placeholders}) GROUP BY pk HAVING COUNT(DISTINCT token_hash) = ?) t ` +
        `ON t.pk = m.pk`;
      rows = this.stmt(sql).all(...hashes, hashes.length) as unknown as MessageRow[];
    } else {
      rows = this.stmt('SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages').all() as unknown as MessageRow[];
    }
    const matched: Array<{ rec: MessageRecord; message: Message }> = [];
    for (const row of rows) {
      if (before !== undefined && row.ts >= before) continue;
      if (after !== undefined && row.ts <= after) continue;
      if (query.chatId !== undefined) {
        if (row.chat_idx !== this.protection.indexId('chat', query.chatId)) continue;
      }
      const rec = this.decodeMessageRow(row);
      if (query.chatId === undefined && rec.chatId === STATUS_BROADCAST_JID) continue;
      if (query.senderId !== undefined && rec.senderId !== query.senderId) continue;
      const hasMedia = rec.media !== null;
      if (query.hasMedia === true && !hasMedia) continue;
      if (query.hasMedia === false && hasMedia) continue;
      if (cursor) {
        const beforeCursor =
          rec.ts < cursor.ts ||
          (rec.ts === cursor.ts &&
            (rec.chatId < cursor.chatId || (rec.chatId === cursor.chatId && rec.id < cursor.id)));
        if (!beforeCursor) continue;
      }
      if (rec.text === null) continue;
      if (!messageMatchesItems(foldedTokens(rec.text), items)) continue;
      matched.push({ rec, message: toMessage(rec) });
    }
    matched.sort(
      (a, b) =>
        b.rec.ts - a.rec.ts ||
        compareStrings(b.rec.chatId, a.rec.chatId) ||
        compareStrings(b.rec.id, a.rec.id),
    );
    const last = matched.length > limit ? matched[limit - 1] : undefined;
    return {
      items: matched.slice(0, limit).map(({ rec, message }) => ({
        message,
        snippet: buildSnippet(rec.text ?? '', items),
      })),
      nextCursor: last ? encodeCursor('s', [last.rec.ts, last.rec.chatId, last.rec.id]) : null,
    };
  }

  getMessage(ref: MessageRef): StoredMessage | null {
    if (!ref || !isNonEmptyString(ref.chatId) || !isNonEmptyString(ref.messageId)) return null;
    const chatIdx = this.protection.indexId('chat', ref.chatId);
    const idIdx = this.protection.indexId('message', ref.messageId);
    const row = this.stmt('SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages WHERE chat_idx = ? AND id_idx = ?').get(
      chatIdx,
      idIdx,
    ) as MessageRow | undefined;
    if (!row) return null;
    const rec = this.decodeMessageRow(row);
    let raw: string | null = null;
    if (row.raw !== null && row.raw !== undefined) {
      raw = this.protection.openStoreString(messageAad(row.chat_idx, row.id_idx, 'raw'), row.raw, 'Encrypted message payload');
    }
    return { message: toMessage(rec), raw };
  }

  getContext(ref: MessageRef, before: number, after: number): { before: Message[]; after: Message[] } {
    const empty = { before: [], after: [] };
    if (!ref || !isNonEmptyString(ref.chatId) || !isNonEmptyString(ref.messageId)) return empty;
    const chatIdx = this.protection.indexId('chat', ref.chatId);
    const targetIdx = this.protection.indexId('message', ref.messageId);
    const targetRow = this.stmt('SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages WHERE chat_idx = ? AND id_idx = ?').get(
      chatIdx,
      targetIdx,
    ) as MessageRow | undefined;
    if (!targetRow) return empty;
    const target = this.decodeMessageRow(targetRow);
    const nBefore = clampCount(before, MAX_CONTEXT);
    const nAfter = clampCount(after, MAX_CONTEXT);
    const rows = this.stmt('SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages WHERE chat_idx = ?').all(
      chatIdx,
    ) as unknown as MessageRow[];
    const older: Array<{ rec: MessageRecord; message: Message }> = [];
    const newer: Array<{ rec: MessageRecord; message: Message }> = [];
    for (const row of rows) {
      const rec = this.decodeMessageRow(row);
      if (rec.ts < target.ts || (rec.ts === target.ts && rec.id < target.id)) {
        older.push({ rec, message: toMessage(rec) });
      } else if (rec.ts > target.ts || (rec.ts === target.ts && rec.id > target.id)) {
        newer.push({ rec, message: toMessage(rec) });
      }
    }
    older.sort((a, b) => a.rec.ts - b.rec.ts || compareStrings(a.rec.id, b.rec.id));
    newer.sort((a, b) => a.rec.ts - b.rec.ts || compareStrings(a.rec.id, b.rec.id));
    return {
      before: older.slice(Math.max(0, older.length - nBefore)).map((r) => r.message),
      after: newer.slice(0, nAfter).map((r) => r.message),
    };
  }

  // -------------------------------------------------------------- retention

  enforceRetention(options: { vacuum?: boolean; now?: number } = {}): RetentionCleanupResult {
    const now = options.now ?? this.now();
    let deletedExpired = 0;
    let deletedOverCap = 0;
    if (this.retentionMaxAgeMs !== undefined || this.retentionMaxMessages !== undefined) {
      this.transaction(() => {
        if (this.retentionMaxAgeMs !== undefined) {
          const cutoff = now - this.retentionMaxAgeMs;
          this.stmt('DELETE FROM message_tokens WHERE pk IN (SELECT pk FROM messages WHERE ts < ?)').run(cutoff);
          const result = this.stmt('DELETE FROM messages WHERE ts < ?').run(cutoff);
          deletedExpired = Number(result.changes ?? 0);
        }
        if (this.retentionMaxMessages !== undefined) {
          const countRow = this.stmt('SELECT COUNT(*) AS n FROM messages').get() as { n?: SQLOutputValue } | undefined;
          const count = Number(countRow?.n ?? 0);
          const extra = count - this.retentionMaxMessages;
          if (extra > 0) {
            this.stmt(
              'DELETE FROM message_tokens WHERE pk IN (SELECT pk FROM messages ORDER BY ts ASC, pk ASC LIMIT ?)',
            ).run(extra);
            const result = this.stmt(
              'DELETE FROM messages WHERE pk IN (SELECT pk FROM messages ORDER BY ts ASC, pk ASC LIMIT ?)',
            ).run(extra);
            deletedOverCap = Number(result.changes ?? 0);
          }
        }
        this.stmt('DELETE FROM message_tokens WHERE pk NOT IN (SELECT pk FROM messages)').run();
      });
    }
    const deletedTotal = deletedExpired + deletedOverCap;
    let vacuumed = false;
    if (deletedTotal > 0 && options.vacuum) {
      this.conn.exec('VACUUM');
      this.checkpoint();
      vacuumed = true;
    }
    return { deletedExpired, deletedOverCap, deletedTotal, vacuumed };
  }

  private maybeEnforceRetention(): void {
    if (this.retentionMaxAgeMs === undefined && this.retentionMaxMessages === undefined) return;
    this.enforceRetention({ vacuum: false });
  }

  // ------------------------------------------------------------ integrity

  /** Decrypt every stored value; throws a clear DataProtectionError on tamper/wrong key. */
  verifyIntegrity(): { chats: number; contacts: number; messages: number } {
    let chats = 0;
    let contacts = 0;
    let messages = 0;
    for (const row of this.stmt('SELECT id_idx, blob FROM chats').all() as unknown as ChatRow[]) {
      parseJsonRecord(this.protection.openStoreString(chatAad(row.id_idx), row.blob, 'Encrypted chat data'));
      chats += 1;
    }
    for (const row of this.stmt('SELECT id_idx, blob FROM contacts').all() as unknown as ChatRow[]) {
      parseJsonRecord(this.protection.openStoreString(contactAad(row.id_idx), row.blob, 'Encrypted contact data'));
      contacts += 1;
    }
    for (const row of this.stmt('SELECT pk, chat_idx, id_idx, ts, payload, raw FROM messages').all() as unknown as MessageRow[]) {
      parseJsonRecord(this.protection.openStoreString(messageAad(row.chat_idx, row.id_idx, 'payload'), row.payload, 'Encrypted message data'));
      if (row.raw !== null && row.raw !== undefined) {
        this.protection.openStore(messageAad(row.chat_idx, row.id_idx, 'raw'), row.raw, 'Encrypted message payload');
      }
      messages += 1;
    }
    return { chats, contacts, messages };
  }

  /** Legacy plaintext store verification is done by the migration reader. */
  // -------------------------------------------------------------- plumbing

  private initialize(): void {
    const tables = (this.stmt("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{
      name?: SQLOutputValue;
    }>).map((row) => String(row.name));
    const hasMeta = tables.includes('enc_meta');
    if (!hasMeta && tables.length > 0) {
      throw new DataProtectionError(
        'corrupt_store',
        'The message store is not in the encrypted format (found legacy plaintext tables); run the migration before opening it',
      );
    }
    if (!hasMeta) {
      this.transaction(() => {
        this.conn.exec(SCHEMA_SQL);
        this.stmt('INSERT INTO enc_meta (key, value) VALUES (?, ?)').run('format', ENCRYPTED_STORE_FORMAT);
        this.stmt('INSERT INTO enc_meta (key, value) VALUES (?, ?)').run('format_version', String(ENCRYPTED_STORE_VERSION));
        this.stmt('INSERT INTO enc_meta (key, value) VALUES (?, ?)').run('created_at', new Date().toISOString());
        const sentinel = this.protection.sealStoreString(META_SENTINEL_AAD, sentinelValue(this.protection.userId));
        this.stmt('INSERT INTO enc_meta (key, value) VALUES (?, ?)').run('sentinel', sentinel);
      });
      return;
    }
    const meta = new Map<string, string>();
    for (const row of this.stmt('SELECT key, value FROM enc_meta').all() as Array<{ key?: SQLOutputValue; value?: SQLOutputValue }>) {
      meta.set(String(row.key), String(row.value));
    }
    const format = meta.get('format');
    if (format !== ENCRYPTED_STORE_FORMAT) {
      throw new DataProtectionError('corrupt_store', 'The message store metadata is missing or has an unsupported format');
    }
    const version = Number(meta.get('format_version'));
    if (!Number.isInteger(version) || version > ENCRYPTED_STORE_VERSION) {
      throw new DataProtectionError(
        'unsupported_version',
        `Message store format version ${String(meta.get('format_version'))} is newer than this build supports (${ENCRYPTED_STORE_VERSION})`,
      );
    }
    if (version < 1) {
      throw new DataProtectionError('corrupt_store', 'The message store metadata is corrupt');
    }
    const required = ['chats', 'contacts', 'messages', 'message_tokens'];
    for (const name of required) {
      if (!tables.includes(name)) throw new DataProtectionError('corrupt_store', 'The encrypted message store is incomplete');
    }
    const sentinel = meta.get('sentinel');
    if (!sentinel) throw new DataProtectionError('corrupt_store', 'The encrypted message store is missing its key check');
    const decoded = this.protection.openStoreString(META_SENTINEL_AAD, sentinel, `Encrypted message store for ${this.protection.userId}`);
    if (!safeEqual(decoded, sentinelValue(this.protection.userId))) {
      throw new DataProtectionError('corrupt_store', `The encrypted message store for ${this.protection.userId} failed its key check`);
    }
  }

  private get conn(): DatabaseSync {
    if (!this.db) throw new StoreError('closed', 'Message store is closed');
    return this.db;
  }

  private stmt(sql: string): StatementSync {
    const db = this.conn;
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  private transaction(work: () => void): void {
    const db = this.conn;
    if (db.isTransaction) {
      work();
      return;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      work();
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  private setTokens(pk: number, text: string | null): void {
    this.stmt('DELETE FROM message_tokens WHERE pk = ?').run(pk);
    if (text === null) return;
    const hashes = uniqueFoldedTokens(text);
    if (hashes.length === 0) return;
    const insert = this.stmt('INSERT OR IGNORE INTO message_tokens (pk, token_hash) VALUES (?, ?)');
    for (const token of hashes) insert.run(pk, this.protection.tokenHash(token));
  }

  private deleteMessagePk(pk: number): void {
    this.stmt('DELETE FROM message_tokens WHERE pk = ?').run(pk);
    this.stmt('DELETE FROM messages WHERE pk = ?').run(pk);
  }

  private decodeMessageRow(row: MessageRow): MessageRecord {
    const json = this.protection.openStoreString(
      messageAad(row.chat_idx, row.id_idx, 'payload'),
      row.payload,
      'Encrypted message data',
    );
    const parsed = parseJsonRecord(json) as unknown as MessageRecord;
    if (!isRecord(parsed) || typeof parsed.chatId !== 'string' || typeof parsed.id !== 'string') {
      throw new DataProtectionError('corrupt_data', 'Encrypted message data is malformed');
    }
    return parsed;
  }

  private getChatRecord(id: string): ChatRecord | undefined {
    const idIdx = this.protection.indexId('chat', id);
    const row = this.stmt('SELECT id_idx, blob FROM chats WHERE id_idx = ?').get(idIdx) as ChatRow | undefined;
    if (!row) return undefined;
    return parseJsonRecord(this.protection.openStoreString(chatAad(row.id_idx), row.blob, 'Encrypted chat data')) as unknown as ChatRecord;
  }

  private putChatRecord(rec: ChatRecord): void {
    const idIdx = this.protection.indexId('chat', rec.id);
    const blob = this.protection.sealStoreString(chatAad(idIdx), JSON.stringify(rec));
    this.stmt('INSERT INTO chats (id_idx, blob) VALUES (?, ?) ON CONFLICT(id_idx) DO UPDATE SET blob = excluded.blob').run(idIdx, blob);
  }

  private deleteChatRecord(id: string): void {
    this.stmt('DELETE FROM chats WHERE id_idx = ?').run(this.protection.indexId('chat', id));
  }

  private allChatRecords(): ChatRecord[] {
    const rows = this.stmt('SELECT id_idx, blob FROM chats').all() as unknown as ChatRow[];
    return rows.map((row) => parseJsonRecord(this.protection.openStoreString(chatAad(row.id_idx), row.blob, 'Encrypted chat data')) as unknown as ChatRecord);
  }

  private getContactRecord(id: string): Contact | undefined {
    const idIdx = this.protection.indexId('contact', id);
    const row = this.stmt('SELECT id_idx, blob FROM contacts WHERE id_idx = ?').get(idIdx) as ChatRow | undefined;
    if (!row) return undefined;
    return parseJsonRecord(this.protection.openStoreString(contactAad(row.id_idx), row.blob, 'Encrypted contact data')) as unknown as Contact;
  }

  private putContactRecord(contact: Contact): void {
    const idIdx = this.protection.indexId('contact', contact.id);
    const blob = this.protection.sealStoreString(contactAad(idIdx), JSON.stringify(contact));
    this.stmt('INSERT INTO contacts (id_idx, blob) VALUES (?, ?) ON CONFLICT(id_idx) DO UPDATE SET blob = excluded.blob').run(idIdx, blob);
  }

  private deleteContactRecord(id: string): void {
    this.stmt('DELETE FROM contacts WHERE id_idx = ?').run(this.protection.indexId('contact', id));
  }

  private allContactRecords(): Contact[] {
    const rows = this.stmt('SELECT id_idx, blob FROM contacts').all() as unknown as ChatRow[];
    return rows.map((row) => parseJsonRecord(this.protection.openStoreString(contactAad(row.id_idx), row.blob, 'Encrypted contact data')) as unknown as Contact);
  }
}

// ------------------------------------------------------------------ helpers

function parseJsonRecord(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw new DataProtectionError('corrupt_data', 'Encrypted data could not be parsed');
  }
}

function recordFromNormalized(m: NormalizedMessage): MessageRecord {
  return {
    chatId: m.chatId,
    id: m.id,
    senderId: m.senderId,
    senderName: m.senderName,
    fromMe: m.fromMe,
    ts: m.ts,
    kind: MESSAGE_KINDS.has(m.kind) ? m.kind : 'unknown',
    text: m.text,
    media: parseMedia(m.mediaJson),
    quotedMessageId: m.quotedId,
    status: m.status,
    editedAt: m.editedAt,
    deleted: m.deleted,
  };
}

function toMessage(rec: MessageRecord): Message {
  return {
    id: rec.id,
    chatId: rec.chatId,
    senderId: rec.senderId,
    senderName: rec.senderName,
    fromMe: rec.fromMe,
    timestamp: toIso(rec.ts),
    kind: MESSAGE_KINDS.has(rec.kind) ? rec.kind : 'unknown',
    text: rec.text,
    media: rec.media,
    quotedMessageId: rec.quotedMessageId,
    status: rec.status,
    editedAt: rec.editedAt === null ? null : toIso(rec.editedAt),
    deleted: rec.deleted,
  };
}

function parseTimeBounds(before: string | undefined, after: string | undefined): { before?: number; after?: number } {
  const out: { before?: number; after?: number } = {};
  if (before !== undefined) {
    const ms = parseTimestamp(before);
    if (ms === null) throw new StoreError('invalid_argument', `before is not a valid timestamp: ${before}`);
    out.before = ms;
  }
  if (after !== undefined) {
    const ms = parseTimestamp(after);
    if (ms === null) throw new StoreError('invalid_argument', `after is not a valid timestamp: ${after}`);
    out.after = ms;
  }
  return out;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface ChatSortKey {
  pinned: number;
  lastAt: number | null;
  id: string;
}

function compareChatKeys(a: ChatSortKey, b: ChatSortKey): number {
  if (a.pinned !== b.pinned) return b.pinned - a.pinned;
  if (a.lastAt === null && b.lastAt !== null) return 1;
  if (a.lastAt !== null && b.lastAt === null) return -1;
  if (a.lastAt !== null && b.lastAt !== null && a.lastAt !== b.lastAt) return b.lastAt - a.lastAt;
  return compareStrings(a.id, b.id);
}

function compareChats(
  a: { chat: Chat; pinned: number; lastAt: number | null; id: string },
  b: { chat: Chat; pinned: number; lastAt: number | null; id: string },
): number {
  return compareChatKeys(a, b);
}

function cursorIntSafe(values: unknown[], index: number): number {
  const value = values[index];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new StoreError('invalid_cursor', 'Cursor is malformed');
  return value;
}

function cursorNullableIntSafe(values: unknown[], index: number): number | null {
  return values[index] === null ? null : cursorIntSafe(values, index);
}

function cursorStringSafe(values: unknown[], index: number): string {
  const value = values[index];
  if (typeof value !== 'string') throw new StoreError('invalid_cursor', 'Cursor is malformed');
  return value;
}

// Keep unused imports referenced for type compatibility with callers that
// inspect message fields (asInt etc. are shared sqlite helpers).
void asInt;
void maxNullable;
