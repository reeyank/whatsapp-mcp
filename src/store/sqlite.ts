import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue, type SQLOutputValue, type StatementSync } from 'node:sqlite';
import type {
  Chat,
  ChatKind,
  Contact,
  DeliveryStatus,
  MediaInfo,
  MediaKind,
  Message,
  MessageKind,
  MessageRef,
} from '../contract/models.js';
import type {
  ListChatsQuery,
  ListMessagesQuery,
  MessageStore,
  Page,
  SearchMessagesQuery,
  StoredMessage,
} from '../contract/store.js';
import type { TransportEvent, TransportMessage } from '../transport/types.js';

/** Highest schema version this build knows how to create or read. */
export const SQLITE_SCHEMA_VERSION = 1;

/** Hard ceilings applied on top of whatever limits callers pass. */
export const MAX_PAGE_SIZE = 500;
export const MAX_CONTEXT = 200;

/** Markers wrapped around matched terms in search snippets. */
export const SNIPPET_OPEN = '**';
export const SNIPPET_CLOSE = '**';
export const SNIPPET_ELLIPSIS = '…';
const SNIPPET_TOKENS = 16;

export type StoreErrorCode = 'invalid_cursor' | 'invalid_argument' | 'unsupported_schema' | 'closed';

export class StoreError extends Error {
  override name = 'StoreError';
  constructor(
    readonly code: StoreErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface SqliteMessageStoreOptions {
  /** SQLite busy timeout in milliseconds for file databases. Default 5000. */
  busyTimeoutMs?: number;
}

type Row = Record<string, SQLOutputValue>;

export const CHAT_KINDS: ReadonlySet<string> = new Set<ChatKind>(['direct', 'group', 'broadcast', 'newsletter']);
export const MESSAGE_KINDS: ReadonlySet<string> = new Set<MessageKind>([
  'text',
  'image',
  'video',
  'audio',
  'voice',
  'document',
  'sticker',
  'location',
  'contact',
  'reaction',
  'poll',
  'system',
  'unknown',
]);
export const MEDIA_KINDS: ReadonlySet<string> = new Set<MediaKind>(['image', 'video', 'audio', 'voice', 'document', 'sticker']);

/**
 * Delivery statuses only move forward. A late or replayed event (history sync,
 * out-of-order receipts) never downgrades a message. `failed` outranks `sent`
 * (a send can fail after the server accepted it) but loses to any receipt.
 */
export const STATUS_RANK: Record<DeliveryStatus, number> = {
  pending: 0,
  sent: 1,
  failed: 2,
  delivered: 3,
  read: 4,
  played: 5,
};

/**
 * Migrations are append-only. Each runs once inside a transaction and records
 * its version in `schema_version`.
 *
 * Timestamps are stored as INTEGER epoch milliseconds so they order correctly
 * regardless of the offset the ISO string was written with; reads return UTC
 * ISO strings.
 *
 * `messages.pk` is an explicit INTEGER PRIMARY KEY because the FTS5 index is
 * external-content keyed by rowid, and VACUUM may renumber implicit rowids of
 * tables without one. `(chat_id, id)` stays the logical key via UNIQUE.
 */
const MIGRATIONS: ReadonlyArray<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE chats (
        id              TEXT PRIMARY KEY,
        kind            TEXT NOT NULL,
        name            TEXT,
        unread_count    INTEGER NOT NULL DEFAULT 0,
        last_message_at INTEGER,
        archived        INTEGER NOT NULL DEFAULT 0,
        pinned          INTEGER NOT NULL DEFAULT 0,
        muted_until     INTEGER,
        search_key      TEXT NOT NULL
      );
      CREATE INDEX chats_order ON chats (pinned DESC, last_message_at DESC, id);

      CREATE TABLE contacts (
        id          TEXT PRIMARY KEY,
        phone_jid   TEXT,
        lid         TEXT,
        name        TEXT,
        push_name   TEXT,
        is_business INTEGER NOT NULL DEFAULT 0,
        name_fold   TEXT,
        push_fold   TEXT,
        search_key  TEXT NOT NULL,
        digits      TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX contacts_phone_jid ON contacts (phone_jid);
      CREATE INDEX contacts_lid ON contacts (lid);

      CREATE TABLE messages (
        pk          INTEGER PRIMARY KEY,
        chat_id     TEXT NOT NULL,
        id          TEXT NOT NULL,
        sender_id   TEXT NOT NULL,
        sender_name TEXT,
        from_me     INTEGER NOT NULL,
        ts          INTEGER NOT NULL,
        kind        TEXT NOT NULL,
        text        TEXT,
        media_json  TEXT,
        quoted_id   TEXT,
        status      TEXT,
        edited_at   INTEGER,
        deleted     INTEGER NOT NULL DEFAULT 0,
        raw         TEXT,
        UNIQUE (chat_id, id)
      );
      CREATE INDEX messages_chat_ts ON messages (chat_id, ts, id);
      CREATE INDEX messages_ts ON messages (ts, chat_id, id);
      CREATE INDEX messages_sender_ts ON messages (sender_id, ts);

      CREATE VIRTUAL TABLE messages_fts USING fts5 (
        text,
        content = 'messages',
        content_rowid = 'pk',
        tokenize = 'unicode61 remove_diacritics 2'
      );
      CREATE TRIGGER messages_fts_ai AFTER INSERT ON messages WHEN new.text IS NOT NULL BEGIN
        INSERT INTO messages_fts (rowid, text) VALUES (new.pk, new.text);
      END;
      CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages WHEN old.text IS NOT NULL BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, text) VALUES ('delete', old.pk, old.text);
      END;
      CREATE TRIGGER messages_fts_au AFTER UPDATE OF text ON messages BEGIN
        INSERT INTO messages_fts (messages_fts, rowid, text) SELECT 'delete', old.pk, old.text WHERE old.text IS NOT NULL;
        INSERT INTO messages_fts (rowid, text) SELECT new.pk, new.text WHERE new.text IS NOT NULL;
      END;
    `,
  },
];

const MESSAGE_COLUMNS =
  'chat_id, id, sender_id, sender_name, from_me, ts, kind, text, media_json, quoted_id, status, edited_at, deleted';

/**
 * SQLite-backed MessageStore (node:sqlite + FTS5).
 *
 * Writes: `apply(event)` is the only write path. Each event runs in one
 * transaction; malformed items inside an event are skipped, while an
 * unexpected database error rolls the whole event back and is rethrown.
 *
 * Orderings:
 * - listChats: pinned first, then lastMessageAt newest first (nulls last), then id.
 * - listMessages: newest first by (timestamp, id); `before`/`after` are exclusive.
 * - searchMessages: newest first by (timestamp, chatId, id), not by relevance,
 *   so cursors stay stable while new messages arrive.
 * - getContext: both arrays oldest first, target excluded.
 */
export class SqliteMessageStore implements MessageStore {
  readonly path: string;
  private db: DatabaseSync | null;
  private readonly statements = new Map<string, StatementSync>();

  constructor(path: string, options: SqliteMessageStoreOptions = {}) {
    const inMemory = path === ':memory:' || path === '';
    this.path = inMemory ? ':memory:' : resolve(path);
    let created = false;
    if (!inMemory) {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      created = !existsSync(this.path);
    }
    this.db = new DatabaseSync(this.path);
    try {
      if (created) {
        try {
          chmodSync(this.path, 0o600);
        } catch {
          // Best effort: the parent directory is already private.
        }
      }
      this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(options.busyTimeoutMs ?? 5000))}`);
      if (!inMemory) {
        this.db.exec('PRAGMA journal_mode = WAL');
        this.db.exec('PRAGMA synchronous = NORMAL');
      }
      this.migrate();
    } catch (error) {
      this.db.close();
      this.db = null;
      throw error;
    }
  }

  /** Schema version recorded in the database. */
  schemaVersion(): number {
    const row = this.stmt('SELECT MAX(version) AS v FROM schema_version').get();
    return Number(row?.v ?? 0);
  }

  close(): void {
    if (!this.db) return;
    this.statements.clear();
    this.db.close();
    this.db = null;
  }

  // ---------------------------------------------------------------- writes

  apply(event: TransportEvent): void {
    if (!event || typeof event !== 'object') return;
    switch (event.type) {
      case 'messages':
        if (Array.isArray(event.items)) this.transaction(() => event.items.forEach((item) => this.upsertMessage(item)));
        return;
      case 'message_update':
        this.transaction(() => this.updateMessage(event.ref, event.patch));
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

    const existing = this.stmt(
      'SELECT text, media_json, status, edited_at, deleted, raw FROM messages WHERE chat_id = ? AND id = ?',
    ).get(m.chatId, m.id);

    if (!existing) {
      this.stmt(
        `INSERT INTO messages (${MESSAGE_COLUMNS}, raw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        m.chatId,
        m.id,
        m.senderId,
        m.senderName,
        m.fromMe ? 1 : 0,
        m.ts,
        m.kind,
        m.text,
        m.mediaJson,
        m.quotedId,
        m.status,
        m.editedAt,
        m.deleted ? 1 : 0,
        raw,
      );
    } else {
      // Replays (history sync after live, own-send echoes) refresh content but
      // never undo later knowledge: edits, deletions, delivery progress.
      const prevEdited = asInt(existing.edited_at);
      const keepEditedText = prevEdited !== null && (m.editedAt === null || m.editedAt < prevEdited);
      const text = keepEditedText ? asText(existing.text) : m.text;
      const editedAt = maxNullable(prevEdited, m.editedAt);
      this.stmt(
        `UPDATE messages SET sender_id = ?, sender_name = COALESCE(?, sender_name), from_me = ?, ts = ?, kind = ?,
           text = ?, media_json = COALESCE(?, media_json), quoted_id = COALESCE(?, quoted_id), status = ?,
           edited_at = ?, deleted = ?, raw = COALESCE(?, raw)
         WHERE chat_id = ? AND id = ?`,
      ).run(
        m.senderId,
        m.senderName,
        m.fromMe ? 1 : 0,
        m.ts,
        m.kind,
        text,
        m.mediaJson,
        m.quotedId,
        mergeStatus(asStatus(existing.status), m.status),
        editedAt,
        Number(existing.deleted) === 1 || m.deleted ? 1 : 0,
        raw,
        m.chatId,
        m.id,
      );
    }

    this.ensureChat(m.chatId);
    if (m.kind !== 'reaction') {
      this.stmt(
        'UPDATE chats SET last_message_at = ? WHERE id = ? AND (last_message_at IS NULL OR last_message_at < ?)',
      ).run(m.ts, m.chatId, m.ts);
    }
  }

  private updateMessage(ref: MessageRef, patch: unknown): void {
    if (!ref || !isNonEmptyString(ref.chatId) || !isNonEmptyString(ref.messageId) || !isRecord(patch)) return;
    const existing = this.stmt('SELECT status, edited_at FROM messages WHERE chat_id = ? AND id = ?').get(
      ref.chatId,
      ref.messageId,
    );
    if (!existing) return;

    const sets: string[] = [];
    const params: SQLInputValue[] = [];
    if ('status' in patch) {
      const status = asStatus(patch.status);
      if (status) {
        sets.push('status = ?');
        params.push(mergeStatus(asStatus(existing.status), status));
      }
    }
    if ('text' in patch && (patch.text === null || typeof patch.text === 'string')) {
      sets.push('text = ?');
      params.push(stripNul(patch.text));
    }
    if ('editedAt' in patch) {
      if (patch.editedAt === null) {
        sets.push('edited_at = NULL');
      } else {
        const editedAt = parseTimestamp(patch.editedAt);
        if (editedAt !== null) {
          sets.push('edited_at = ?');
          params.push(editedAt);
        }
      }
    }
    if ('deleted' in patch && typeof patch.deleted === 'boolean') {
      sets.push('deleted = ?');
      params.push(patch.deleted ? 1 : 0);
    }
    if (sets.length === 0) return;
    this.stmt(`UPDATE messages SET ${sets.join(', ')} WHERE chat_id = ? AND id = ?`).run(
      ...params,
      ref.chatId,
      ref.messageId,
    );
  }

  private upsertChat(input: Chat): void {
    if (!isRecord(input) || !isNonEmptyString(input.id)) return;
    const id = input.id;
    const kind = CHAT_KINDS.has(input.kind as string) ? input.kind : inferChatKind(id);
    const name = typeof input.name === 'string' ? stripNul(input.name) : null;
    const unread = asCount(input.unreadCount) ?? 0;
    const lastMessageAt = parseTimestamp(input.lastMessageAt);
    const mutedUntil = parseTimestamp(input.mutedUntil);
    this.stmt(
      `INSERT INTO chats (id, kind, name, unread_count, last_message_at, archived, pinned, muted_until, search_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         kind = excluded.kind,
         name = COALESCE(excluded.name, chats.name),
         unread_count = excluded.unread_count,
         last_message_at = CASE
           WHEN chats.last_message_at IS NULL THEN excluded.last_message_at
           WHEN excluded.last_message_at IS NULL THEN chats.last_message_at
           ELSE MAX(chats.last_message_at, excluded.last_message_at) END,
         archived = excluded.archived,
         pinned = excluded.pinned,
         muted_until = excluded.muted_until`,
    ).run(id, kind, name, unread, lastMessageAt, input.archived === true ? 1 : 0, input.pinned === true ? 1 : 0, mutedUntil, '');
    this.refreshChatSearchKey(id);
  }

  private updateChat(chatId: string, patch: unknown): void {
    if (!isNonEmptyString(chatId) || !isRecord(patch)) return;
    this.ensureChat(chatId);
    const sets: string[] = [];
    const params: SQLInputValue[] = [];
    const set = (column: string, value: SQLInputValue) => {
      sets.push(`${column} = ?`);
      params.push(value);
    };
    if ('kind' in patch && CHAT_KINDS.has(patch.kind as string)) set('kind', patch.kind as string);
    // Sparse updates carry null/empty names; a known name is only ever replaced by another name.
    if ('name' in patch && typeof patch.name === 'string' && patch.name.length > 0) set('name', stripNul(patch.name));
    if ('unreadCount' in patch) {
      const unread = asCount(patch.unreadCount);
      if (unread !== null) set('unread_count', unread);
    }
    if ('lastMessageAt' in patch) {
      const value = parseTimestamp(patch.lastMessageAt);
      if (value !== null) {
        sets.push('last_message_at = MAX(COALESCE(last_message_at, ?), ?)');
        params.push(value, value);
      }
    }
    if ('mutedUntil' in patch) {
      if (patch.mutedUntil === null) set('muted_until', null);
      else {
        const value = parseTimestamp(patch.mutedUntil);
        if (value !== null) set('muted_until', value);
      }
    }
    if ('archived' in patch && typeof patch.archived === 'boolean') set('archived', patch.archived ? 1 : 0);
    if ('pinned' in patch && typeof patch.pinned === 'boolean') set('pinned', patch.pinned ? 1 : 0);
    if (sets.length === 0) return;
    this.stmt(`UPDATE chats SET ${sets.join(', ')} WHERE id = ?`).run(...params, chatId);
    this.refreshChatSearchKey(chatId);
  }

  private ensureChat(chatId: string): void {
    this.stmt(
      'INSERT INTO chats (id, kind, name, search_key) VALUES (?, ?, NULL, ?) ON CONFLICT (id) DO NOTHING',
    ).run(chatId, inferChatKind(chatId), fold(chatId));
  }

  private refreshChatSearchKey(chatId: string): void {
    const row = this.stmt('SELECT name FROM chats WHERE id = ?').get(chatId);
    if (!row) return;
    this.stmt('UPDATE chats SET search_key = ? WHERE id = ?').run(fold(`${asText(row.name) ?? ''}\n${chatId}`), chatId);
  }

  private upsertContact(input: Contact): void {
    if (!isRecord(input) || !isNonEmptyString(input.id)) return;
    const str = (value: unknown) => (typeof value === 'string' && value.length > 0 ? stripNul(value) : null);
    // Contact events often carry partial knowledge (a push name without the
    // address-book name, a LID without the phone JID); nulls never erase.
    this.stmt(
      `INSERT INTO contacts (id, phone_jid, lid, name, push_name, is_business, search_key)
       VALUES (?, ?, ?, ?, ?, ?, '')
       ON CONFLICT (id) DO UPDATE SET
         phone_jid = COALESCE(excluded.phone_jid, contacts.phone_jid),
         lid = COALESCE(excluded.lid, contacts.lid),
         name = COALESCE(excluded.name, contacts.name),
         push_name = COALESCE(excluded.push_name, contacts.push_name),
         is_business = excluded.is_business`,
    ).run(input.id, str(input.phoneJid), str(input.lid), str(input.name), str(input.pushName), input.isBusiness === true ? 1 : 0);

    const id = this.mergeContactAliases(input.id);
    this.refreshContactSearch(id);
  }

  /**
   * One person can arrive as a LID-keyed contact first and a phone-keyed one
   * later (Baileys switches to the phone JID once it learns the mapping). Fold
   * every row that shares a LID or phone JID with `id` into one row, keyed by
   * the phone JID when any row has one. Values from `id`'s row (the newest
   * event) win, then the survivor's, then the rest. Messages and the chat kept
   * under the retired LID move to the surviving id. Returns the surviving id.
   */
  private mergeContactAliases(id: string): string {
    const columns = 'id, phone_jid, lid, name, push_name, is_business';
    const self = this.stmt(`SELECT ${columns} FROM contacts WHERE id = ?`).get(id);
    if (!self) return id;
    const lid = asText(self.lid);
    const phone = asText(self.phone_jid);
    if (!lid && !phone) return id;
    const others = this.stmt(
      `SELECT ${columns} FROM contacts WHERE id <> :id AND (
         (:lid IS NOT NULL AND (id = :lid OR lid = :lid)) OR (:phone IS NOT NULL AND (id = :phone OR phone_jid = :phone)))`,
    ).all({ id, lid, phone });
    if (others.length === 0) {
      if (lid && isPhoneJid(id)) this.moveIdentity(lid, id);
      return id;
    }

    const rows = [self, ...others];
    const survivorRow = rows.find((row) => isPhoneJid(String(row.id))) ?? self;
    const survivor = String(survivorRow.id);
    const ordered = [self, ...(survivorRow === self ? [] : [survivorRow]), ...others.filter((row) => row !== survivorRow)];
    const pick = (column: string) => {
      for (const row of ordered) {
        const value = asText(row[column]);
        if (value !== null) return value;
      }
      return null;
    };
    const merged = {
      phone: pick('phone_jid') ?? (isPhoneJid(survivor) ? survivor : null),
      lid: pick('lid'),
      name: pick('name'),
      pushName: pick('push_name'),
      isBusiness: Number(self.is_business) === 1 ? 1 : 0,
    };
    for (const row of rows) {
      const rowId = String(row.id);
      if (rowId === survivor) continue;
      this.stmt('DELETE FROM contacts WHERE id = ?').run(rowId);
      this.moveIdentity(rowId, survivor);
    }
    this.stmt('UPDATE contacts SET phone_jid = ?, lid = ?, name = ?, push_name = ?, is_business = ? WHERE id = ?').run(
      merged.phone,
      merged.lid,
      merged.name,
      merged.pushName,
      merged.isBusiness,
      survivor,
    );
    if (merged.lid && merged.lid !== survivor) this.moveIdentity(merged.lid, survivor);
    return survivor;
  }

  /** Re-key a direct chat and its messages (and authored messages elsewhere) from one JID to another. */
  private moveIdentity(from: string, to: string): void {
    if (from === to || !isUserJidLike(from)) return;
    this.stmt('UPDATE OR IGNORE messages SET chat_id = ? WHERE chat_id = ?').run(to, from);
    this.stmt('DELETE FROM messages WHERE chat_id = ?').run(from);
    this.stmt('UPDATE messages SET sender_id = ? WHERE sender_id = ?').run(to, from);
    const old = this.stmt('SELECT name, unread_count, last_message_at, archived, pinned, muted_until FROM chats WHERE id = ?').get(from);
    if (!old) return;
    const exists = this.stmt('SELECT 1 AS x FROM chats WHERE id = ?').get(to);
    if (!exists) {
      this.stmt('UPDATE chats SET id = ? WHERE id = ?').run(to, from);
    } else {
      this.stmt(
        `UPDATE chats SET
           name = COALESCE(name, ?),
           unread_count = MAX(unread_count, ?),
           last_message_at = CASE WHEN last_message_at IS NULL THEN ? WHEN ? IS NULL THEN last_message_at
                                  ELSE MAX(last_message_at, ?) END,
           muted_until = COALESCE(muted_until, ?)
         WHERE id = ?`,
      ).run(
        asText(old.name),
        Number(old.unread_count) || 0,
        asInt(old.last_message_at),
        asInt(old.last_message_at),
        asInt(old.last_message_at),
        asInt(old.muted_until),
        to,
      );
      this.stmt('DELETE FROM chats WHERE id = ?').run(from);
    }
    this.refreshChatSearchKey(to);
  }

  private refreshContactSearch(id: string): void {
    const row = this.stmt('SELECT id, phone_jid, lid, name, push_name FROM contacts WHERE id = ?').get(id);
    if (!row) return;
    const name = asText(row.name);
    const pushName = asText(row.push_name);
    const phoneJid = asText(row.phone_jid);
    const lid = asText(row.lid);
    const phoneSource = phoneJid ?? (isPhoneJid(id) ? id : null);
    this.stmt('UPDATE contacts SET name_fold = ?, push_fold = ?, search_key = ?, digits = ? WHERE id = ?').run(
      name === null ? null : fold(name),
      pushName === null ? null : fold(pushName),
      fold([name, pushName, id, phoneJid, lid].filter((part) => part !== null).join('\n')),
      phoneSource ? jidUser(phoneSource).replace(/\D/g, '') : '',
      id,
    );
  }

  // ----------------------------------------------------------------- reads

  listChats(query: ListChatsQuery): Page<Chat> {
    const limit = clampLimit(query.limit, MAX_PAGE_SIZE);
    const where: string[] = [];
    const params: SQLInputValue[] = [];
    const text = typeof query.query === 'string' ? fold(query.query.trim()) : '';
    if (text) {
      where.push('(instr(c.search_key, ?) > 0 OR instr(COALESCE(ct.search_key, \'\'), ?) > 0)');
      params.push(text, text);
    }
    if (query.kind !== undefined) {
      if (!CHAT_KINDS.has(query.kind)) throw new StoreError('invalid_argument', `Unknown chat kind: ${String(query.kind)}`);
      where.push('c.kind = ?');
      params.push(query.kind);
    }
    if (query.kind !== 'broadcast') {
      where.push('c.id <> ?');
      params.push(STATUS_BROADCAST_JID);
    }
    if (query.unreadOnly) where.push('c.unread_count > 0');
    if (!query.includeArchived) where.push('c.archived = 0');
    if (query.cursor) {
      const cur = decodeCursor(query.cursor, 'c');
      const pinned = cursorInt(cur, 0);
      const lastAt = cursorNullableInt(cur, 1);
      const id = cursorString(cur, 2);
      where.push(
        lastAt === null
          ? '(c.pinned < ? OR (c.pinned = ? AND c.last_message_at IS NULL AND c.id > ?))'
          : '(c.pinned < ? OR (c.pinned = ? AND (c.last_message_at < ? OR c.last_message_at IS NULL OR (c.last_message_at = ? AND c.id > ?))))',
      );
      params.push(...(lastAt === null ? [pinned, pinned, id] : [pinned, pinned, lastAt, lastAt, id]));
    }
    // Direct chats often have no name of their own; fall back to the contact's saved or push name.
    const sql =
      'SELECT c.id, c.kind, COALESCE(c.name, ct.name, ct.push_name) AS name, c.unread_count, c.last_message_at, ' +
      'c.archived, c.pinned, c.muted_until FROM chats c LEFT JOIN contacts ct ON ct.id = c.id' +
      (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
      ' ORDER BY c.pinned DESC, c.last_message_at IS NULL, c.last_message_at DESC, c.id ASC LIMIT ?';
    const rows = this.stmt(sql).all(...params, limit + 1);
    const items = rows.slice(0, limit).map(rowToChat);
    const last = rows.length > limit ? rows[limit - 1] : undefined;
    return {
      items,
      nextCursor: last ? encodeCursor('c', [Number(last.pinned), asInt(last.last_message_at), String(last.id)]) : null,
    };
  }

  searchContacts(query: string, limit: number): Contact[] {
    const max = clampLimit(limit, MAX_PAGE_SIZE);
    const q = typeof query === 'string' ? fold(query.trim()) : '';
    if (!q) return [];
    const digits = /^[\d\s+\-().]+$/.test(q) ? q.replace(/\D/g, '') : '';
    return this.stmt(
      `SELECT id, phone_jid, lid, name, push_name, is_business FROM contacts
       WHERE instr(search_key, :q) > 0 OR (:digits <> '' AND instr(digits, :digits) > 0)
       ORDER BY CASE
           WHEN name_fold = :q OR push_fold = :q THEN 0
           WHEN substr(name_fold, 1, length(:q)) = :q OR substr(push_fold, 1, length(:q)) = :q THEN 1
           WHEN name IS NOT NULL OR push_name IS NOT NULL THEN 2
           ELSE 3 END,
         COALESCE(name_fold, push_fold, id), id
       LIMIT :limit`,
    )
      .all({ q, digits: digits.length >= 3 ? digits : '', limit: max })
      .map(rowToContact);
  }

  listMessages(query: ListMessagesQuery): Page<Message> {
    const limit = clampLimit(query.limit, MAX_PAGE_SIZE);
    if (!isNonEmptyString(query.chatId)) throw new StoreError('invalid_argument', 'chatId is required');
    const where = ['chat_id = ?'];
    const params: SQLInputValue[] = [query.chatId];
    addTimeBounds(where, params, query.before, query.after);
    if (query.cursor) {
      const c = decodeCursor(query.cursor, 'm');
      const ts = cursorInt(c, 0);
      const id = cursorString(c, 1);
      where.push('(ts < ? OR (ts = ? AND id < ?))');
      params.push(ts, ts, id);
    }
    const rows = this.stmt(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE ${where.join(' AND ')} ORDER BY ts DESC, id DESC LIMIT ?`,
    ).all(...params, limit + 1);
    const last = rows.length > limit ? rows[limit - 1] : undefined;
    return {
      items: rows.slice(0, limit).map(rowToMessage),
      nextCursor: last ? encodeCursor('m', [Number(last.ts), String(last.id)]) : null,
    };
  }

  searchMessages(query: SearchMessagesQuery): Page<{ message: Message; snippet: string }> {
    const limit = clampLimit(query.limit, MAX_PAGE_SIZE);
    const match = buildFtsQuery(typeof query.query === 'string' ? query.query : '');
    if (!match) {
      if (query.cursor) decodeCursor(query.cursor, 's');
      return { items: [], nextCursor: null };
    }
    const where = ['messages_fts MATCH ?'];
    const params: SQLInputValue[] = [match];
    if (query.chatId !== undefined) {
      where.push('m.chat_id = ?');
      params.push(query.chatId);
    } else {
      where.push('m.chat_id <> ?');
      params.push(STATUS_BROADCAST_JID);
    }
    if (query.senderId !== undefined) {
      where.push('m.sender_id = ?');
      params.push(query.senderId);
    }
    addTimeBounds(where, params, query.before, query.after, 'm.');
    if (query.hasMedia === true) where.push('m.media_json IS NOT NULL');
    if (query.hasMedia === false) where.push('m.media_json IS NULL');
    if (query.cursor) {
      const c = decodeCursor(query.cursor, 's');
      const ts = cursorInt(c, 0);
      const chatId = cursorString(c, 1);
      const id = cursorString(c, 2);
      where.push('(m.ts < ? OR (m.ts = ? AND (m.chat_id < ? OR (m.chat_id = ? AND m.id < ?))))');
      params.push(ts, ts, chatId, chatId, id);
    }
    const columns = MESSAGE_COLUMNS.split(', ')
      .map((column) => `m.${column}`)
      .join(', ');
    const sql =
      `SELECT ${columns}, snippet(messages_fts, 0, ?, ?, ?, ${SNIPPET_TOKENS}) AS snippet ` +
      `FROM messages_fts JOIN messages m ON m.pk = messages_fts.rowid ` +
      `WHERE ${where.join(' AND ')} ORDER BY m.ts DESC, m.chat_id DESC, m.id DESC LIMIT ?`;
    let rows: Row[];
    try {
      rows = this.stmt(sql).all(SNIPPET_OPEN, SNIPPET_CLOSE, SNIPPET_ELLIPSIS, ...params, limit + 1);
    } catch (error) {
      if (error instanceof Error && /fts5|syntax/i.test(error.message)) {
        throw new StoreError('invalid_argument', `Search query could not be parsed: ${error.message}`);
      }
      throw error;
    }
    const last = rows.length > limit ? rows[limit - 1] : undefined;
    return {
      items: rows.slice(0, limit).map((row) => ({ message: rowToMessage(row), snippet: asText(row.snippet) ?? '' })),
      nextCursor: last ? encodeCursor('s', [Number(last.ts), String(last.chat_id), String(last.id)]) : null,
    };
  }

  getMessage(ref: MessageRef): StoredMessage | null {
    if (!ref || !isNonEmptyString(ref.chatId) || !isNonEmptyString(ref.messageId)) return null;
    const row = this.stmt(`SELECT ${MESSAGE_COLUMNS}, raw FROM messages WHERE chat_id = ? AND id = ?`).get(
      ref.chatId,
      ref.messageId,
    );
    return row ? { message: rowToMessage(row), raw: asText(row.raw) } : null;
  }

  getContext(ref: MessageRef, before: number, after: number): { before: Message[]; after: Message[] } {
    const empty = { before: [], after: [] };
    if (!ref || !isNonEmptyString(ref.chatId) || !isNonEmptyString(ref.messageId)) return empty;
    const target = this.stmt('SELECT ts, id FROM messages WHERE chat_id = ? AND id = ?').get(ref.chatId, ref.messageId);
    if (!target) return empty;
    const nBefore = clampCount(before, MAX_CONTEXT);
    const nAfter = clampCount(after, MAX_CONTEXT);
    const ts = Number(target.ts);
    const id = String(target.id);
    const older =
      nBefore === 0
        ? []
        : this.stmt(
            `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE chat_id = ? AND (ts < ? OR (ts = ? AND id < ?))
             ORDER BY ts DESC, id DESC LIMIT ?`,
          )
            .all(ref.chatId, ts, ts, id, nBefore)
            .reverse();
    const newer =
      nAfter === 0
        ? []
        : this.stmt(
            `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE chat_id = ? AND (ts > ? OR (ts = ? AND id > ?))
             ORDER BY ts ASC, id ASC LIMIT ?`,
          ).all(ref.chatId, ts, ts, id, nAfter);
    return { before: older.map(rowToMessage), after: newer.map(rowToMessage) };
  }

  // -------------------------------------------------------------- plumbing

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

  private migrate(): void {
    const db = this.conn;
    db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const current = this.schemaVersion();
    if (current > SQLITE_SCHEMA_VERSION) {
      throw new StoreError(
        'unsupported_schema',
        `Database schema version ${current} is newer than this build supports (${SQLITE_SCHEMA_VERSION})`,
      );
    }
    for (const migration of MIGRATIONS) {
      if (migration.version <= current) continue;
      this.transaction(() => {
        db.exec(migration.sql);
        this.stmt('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(
          migration.version,
          new Date().toISOString(),
        );
      });
    }
  }
}

// ------------------------------------------------------------------ helpers

export interface NormalizedMessage {
  chatId: string;
  id: string;
  senderId: string;
  senderName: string | null;
  fromMe: boolean;
  ts: number;
  kind: MessageKind;
  text: string | null;
  mediaJson: string | null;
  quotedId: string | null;
  status: DeliveryStatus | null;
  editedAt: number | null;
  deleted: boolean;
}

export function normalizeMessage(input: unknown): NormalizedMessage | null {
  if (!isRecord(input)) return null;
  if (!isNonEmptyString(input.id) || !isNonEmptyString(input.chatId) || !isNonEmptyString(input.senderId)) return null;
  const ts = parseTimestamp(input.timestamp);
  if (ts === null) return null;
  const media = normalizeMedia(input.media);
  return {
    chatId: input.chatId,
    id: input.id,
    senderId: input.senderId,
    senderName: typeof input.senderName === 'string' ? stripNul(input.senderName) : null,
    fromMe: input.fromMe === true,
    ts,
    kind: MESSAGE_KINDS.has(input.kind as string) ? (input.kind as MessageKind) : 'unknown',
    text: typeof input.text === 'string' ? stripNul(input.text) : null,
    mediaJson: media ? JSON.stringify(media) : null,
    quotedId: isNonEmptyString(input.quotedMessageId) ? input.quotedMessageId : null,
    status: asStatus(input.status),
    editedAt: parseTimestamp(input.editedAt),
    deleted: input.deleted === true,
  };
}

export function normalizeMedia(input: unknown): MediaInfo | null {
  if (!isRecord(input) || !MEDIA_KINDS.has(input.kind as string)) return null;
  const nonNegInt = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  const posInt = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
  return {
    kind: input.kind as MediaKind,
    mimeType: isNonEmptyString(input.mimeType) ? input.mimeType : 'application/octet-stream',
    fileName: typeof input.fileName === 'string' ? input.fileName : null,
    sizeBytes: nonNegInt(input.sizeBytes),
    sha256: typeof input.sha256 === 'string' ? input.sha256 : null,
    durationSeconds:
      typeof input.durationSeconds === 'number' && Number.isFinite(input.durationSeconds) && input.durationSeconds >= 0
        ? input.durationSeconds
        : null,
    width: posInt(input.width),
    height: posInt(input.height),
    downloadable: typeof input.downloadable === 'boolean' ? input.downloadable : true,
  };
}

export function parseMedia(json: string | null): MediaInfo | null {
  if (json === null) return null;
  try {
    return normalizeMedia(JSON.parse(json));
  } catch {
    return null;
  }
}

function rowToMessage(row: Row): Message {
  return {
    id: String(row.id),
    chatId: String(row.chat_id),
    senderId: String(row.sender_id),
    senderName: asText(row.sender_name),
    fromMe: Number(row.from_me) === 1,
    timestamp: toIso(Number(row.ts)),
    kind: MESSAGE_KINDS.has(String(row.kind)) ? (String(row.kind) as MessageKind) : 'unknown',
    text: asText(row.text),
    media: parseMedia(asText(row.media_json)),
    quotedMessageId: asText(row.quoted_id),
    status: asStatus(row.status),
    editedAt: nullableIso(row.edited_at),
    deleted: Number(row.deleted) === 1,
  };
}

function rowToChat(row: Row): Chat {
  return {
    id: String(row.id),
    kind: CHAT_KINDS.has(String(row.kind)) ? (String(row.kind) as ChatKind) : 'direct',
    name: asText(row.name),
    unreadCount: Math.max(0, Number(row.unread_count) || 0),
    lastMessageAt: nullableIso(row.last_message_at),
    archived: Number(row.archived) === 1,
    pinned: Number(row.pinned) === 1,
    mutedUntil: nullableIso(row.muted_until),
  };
}

function rowToContact(row: Row): Contact {
  return {
    id: String(row.id),
    phoneJid: asText(row.phone_jid),
    lid: asText(row.lid),
    name: asText(row.name),
    pushName: asText(row.push_name),
    isBusiness: Number(row.is_business) === 1,
  };
}

function addTimeBounds(
  where: string[],
  params: SQLInputValue[],
  before: string | undefined,
  after: string | undefined,
  prefix = '',
): void {
  if (before !== undefined) {
    const ms = parseTimestamp(before);
    if (ms === null) throw new StoreError('invalid_argument', `before is not a valid timestamp: ${before}`);
    where.push(`${prefix}ts < ?`);
    params.push(ms);
  }
  if (after !== undefined) {
    const ms = parseTimestamp(after);
    if (ms === null) throw new StoreError('invalid_argument', `after is not a valid timestamp: ${after}`);
    where.push(`${prefix}ts > ?`);
    params.push(ms);
  }
}

/**
 * Turn free text into a safe FTS5 expression. Every term becomes a quoted
 * string, so FTS5 operators, column filters, parentheses, and stray quotes in
 * user input are inert. Supported syntax: bare words (all must match),
 * "quoted phrases", and a trailing * for prefix matching (word* or "a phrase"*).
 * Returns null when nothing searchable remains.
 */
export function buildFtsQuery(input: string): string | null {
  const text = input.replace(/\u0000/g, ' ');
  const parts: string[] = [];
  const pattern = /"([^"]*)("?)(\*?)|([^\s"]+)/g;
  for (const match of text.matchAll(pattern)) {
    let term: string;
    let prefix: boolean;
    if (match[4] !== undefined) {
      const bare = match[4];
      prefix = bare.endsWith('*');
      term = bare.replace(/\*+$/, '');
    } else {
      term = match[1] ?? '';
      prefix = match[3] === '*';
    }
    term = term.replace(/\*/g, ' ').trim();
    if (!/[\p{L}\p{N}\p{So}]/u.test(term)) continue;
    parts.push(`"${term.replace(/"/g, '""')}"${prefix ? '*' : ''}`);
  }
  return parts.length ? parts.join(' ') : null;
}

