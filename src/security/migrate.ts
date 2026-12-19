import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import type { Chat, ChatKind, Contact, MediaInfo, Message, MessageKind } from '../contract/models.js';
import {
  CHAT_KINDS,
  MESSAGE_KINDS,
  SQLITE_SCHEMA_VERSION,
  StoreError,
  asStatus,
  isNonEmptyString,
  parseMedia,
  toIso,
} from '../store/sqlite.js';
import type { TransportMessage } from '../transport/types.js';
import { DataProtectionError } from './crypto.js';
import { STORE_FILE_NAME } from '../store/index.js';
import {
  MIGRATING_STORE_PREFIX,
  isTempFileName,
  keyFilePath,
  loadOrCreateUserProtection,
  type UserDataProtection,
} from './context.js';
import { listLegacyAuthFiles, migrateLegacyAuthDirectory, verifyEncryptedAuthDir } from './auth.js';
import { EncryptedSqliteMessageStore, type RetentionPolicy } from './store.js';

const USER_ID = /^[A-Za-z0-9_-]{1,128}$/;
const IMPORT_CHUNK = 500;

export interface PrepareUserDataOptions {
  dir: string;
  userId: string;
  masterKey: Buffer;
  masterKeyId: string;
  retention?: RetentionPolicy;
  now?: () => number;
  log?: (message: string) => void;
  /** Create an empty encrypted store when no store file exists yet (default true). */
  initializeStore?: boolean;
}

export interface PreparedUserData {
  protection: UserDataProtection;
  createdKey: boolean;
  authMigrated: boolean;
  storeMigrated: boolean;
  storeFormat: 'encrypted' | 'created';
  counts: { chats: number; contacts: number; messages: number };
}

function nullIso(value: SQLOutputValue | undefined): string | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? toIso(n) : null;
}

