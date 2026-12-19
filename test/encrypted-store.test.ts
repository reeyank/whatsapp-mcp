import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Chat, Contact, Message } from '../src/contract/models.js';
import {
  DataProtectionError,
  EncryptedSqliteMessageStore,
  UserDataProtection,
  loadOrCreateUserProtection,
  randomKey,
  type RetentionPolicy,
} from '../src/index.js';
import { SqliteMessageStore } from '../src/store/index.js';
import type { TransportEvent } from '../src/transport/types.js';

const ALICE = '15550000001@s.whatsapp.net';
const BOB = '15550000002@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const ME = '15550000000@s.whatsapp.net';
const MASTER_KEY = Buffer.alloc(32, 0x21);
const NOW = Date.parse('2026-12-19T00:00:00.000Z');
const at = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

function msg(overrides: Partial<Message> & Pick<Message, 'id'>): Message {
  return {
    chatId: ALICE,
    senderId: ALICE,
    senderName: 'Alice',
    fromMe: false,
    timestamp: at(1),
    kind: 'text',
    text: null,
    media: null,
    quotedMessageId: null,
    status: null,
    editedAt: null,
    deleted: false,
    ...overrides,
  };
}
const chat = (overrides: Partial<Chat> & Pick<Chat, 'id'>): Chat => ({
  kind: 'direct', name: null, unreadCount: 0, lastMessageAt: null, archived: false, pinned: false, mutedUntil: null, ...overrides,
});
const contact = (overrides: Partial<Contact> & Pick<Contact, 'id'>): Contact => ({
  phoneJid: null, lid: null, name: null, pushName: null, isBusiness: false, ...overrides,
});
const messages = (items: Array<Message | { message: Message; raw: string | null }>): TransportEvent => ({
  type: 'messages',
  source: 'history',
  items: items.map((item) => ('message' in item ? item : { message: item, raw: null })),
});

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
      expect(file.includes(marker), `${marker} leaked in file name`).toBe(false);
    }
  }
}

let dir: string;
let protection: UserDataProtection;
let path: string;
let store: EncryptedSqliteMessageStore | undefined;

