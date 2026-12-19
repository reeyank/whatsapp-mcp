import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useMultiFileAuthState } from 'baileys';
import type { Message } from '../src/contract/models.js';
import { loadConfig } from '../src/config.js';
import {
  EncryptedSqliteMessageStore,
  createEncryptedAuthState,
  detectStoreFormat,
  hasEncryptedCredentials,
  listLegacyAuthFiles,
  prepareUserData,
} from '../src/index.js';
import { startServer, type RunningServer } from '../src/serve.js';
import { SqliteMessageStore } from '../src/store/index.js';

const MASTER_KEY = Buffer.alloc(32, 0x41);
const OTHER_KEY = Buffer.alloc(32, 0x42);
const NOW = Date.parse('2026-12-19T00:00:00.000Z');
const DAY = 86_400_000;
const ALICE = '15550001111@s.whatsapp.net';
const RETENTION = { maxAgeMs: 30 * DAY, maxMessages: 2 };

function msg(overrides: Partial<Message> & Pick<Message, 'id'>): Message {
  return {
    chatId: ALICE, senderId: ALICE, senderName: 'Legacy Sender', fromMe: false, timestamp: new Date(NOW - DAY).toISOString(),
    kind: 'text', text: null, media: null, quotedMessageId: null, status: null, editedAt: null, deleted: false, ...overrides,
  };
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}
function assertNoPlaintext(dir: string, markers: string[]): void {
  for (const file of walk(dir)) {
    const bytes = readFileSync(file);
    for (const marker of markers) {
      expect(bytes.includes(Buffer.from(marker, 'utf8')), `${marker} leaked in ${file}`).toBe(false);
      expect(file.includes(marker), `${marker} leaked in file name ${file}`).toBe(false);
    }
  }
}
function digestTree(dir: string): string {
  const hash = createHash('sha256');
  for (const file of walk(dir).sort()) {
    hash.update(file);
    hash.update(readFileSync(file));
  }
  return hash.digest('hex');
}

const MARKERS = ['Legacy Chat Secret ZXCV', 'Legacy Contact Secret ASDF', 'EXPIRE-OLD-MARKER', 'KEEP-SECRET-ONE', 'KEEP-SECRET-TWO',
  'KEEP-SECRET-THREE', 'RAW-LEGACY-PAYLOAD-QWER', 'LEGACY-ATTACHMENT-FILENAME', '15550001111', 'LEGACY-AUTH-SECRET-MARKER'];

let root: string;
let userDir: string;
let server: RunningServer | undefined;