type CursorTag = 'c' | 'm' | 's';

export function encodeCursor(tag: CursorTag, values: Array<string | number | null>): string {
  return Buffer.from(JSON.stringify([tag, ...values]), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string, tag: CursorTag): unknown[] {
  let parsed: unknown;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error('not base64url');
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new StoreError('invalid_cursor', 'Cursor is malformed');
  }
  if (!Array.isArray(parsed) || parsed[0] !== tag) {
    throw new StoreError('invalid_cursor', 'Cursor does not belong to this query');
  }
  return parsed.slice(1);
}

export function cursorInt(values: unknown[], index: number): number {
  const value = values[index];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new StoreError('invalid_cursor', 'Cursor is malformed');
  return value;
}

export function cursorNullableInt(values: unknown[], index: number): number | null {
  return values[index] === null ? null : cursorInt(values, index);
}

export function cursorString(values: unknown[], index: number): string {
  const value = values[index];
  if (typeof value !== 'string') throw new StoreError('invalid_cursor', 'Cursor is malformed');
  return value;
}

export function clampLimit(value: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return Math.min(20, max);
  return Math.min(max, Math.max(1, Math.trunc(value)));
}

export function clampCount(value: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(max, Math.max(0, Math.trunc(value)));
}

export function mergeStatus(current: DeliveryStatus | null, incoming: DeliveryStatus | null): DeliveryStatus | null {
  if (current === null) return incoming;
  if (incoming === null) return current;
  return STATUS_RANK[incoming] > STATUS_RANK[current] ? incoming : current;
}