function open(options: { retention?: RetentionPolicy; now?: () => number; key?: UserDataProtection; target?: string } = {}) {
  return new EncryptedSqliteMessageStore(options.target ?? path, {
    protection: options.key ?? protection,
    retention: options.retention,
    now: options.now,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wa-encrypted-store-'));
  protection = loadOrCreateUserProtection({ userId: 'user-1', dir: join(dir, 'key'), masterKey: MASTER_KEY, masterKeyId: '1' }).protection;
  path = join(dir, 'whatsapp.db');
  store = open();
});
afterEach(() => {
  try {
    store?.close();
  } catch {
    // ignore
  }
  store = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe('encrypted store persistence and privacy', () => {
  it('persists encrypted data across reopen with no plaintext in files, SQLite rows, WAL, or SHM', () => {
    const markers = ['Chat Secret ZQX', '15557778888', 'SenderName-VBNM', 'message-secret-QWERTY', 'RAW-PAYLOAD-ASDF', 'tax-return.pdf', 'MSG-SECRET-7788', 'ContactName-ASDF'];
    store!.apply({ type: 'chats', chats: [chat({ id: '15557778888@s.whatsapp.net', name: markers[0], lastMessageAt: at(1) })] });
    store!.apply({ type: 'contacts', contacts: [contact({ id: '15557778888@s.whatsapp.net', name: markers[7], pushName: 'PushName-ZXCV', phoneJid: '15557778888@s.whatsapp.net' })] });
    const rich = msg({
      id: 'MSG-SECRET-7788', chatId: '15557778888@s.whatsapp.net', senderId: '15557778888@s.whatsapp.net', senderName: 'SenderName-VBNM',
      text: 'message-secret-QWERTY', kind: 'image', quotedMessageId: 'QUOTED-SECRET-1234',
      media: { kind: 'image', mimeType: 'image/jpeg', fileName: 'tax-return.pdf', sizeBytes: 123, sha256: null, durationSeconds: null, width: 1, height: 1, downloadable: true },
    });
    store!.apply(messages([{ message: rich, raw: '{"raw":"RAW-PAYLOAD-ASDF"}' }]));
    expect(statSync(path).mode & 0o077).toBe(0);
    assertNoPlaintext(dir, markers);
    store!.close();
    store = open();
    assertNoPlaintext(dir, markers);
    expect(store.getMessage({ chatId: rich.chatId, messageId: rich.id })).toMatchObject({ message: rich, raw: expect.stringContaining('RAW-PAYLOAD-ASDF') });
    expect(store.searchMessages({ query: 'qwerty', limit: 5 }).items[0]).toMatchObject({ message: { id: rich.id }, snippet: expect.stringContaining('**QWERTY**') });
    const raw = new DatabaseSync(path, { readOnly: true });
    try {
      const row = raw.prepare('SELECT chat_idx, id_idx, payload FROM messages').get() as Record<string, unknown>;
      expect(String(row.payload)).toMatch(/^v1\.1\./);
      expect(String(row.chat_idx)).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      raw.close();
    }
  });

  it('preserves chats, contacts, message listing, search terms/phrases/prefixes, snippets, cursors, and context', () => {
    store!.apply({
      type: 'chats',
      chats: [chat({ id: ALICE, name: 'Alice', unreadCount: 2, lastMessageAt: at(1) }), chat({ id: GROUP, kind: 'group', name: 'Family', pinned: true }), chat({ id: BOB, name: 'Bob', archived: true })],
    });
    store!.apply({ type: 'contacts', contacts: [contact({ id: ALICE, phoneJid: ALICE, name: 'Alice Smith', pushName: 'Ali' }), contact({ id: BOB, lid: '98765@lid', name: 'Bob Jones', pushName: 'Bobby' })] });
    store!.apply(
      messages([
        msg({ id: 'A1', text: 'Lunch tomorrow at the cafe', timestamp: at(5) }),
        msg({ id: 'A2', text: 'Bring the slides', timestamp: at(4) }),
        msg({ id: 'A3', fromMe: true, senderId: ME, text: 'Sure, lunch works', timestamp: at(3), quotedMessageId: 'A1' }),
        { message: msg({ id: 'A4', text: 'lunch place link', timestamp: at(2) }), raw: '{"proto":"RAW"}' },
        msg({ id: 'G1', chatId: GROUP, senderId: BOB, senderName: 'Bob', text: 'Family lunch Sunday', timestamp: at(1) }),
      ]),
    );
    expect(store!.listChats({ unreadOnly: false, includeArchived: true, limit: 10 }).items.map((c) => c.id)).toEqual([GROUP, ALICE, BOB]);
    expect(store!.searchContacts('alice', 10).map((c) => c.id)).toEqual([ALICE]);
    expect(store!.searchContacts('15550000002', 10).map((c) => c.id)).toEqual([BOB]);

    const ids = (query: string, extra: Record<string, unknown> = {}) => store!.searchMessages({ query, limit: 50, ...extra } as never).items.map((r) => r.message.id);
    expect(ids('lunch')).toEqual(['G1', 'A4', 'A3', 'A1']);
    expect(ids('"lunch tomorrow"')).toEqual(['A1']);
    expect(ids('lun*')).toEqual(['G1', 'A4', 'A3', 'A1']);
    expect(ids('lunch', { chatId: GROUP })).toEqual(['G1']);
    expect(ids('lunch', { senderId: ME })).toEqual(['A3']);
    expect(store!.searchMessages({ query: 'lunch works', limit: 5 }).items[0]?.snippet).toContain('**lunch**');
    expect(store!.getMessage({ chatId: ALICE, messageId: 'A4' })?.raw).toBe('{"proto":"RAW"}');
  });
});

describe('encrypted store retention', () => {
  it('removes expired and over-cap messages and their search tokens on write and vacuum sweep', () => {
    let now = NOW;
    store!.close();
    rmSync(path, { force: true });
    rmSync(`${path}-wal`, { force: true });
    rmSync(`${path}-shm`, { force: true });
    store = open({ retention: { maxAgeMs: 30 * 86_400_000, maxMessages: 3 }, now: () => now });
    store.apply(messages([msg({ id: 'OLD', text: 'expired-marker', timestamp: new Date(now - 31 * 86_400_000).toISOString() })]));
    expect(store.listMessages({ chatId: ALICE, limit: 10 }).items).toEqual([]);
    for (let i = 0; i < 4; i += 1) store.apply(messages([msg({ id: `M${i}`, text: `message-number-${i}`, timestamp: new Date(now - (10 - i) * 86_400_000).toISOString() })]));
    expect(store.listMessages({ chatId: ALICE, limit: 10 }).items.map((m) => m.id)).toEqual(['M3', 'M2', 'M1']);
    expect(store.searchMessages({ query: 'message-number-0', limit: 10 }).items).toEqual([]);
    expect(store.searchMessages({ query: 'message-number-3', limit: 10 }).items).toHaveLength(1);
    const raw = new DatabaseSync(path, { readOnly: true });
    try {
      expect(Number((raw.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n)).toBe(3);
      expect(Number((raw.prepare('SELECT COUNT(*) AS n FROM message_tokens WHERE pk NOT IN (SELECT pk FROM messages)').get() as { n: number }).n)).toBe(0);
    } finally {
      raw.close();
    }
    now += 31 * 86_400_000;
    expect(store.enforceRetention({ vacuum: true })).toMatchObject({ deletedExpired: 3, deletedOverCap: 0, deletedTotal: 3, vacuumed: true });
    expect(store.listMessages({ chatId: ALICE, limit: 10 }).items).toEqual([]);
    expect(store.verifyIntegrity()).toMatchObject({ messages: 0 });
  });
});

describe('encrypted store failures', () => {
  const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

  it('fails closed on wrong data key, tampered/swapped ciphertext, and legacy plaintext format', () => {
    store!.apply(messages([msg({ id: 'M1', text: 'alpha' }), msg({ id: 'M2', text: 'beta' })]));
    store!.close();
    store = undefined;
    const before = digest(path);
    const wrong = new UserDataProtection('user-1', randomKey(), '1');
    expect(() => open({ key: wrong })).toThrow(/could not be decrypted|wrong or the data was tampered|tampered/i);
    expect(digest(path)).toBe(before);

    const db = new DatabaseSync(path);
    try {
      const row = db.prepare('SELECT pk, payload FROM messages WHERE pk = 1').get() as { pk: number; payload: string };
      db.prepare('UPDATE messages SET payload = ? WHERE pk = ?').run(row.payload.slice(0, 20) + (row.payload[20] === 'A' ? 'B' : 'A') + row.payload.slice(21), row.pk);
    } finally {
      db.close();
    }
    store = open();
    expect(() => store!.verifyIntegrity()).toThrow(DataProtectionError);
    store.close();
    store = undefined;

    const legacyPath = join(dir, 'legacy.db');
    new SqliteMessageStore(legacyPath).close();
    expect(() => open({ target: legacyPath })).toThrow(/not in the encrypted format|legacy plaintext/i);
  });
});