async function writeLegacyFixture(dir: string): Promise<void> {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const legacy = new SqliteMessageStore(join(dir, 'whatsapp.db'));
  legacy.apply({
    type: 'chats',
    chats: [{ id: ALICE, kind: 'direct', name: 'Legacy Chat Secret ZXCV', unreadCount: 2, lastMessageAt: new Date(NOW - DAY).toISOString(), archived: false, pinned: false, mutedUntil: null }],
  });
  legacy.apply({
    type: 'contacts',
    contacts: [{ id: ALICE, phoneJid: ALICE, lid: null, name: 'Legacy Contact Secret ASDF', pushName: 'Legacy Push', isBusiness: true }],
  });
  legacy.apply({
    type: 'messages',
    source: 'history',
    items: [
      { message: msg({ id: 'OLD1', text: 'EXPIRE-OLD-MARKER', timestamp: new Date(NOW - 40 * DAY).toISOString() }), raw: null },
      { message: msg({ id: 'M1', text: 'KEEP-SECRET-ONE', timestamp: new Date(NOW - 3 * DAY).toISOString() }), raw: null },
      {
        message: msg({
          id: 'M2', text: 'KEEP-SECRET-TWO', kind: 'document', timestamp: new Date(NOW - 2 * DAY).toISOString(),
          media: { kind: 'document', mimeType: 'application/pdf', fileName: 'LEGACY-ATTACHMENT-FILENAME.pdf', sizeBytes: 44, sha256: null, durationSeconds: null, width: null, height: null, downloadable: true },
        }),
        raw: null,
      },
      { message: msg({ id: 'M3', text: 'KEEP-SECRET-THREE', timestamp: new Date(NOW - DAY).toISOString(), quotedMessageId: 'M2' }), raw: '{"proto":"RAW-LEGACY-PAYLOAD-QWER"}' },
    ],
  });
  legacy.close();

  const legacyAuth = await useMultiFileAuthState(join(dir, 'auth'));
  legacyAuth.state.creds.me = { id: '15550009999:4@s.whatsapp.net', name: 'Legacy Me' };
  legacyAuth.state.creds.account = {};
  legacyAuth.state.creds.advSecretKey = 'LEGACY-AUTH-SECRET-MARKER';
  await legacyAuth.saveCreds();
  await legacyAuth.state.keys.set({
    'pre-key': { '11': { public: new Uint8Array([1, 2]), private: new Uint8Array([3, 4]) } },
    session: { [ALICE]: new Uint8Array([5, 6]) },
    'lid-mapping': { [ALICE]: '999@lid' },
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'wa-protect-'));
  userDir = join(root, 'user-a');
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

describe('prepareUserData migration', () => {
  it('migrates legacy plaintext store and auth, applies retention, removes plaintext, and is idempotent', async () => {
    await writeLegacyFixture(userDir);
    const prepared = prepareUserData({ dir: userDir, userId: 'user-a', masterKey: MASTER_KEY, masterKeyId: '1', retention: RETENTION, now: () => NOW });
    expect(prepared).toMatchObject({ createdKey: true, authMigrated: true, storeMigrated: true, storeFormat: 'encrypted' });
    expect(prepared.counts).toMatchObject({ chats: 1, contacts: 1, messages: 2 });
    expect(detectStoreFormat(join(userDir, 'whatsapp.db'))).toBe('encrypted');
    expect(listLegacyAuthFiles(join(userDir, 'auth'))).toEqual([]);
    expect(hasEncryptedCredentials(join(userDir, 'auth'))).toBe(true);
    assertNoPlaintext(userDir, MARKERS);

    const auth = await createEncryptedAuthState(join(userDir, 'auth'), prepared.protection);
    expect(auth.state.creds.me).toMatchObject({ id: '15550009999:4@s.whatsapp.net', name: 'Legacy Me' });
    expect(auth.state.creds.advSecretKey).toBe('LEGACY-AUTH-SECRET-MARKER');
    expect(Buffer.from((await auth.state.keys.get('pre-key', ['11']))['11']!.public)).toEqual(Buffer.from([1, 2]));

    const store = new EncryptedSqliteMessageStore(join(userDir, 'whatsapp.db'), { protection: prepared.protection, retention: RETENTION, now: () => NOW });
    try {
      expect(store.listMessages({ chatId: ALICE, limit: 10 }).items.map((m) => m.id)).toEqual(['M3', 'M2']);
      expect(store.searchMessages({ query: 'KEEP-SECRET-THREE', limit: 10 }).items.map((r) => r.message.id)).toEqual(['M3']);
      expect(store.searchMessages({ query: 'KEEP-SECRET-ONE', limit: 10 }).items).toEqual([]);
      expect(store.getMessage({ chatId: ALICE, messageId: 'M3' })?.raw).toBe('{"proto":"RAW-LEGACY-PAYLOAD-QWER"}');
    } finally {
      store.close();
    }

    const second = prepareUserData({ dir: userDir, userId: 'user-a', masterKey: MASTER_KEY, masterKeyId: '1', retention: RETENTION, now: () => NOW });
    expect(second).toMatchObject({ createdKey: false, authMigrated: false, storeMigrated: false, storeFormat: 'encrypted' });
  });

  it('fails closed on wrong or missing key and tampered data without modifying files', async () => {
    await writeLegacyFixture(userDir);
    prepareUserData({ dir: userDir, userId: 'user-a', masterKey: MASTER_KEY, masterKeyId: '1', retention: RETENTION, now: () => NOW });
    const before = digestTree(userDir);
    expect(() => prepareUserData({ dir: userDir, userId: 'user-a', masterKey: OTHER_KEY, masterKeyId: '1', retention: RETENTION, now: () => NOW })).toThrow(
      /master encryption key is wrong|tampered|Could not unlock/i,
    );
    expect(digestTree(userDir)).toBe(before);

    const keyFile = join(userDir, 'key.json');
    const keyContents = readFileSync(keyFile);
    rmSync(keyFile);
    expect(() => prepareUserData({ dir: userDir, userId: 'user-a', masterKey: MASTER_KEY, masterKeyId: '1', retention: RETENTION, now: () => NOW })).toThrow(/key\.json is missing|key file is missing/i);
    expect(existsSync(keyFile)).toBe(false);
    writeFileSync(keyFile, keyContents);
    const db = new DatabaseSync(join(userDir, 'whatsapp.db'));
    try {
      const row = db.prepare('SELECT pk, payload FROM messages LIMIT 1').get() as { pk: number; payload: string };
      db.prepare('UPDATE messages SET payload = ? WHERE pk = ?').run(row.payload.slice(0, 20) + (row.payload[20] === 'A' ? 'B' : 'A') + row.payload.slice(21), row.pk);
    } finally {
      db.close();
    }
    expect(() => prepareUserData({ dir: userDir, userId: 'user-a', masterKey: MASTER_KEY, masterKeyId: '1', retention: RETENTION, now: () => NOW })).toThrow(/could not be decrypted|tampered|malformed/i);
  });
});

describe('self-hosted startServer migration wiring', () => {
  it('migrates a legacy data dir, serves encrypted data, and fails closed on wrong key', async () => {
    const dataDir = join(root, 'standalone');
    await writeLegacyFixture(dataDir);
    const env = {
      WHATSAPP_MCP_TOKEN: 'test-token-0123456789abcdef0123456789abcdef',
      WHATSAPP_MCP_DATA_ENCRYPTION_KEY: MASTER_KEY.toString('base64'),
      WHATSAPP_MCP_DATA_DIR: dataDir,
      WHATSAPP_MCP_TRANSPORT: 'fake',
      WHATSAPP_MCP_PORT: '0',
      WHATSAPP_MCP_MESSAGE_RETENTION_DAYS: '3650',
    } as const;
    server = await startServer(loadConfig(env), { log: () => {} });
    expect(detectStoreFormat(join(dataDir, 'whatsapp.db'))).toBe('encrypted');
    expect(hasEncryptedCredentials(join(dataDir, 'auth'))).toBe(true);
    expect(listLegacyAuthFiles(join(dataDir, 'auth'))).toEqual([]);
    expect(server.store.searchMessages({ query: 'KEEP-SECRET-THREE', limit: 5 }).items).toHaveLength(1);
    await server.close();
    server = undefined;
    assertNoPlaintext(dataDir, MARKERS);
    const beforeWrongKey = digestTree(dataDir);

    await expect(
      startServer(loadConfig({ ...env, WHATSAPP_MCP_DATA_ENCRYPTION_KEY: OTHER_KEY.toString('base64') }), { log: () => {} }),
    ).rejects.toThrow(/master encryption key is wrong|tampered|Could not unlock/i);
    expect(digestTree(dataDir)).toBe(beforeWrongKey);

    server = await startServer(loadConfig(env), { log: () => {} });
    expect(server.store.getMessage({ chatId: ALICE, messageId: 'M3' })?.raw).toBe('{"proto":"RAW-LEGACY-PAYLOAD-QWER"}');
  });
});