function text(value: SQLOutputValue | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

/** Inspect a SQLite store file without needing the encryption key. */
export function detectStoreFormat(path: string): 'none' | 'encrypted' | 'legacy' {
  if (!existsSync(path)) return 'none';
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{
      name?: SQLOutputValue;
    }>).map((row) => String(row.name));
    if (tables.length === 0) return 'none';
    if (tables.includes('enc_meta')) return 'encrypted';
    if (tables.includes('messages') && tables.includes('schema_version')) return 'legacy';
    throw new DataProtectionError(
      'corrupt_store',
      `Message store ${path} has an unrecognized schema (tables: ${tables.slice(0, 8).join(', ')}); refusing to overwrite it`,
    );
  } catch (error) {
    if (error instanceof DataProtectionError) throw error;
    throw new DataProtectionError('corrupt_store', `Message store ${path} is unreadable or corrupt`);
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

interface LegacySnapshot {
  chats: Chat[];
  contacts: Contact[];
  messages: TransportMessage[];
}

function readLegacyStoreSnapshot(path: string): LegacySnapshot {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path);
    const versionRow = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v?: SQLOutputValue } | undefined;
    const version = Number(versionRow?.v ?? 0);
    if (!Number.isInteger(version) || version < 1) {
      throw new DataProtectionError('corrupt_store', 'Legacy plaintext store has no valid schema version');
    }
    if (version > SQLITE_SCHEMA_VERSION) {
      throw new DataProtectionError(
        'unsupported_version',
        `Legacy plaintext store schema version ${version} is newer than this build supports (${SQLITE_SCHEMA_VERSION})`,
      );
    }
    const chats: Chat[] = [];
    for (const row of db.prepare('SELECT id, kind, name, unread_count, last_message_at, archived, pinned, muted_until FROM chats').all() as Array<Record<string, SQLOutputValue>>) {
      const id = String(row.id);
      chats.push({
        id,
        kind: CHAT_KINDS.has(String(row.kind)) ? (String(row.kind) as ChatKind) : 'direct',
        name: text(row.name),
        unreadCount: Math.max(0, Number(row.unread_count) || 0),
        lastMessageAt: nullIso(row.last_message_at),
        archived: Number(row.archived) === 1,
        pinned: Number(row.pinned) === 1,
        mutedUntil: nullIso(row.muted_until),
      });
    }
    const contacts: Contact[] = [];
    for (const row of db.prepare('SELECT id, phone_jid, lid, name, push_name, is_business FROM contacts').all() as Array<Record<string, SQLOutputValue>>) {
      contacts.push({
        id: String(row.id),
        phoneJid: text(row.phone_jid),
        lid: text(row.lid),
        name: text(row.name),
        pushName: text(row.push_name),
        isBusiness: Number(row.is_business) === 1,
      });
    }
    const messages: TransportMessage[] = [];
    const rows = db
      .prepare(
        'SELECT chat_id, id, sender_id, sender_name, from_me, ts, kind, text, media_json, quoted_id, status, edited_at, deleted, raw FROM messages ORDER BY pk ASC',
      )
      .all() as Array<Record<string, SQLOutputValue>>;
    for (const row of rows) {
      const media: MediaInfo | null = parseMedia(text(row.media_json));
      const message: Message = {
        id: String(row.id),
        chatId: String(row.chat_id),
        senderId: String(row.sender_id),
        senderName: text(row.sender_name),
        fromMe: Number(row.from_me) === 1,
        timestamp: toIso(Number(row.ts)),
        kind: MESSAGE_KINDS.has(String(row.kind)) ? (String(row.kind) as MessageKind) : 'unknown',
        text: text(row.text),
        media,
        quotedMessageId: text(row.quoted_id),
        status: asStatus(text(row.status)),
        editedAt: nullIso(row.edited_at),
        deleted: Number(row.deleted) === 1,
      };
      messages.push({ message, raw: text(row.raw) });
    }
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return { chats, contacts, messages };
  } catch (error) {
    if (error instanceof DataProtectionError) throw error;
    throw new DataProtectionError(
      'corrupt_store',
      `Could not read the legacy plaintext message store: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

function removeIfExists(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }
}

function removeStoreSidecars(path: string): void {
  for (const suffix of ['-wal', '-shm', '-journal']) removeIfExists(`${path}${suffix}`);
}

function cleanupStaleTempFiles(dir: string): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name.startsWith(MIGRATING_STORE_PREFIX) || isTempFileName(name)) {
      removeIfExists(join(dir, name));
    }
  }
  const authDir = join(dir, 'auth');
  if (existsSync(authDir)) {
    for (const name of readdirSync(authDir)) {
      if (isTempFileName(name)) removeIfExists(join(authDir, name));
    }
  }
}

function hasEncryptedAuthFiles(folder: string): boolean {
  if (!existsSync(folder)) return false;
  return readdirSync(folder).some((name) => name.endsWith('.enc'));
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Idempotent, crash-safe preparation of one user's data directory:
 * - loads or creates the user's wrapped data key (never overwrites an existing key)
 * - migrates legacy plaintext Baileys auth into encrypted entries and deletes originals
 * - migrates a legacy plaintext SQLite store into the encrypted format, verifies
 *   the replacement, then atomically swaps it into place and removes all legacy
 *   sidecars/temp files
 * - verifies every encrypted value decrypts and applies retention
 *
 * Any failure leaves the legacy plaintext files intact (until the verified
 * rename) and throws a clear DataProtectionError so the server fails closed.
 */
export function prepareUserData(options: PrepareUserDataOptions): PreparedUserData {
  const { dir, userId, masterKey, masterKeyId } = options;
  if (!USER_ID.test(userId)) throw new DataProtectionError('config', 'Invalid user id for user data directory');
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const initializeStore = options.initializeStore ?? true;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Best effort.
  }
  const storePath = join(dir, STORE_FILE_NAME);
  const authDir = join(dir, 'auth');
  cleanupStaleTempFiles(dir);

  const keyExists = existsSync(keyFilePath(dir));
  let protection: UserDataProtection;
  let createdKey = false;
  if (keyExists) {
    // Authenticate/unlock the existing key before touching the store or auth files.
    const loaded = loadOrCreateUserProtection({ userId, dir, masterKey, masterKeyId, createIfMissing: false });
    protection = loaded.protection;
    createdKey = loaded.createdKey;
  } else {
    if (detectStoreFormat(storePath) === 'encrypted' || hasEncryptedAuthFiles(authDir)) {
      throw new DataProtectionError(
        'missing_key',
        `Cannot open encrypted user data for ${userId}: key.json is missing. Restore the user key file from backup; do not generate a new key over encrypted data.`,
      );
    }
    const loaded = loadOrCreateUserProtection({ userId, dir, masterKey, masterKeyId, createIfMissing: true });
    protection = loaded.protection;
    createdKey = loaded.createdKey;
  }

  let authMigrated = false;
  if (existsSync(authDir)) {
    const legacy = listLegacyAuthFiles(authDir);
    if (legacy.length > 0) {
      authMigrated = migrateLegacyAuthDirectory(authDir, protection);
    } else {
      // Verify any existing encrypted entries and reject unknown/stray files.
      verifyEncryptedAuthDir(authDir, protection, { requireNoPlaintext: true });
    }
  }

  let storeMigrated = false;
  let storeFormat: 'encrypted' | 'created' = 'encrypted';
  let counts = { chats: 0, contacts: 0, messages: 0 };
  const retention = options.retention;
  const format = detectStoreFormat(storePath);

  if (format === 'encrypted') {
    const store = new EncryptedSqliteMessageStore(storePath, { protection, retention, now });
    try {
      store.verifyIntegrity();
      store.enforceRetention({ vacuum: true, now: now() });
      counts = store.verifyIntegrity();
    } finally {
      store.close();
    }
  } else if (format === 'none') {
    if (initializeStore) {
      const store = new EncryptedSqliteMessageStore(storePath, { protection, retention, now });
      try {
        store.enforceRetention({ vacuum: true, now: now() });
        counts = store.verifyIntegrity();
      } finally {
        store.close();
      }
      storeFormat = 'created';
    }
  } else {
    const snapshot = readLegacyStoreSnapshot(storePath);
    removeStoreSidecars(storePath);
    cleanupStaleTempFiles(dir);
    const tempPath = `${storePath}.migrating`;
    removeIfExists(tempPath);
    removeStoreSidecars(tempPath);
    let renamed = false;
    let tempStore: EncryptedSqliteMessageStore | null = null;
    try {
      tempStore = new EncryptedSqliteMessageStore(tempPath, { protection, retention, now });
      for (const part of chunk(snapshot.chats, IMPORT_CHUNK)) tempStore.apply({ type: 'chats', chats: part });
      for (const part of chunk(snapshot.contacts, IMPORT_CHUNK)) tempStore.apply({ type: 'contacts', contacts: part });
      for (const part of chunk(snapshot.messages, IMPORT_CHUNK)) {
        tempStore.apply({ type: 'messages', source: 'history', items: part });
      }
      tempStore.enforceRetention({ vacuum: true, now: now() });
      tempStore.checkpoint();
      tempStore.close();
      tempStore = null;
      removeStoreSidecars(tempPath);

      const verify = new EncryptedSqliteMessageStore(tempPath, { protection, retention, now });
      try {
        verify.verifyIntegrity();
        verify.checkpoint();
      } finally {
        verify.close();
      }
      removeStoreSidecars(tempPath);

      // Remove any legacy plaintext SQLite sidecars so the new encrypted DB
      // cannot pick them up, then atomically replace the main database file.
      removeStoreSidecars(storePath);
      renameSync(tempPath, storePath);
      renamed = true;
      removeStoreSidecars(tempPath);
      cleanupStaleTempFiles(dir);

      const finalStore = new EncryptedSqliteMessageStore(storePath, { protection, retention, now });
      try {
        counts = finalStore.verifyIntegrity();
        finalStore.enforceRetention({ vacuum: true, now: now() });
      } finally {
        finalStore.close();
      }
      storeMigrated = true;
      log(`[${userId}] migrated legacy plaintext message store to encrypted format (${counts.chats} chats, ${counts.messages} messages kept)`);
    } catch (error) {
      if (tempStore) {
        try {
          tempStore.close();
        } catch {
          // ignore
        }
      }
      if (!renamed) {
        removeIfExists(tempPath);
        removeStoreSidecars(tempPath);
      }
      if (error instanceof DataProtectionError) throw error;
      throw new DataProtectionError(
        'legacy_store',
        `Failed to migrate legacy plaintext message store for ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (authMigrated) log(`[${userId}] migrated legacy plaintext WhatsApp credentials to encrypted format`);
  return {
    protection,
    createdKey,
    authMigrated,
    storeMigrated,
    storeFormat,
    counts,
  };
}

/** True when a directory exists and holds any file (used by startup preflight logs/tests). */
export function directoryHasData(dir: string): boolean {
  if (!existsSync(dir)) return false;
  try {
    if (!statSync(dir).isDirectory()) return false;
    return readdirSync(dir).some((name) => name !== '.DS_Store');
  } catch {
    return false;
  }
}

void isNonEmptyString;
void StoreError;