export function asStatus(value: unknown): DeliveryStatus | null {
  return typeof value === 'string' && Object.hasOwn(STATUS_RANK, value) ? (value as DeliveryStatus) : null;
}

export function parseTimestamp(value: unknown): number | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

export function nullableIso(value: SQLOutputValue | undefined): string | null {
  const ms = asInt(value);
  return ms === null ? null : toIso(ms);
}

export function asInt(value: SQLOutputValue | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function asText(value: SQLOutputValue | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

export function asCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

export function maxNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function stripNul<T extends string | null>(value: T): T {
  return (value === null ? null : value.replace(/\u0000/g, '')) as T;
}

/** Case- and diacritic-insensitive key used for substring matching. */
export function fold(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

export function jidUser(jid: string): string {
  const at = jid.indexOf('@');
  const user = at === -1 ? jid : jid.slice(0, at);
  const colon = user.indexOf(':');
  return colon === -1 ? user : user.slice(0, colon);
}

export function isPhoneJid(jid: string): boolean {
  return jid.endsWith('@s.whatsapp.net') || jid.endsWith('@hosted');
}

export function isUserJidLike(jid: string): boolean {
  return isPhoneJid(jid) || jid.endsWith('@lid') || jid.endsWith('@hosted.lid');
}

/** WhatsApp's status (stories) pseudo-chat; hidden from chat lists and global search unless asked for. */
export const STATUS_BROADCAST_JID = 'status@broadcast';

export function inferChatKind(jid: string): ChatKind {
  if (jid.endsWith('@g.us')) return 'group';
  if (jid.endsWith('@newsletter')) return 'newsletter';
  if (jid.endsWith('@broadcast')) return 'broadcast';
  return 'direct';
}
