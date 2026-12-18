import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Chat as ChatSchema, Contact as ContactSchema, Message as MessageSchema } from '../src/contract/models.js';
import type { Chat, Contact, Message } from '../src/contract/models.js';
import {
  MAX_PAGE_SIZE,
  SQLITE_SCHEMA_VERSION,
  SqliteMessageStore,
  StoreError,
  attachStore,
  buildFtsQuery,
  openMessageStore,
} from '../src/store/index.js';
import { FakeWhatsAppTransport } from '../src/transport/fake.js';
import type { TransportEvent, TransportMessage } from '../src/transport/types.js';

const ALICE = '15550000001@s.whatsapp.net';
const BOB = '15550000002@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const ME = '15550000000@s.whatsapp.net';

const BASE = Date.parse('2026-01-01T00:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();

function msg(overrides: Partial<Message> & Pick<Message, 'id'>): Message {
  return {
    chatId: ALICE,
    senderId: ALICE,
    senderName: 'Alice',
    fromMe: false,
    timestamp: at(0),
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

function chat(overrides: Partial<Chat> & Pick<Chat, 'id'>): Chat {
  return {
    kind: 'direct',
    name: null,
    unreadCount: 0,
    lastMessageAt: null,
    archived: false,
    pinned: false,
    mutedUntil: null,
    ...overrides,
  };
}

function contact(overrides: Partial<Contact> & Pick<Contact, 'id'>): Contact {
  return { phoneJid: null, lid: null, name: null, pushName: null, isBusiness: false, ...overrides };
}

function messages(items: Array<Message | TransportMessage>, source: 'live' | 'history' = 'live'): TransportEvent {
  return {
    type: 'messages',
    source,
    items: items.map((item) => ('message' in item ? item : { message: item, raw: null })),
  };
}

const ids = (list: Array<{ id: string }>) => list.map((item) => item.id);

let dir: string;
let store: SqliteMessageStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wa-store-'));
  store = new SqliteMessageStore(':memory:');
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('schema and lifecycle', () => {
  it('creates the parent directory and schema, and persists across reopen', () => {
    const path = join(dir, 'nested', 'deeper', 'whatsapp.db');
    const first = new SqliteMessageStore(path);
    expect(first.schemaVersion()).toBe(SQLITE_SCHEMA_VERSION);
    first.apply({ type: 'chats', chats: [chat({ id: ALICE, name: 'Alice' })] });
    first.apply(messages([{ message: msg({ id: 'M1', text: 'persisted hello' }), raw: '{"proto":1}' }]));
    first.apply({ type: 'contacts', contacts: [contact({ id: ALICE, name: 'Alice' })] });
    first.close();

    const second = new SqliteMessageStore(path);
    try {
      expect(second.schemaVersion()).toBe(SQLITE_SCHEMA_VERSION);
      expect(second.listChats({ unreadOnly: false, includeArchived: true, limit: 10 }).items[0]?.name).toBe('Alice');
      expect(second.getMessage({ chatId: ALICE, messageId: 'M1' })?.raw).toBe('{"proto":1}');
      expect(second.searchMessages({ query: 'persisted', limit: 10 }).items).toHaveLength(1);
      expect(second.searchContacts('alice', 5)).toHaveLength(1);
    } finally {
      second.close();
    }

    const raw = new DatabaseSync(path);
    try {
      expect(raw.prepare('SELECT COUNT(*) AS n FROM schema_version').get()?.n).toBe(1);
      expect(raw.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal');
    } finally {
      raw.close();
    }
  });

  it('creates the database file privately', () => {
    const path = join(dir, 'private.db');
    openMessageStore(dir).close();
    new SqliteMessageStore(path).close();
    expect(statSync(path).mode & 0o077).toBe(0);
    expect(statSync(join(dir, 'whatsapp.db')).isFile()).toBe(true);
  });

  it('refuses a database written by a newer schema', () => {
    const path = join(dir, 'future.db');
    new SqliteMessageStore(path).close();
    const raw = new DatabaseSync(path);
    raw.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)').run(SQLITE_SCHEMA_VERSION + 1, 'x');
    raw.close();
    expect(() => new SqliteMessageStore(path)).toThrow(expect.objectContaining({ code: 'unsupported_schema' }));
  });

  it('close is idempotent and later calls fail with a StoreError', () => {
    store.close();
    store.close();
    expect(() => store.listChats({ unreadOnly: false, includeArchived: false, limit: 5 })).toThrow(StoreError);
    expect(() => store.apply({ type: 'chats', chats: [] })).toThrow(expect.objectContaining({ code: 'closed' }));
  });

  it('ignores connection events', () => {
    store.apply({
      type: 'connection',
      status: { state: 'connected', transport: 'fake', account: null, pairing: null, lastError: null, since: at(0) },
    });
    expect(store.listChats({ unreadOnly: false, includeArchived: true, limit: 5 }).items).toEqual([]);
  });
});

describe('chats', () => {
  const all = () => store.listChats({ unreadOnly: false, includeArchived: true, limit: 100 }).items;

  it('upserts chats idempotently and returns schema-valid models', () => {
    const c = chat({ id: GROUP, kind: 'group', name: 'Family', unreadCount: 3, lastMessageAt: at(5), mutedUntil: at(600) });
    store.apply({ type: 'chats', chats: [c] });
    store.apply({ type: 'chats', chats: [c] });
    expect(all()).toEqual([c]);
    expect(() => ChatSchema.parse(all()[0])).not.toThrow();
  });

  it('keeps known names and never moves lastMessageAt backwards on bulk upserts', () => {
    store.apply({ type: 'chats', chats: [chat({ id: ALICE, name: 'Alice', lastMessageAt: at(10), unreadCount: 2 })] });
    store.apply({ type: 'chats', chats: [chat({ id: ALICE, name: null, lastMessageAt: at(1), unreadCount: 0, archived: true })] });
    expect(all()[0]).toMatchObject({ name: 'Alice', lastMessageAt: at(10), unreadCount: 0, archived: true });
  });

  it('applies chat_update patches field by field', () => {
    store.apply({ type: 'chats', chats: [chat({ id: ALICE, name: 'Alice', unreadCount: 4, lastMessageAt: at(3) })] });
    store.apply({ type: 'chat_update', chatId: ALICE, patch: { unreadCount: 0, pinned: true } });
    expect(all()[0]).toMatchObject({ name: 'Alice', unreadCount: 0, pinned: true, lastMessageAt: at(3) });
    store.apply({ type: 'chat_update', chatId: ALICE, patch: { name: null, mutedUntil: at(100), archived: true } });
    expect(all()[0]).toMatchObject({ name: 'Alice', mutedUntil: at(100), archived: true });
    store.apply({ type: 'chat_update', chatId: ALICE, patch: { name: 'Alice S.' } });
    expect(all()[0]?.name).toBe('Alice S.');
    store.apply({ type: 'chat_update', chatId: ALICE, patch: { mutedUntil: null, lastMessageAt: at(1) } });
    expect(all()[0]).toMatchObject({ mutedUntil: null, lastMessageAt: at(3) });
    store.apply({ type: 'chat_update', chatId: ALICE, patch: { lastMessageAt: at(9) } });
    expect(all()[0]?.lastMessageAt).toBe(at(9));
  });

  it('ignores malformed patch fields and creates unknown chats with an inferred kind', () => {
    store.apply({
      type: 'chat_update',
      chatId: GROUP,
      patch: { unreadCount: -2, pinned: 'yes', lastMessageAt: 'not a date', kind: 'weird', name: 'Group' } as never,
    });
    expect(all()).toEqual([chat({ id: GROUP, kind: 'group', name: 'Group' })]);
    store.apply({ type: 'chat_update', chatId: '', patch: { name: 'x' } });
    store.apply({ type: 'chat_update', chatId: BOB, patch: null as never });
    store.apply({ type: 'chats', chats: [null as never, chat({ id: '' })] });
    expect(all()).toHaveLength(1);
  });

  it('normalises offset timestamps to UTC', () => {
    store.apply({ type: 'chats', chats: [chat({ id: ALICE, lastMessageAt: '2026-01-01T05:00:00+05:00' })] });
    expect(all()[0]?.lastMessageAt).toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('listChats', () => {
  beforeEach(() => {
    store.apply({
      type: 'chats',
      chats: [
        chat({ id: 'c1@s.whatsapp.net', name: 'José Pérez', lastMessageAt: at(10) }),
        chat({ id: 'c2@s.whatsapp.net', name: 'Ann', lastMessageAt: at(30), unreadCount: 2 }),
        chat({ id: 'c3@g.us', kind: 'group', name: 'Book Club', lastMessageAt: at(20), pinned: true }),
        chat({ id: 'c4@s.whatsapp.net', name: 'Archived Andy', lastMessageAt: at(40), archived: true }),
        chat({ id: 'c5@s.whatsapp.net', name: null, lastMessageAt: null }),
        chat({ id: 'c6@s.whatsapp.net', name: 'Tie A', lastMessageAt: at(10) }),
        chat({ id: 'c7@g.us', kind: 'group', name: 'Pinned old', lastMessageAt: at(1), pinned: true, unreadCount: 1 }),
        chat({ id: 'c0@s.whatsapp.net', name: 'Never', lastMessageAt: null }),
      ],
    });
  });

  it('orders pinned first, then newest activity, nulls last, id tiebreak', () => {
    const page = store.listChats({ unreadOnly: false, includeArchived: true, limit: 100 });
    expect(ids(page.items)).toEqual([
      'c3@g.us',
      'c7@g.us',
      'c4@s.whatsapp.net',
      'c2@s.whatsapp.net',
      'c1@s.whatsapp.net',
      'c6@s.whatsapp.net',
      'c0@s.whatsapp.net',
      'c5@s.whatsapp.net',
    ]);
    expect(page.nextCursor).toBeNull();
  });

  it('filters by name or JID substring, case and accent insensitively', () => {
    const q = (query: string) => ids(store.listChats({ query, unreadOnly: false, includeArchived: true, limit: 10 }).items);
    expect(q('jose')).toEqual(['c1@s.whatsapp.net']);
    expect(q('PÉREZ')).toEqual(['c1@s.whatsapp.net']);
    expect(q('c3@g')).toEqual(['c3@g.us']);
    expect(q('book club')).toEqual(['c3@g.us']);
    expect(q('%')).toEqual([]);
    expect(q('   ')).toHaveLength(8);
  });

  it('filters by kind, unread and archived', () => {
    expect(ids(store.listChats({ kind: 'group', unreadOnly: false, includeArchived: false, limit: 10 }).items)).toEqual([
      'c3@g.us',
      'c7@g.us',
    ]);
    expect(ids(store.listChats({ unreadOnly: true, includeArchived: false, limit: 10 }).items)).toEqual([
      'c7@g.us',
      'c2@s.whatsapp.net',
    ]);
    expect(ids(store.listChats({ unreadOnly: false, includeArchived: false, limit: 10 }).items)).not.toContain(
      'c4@s.whatsapp.net',
    );
    expect(() => store.listChats({ kind: 'nope' as never, unreadOnly: false, includeArchived: false, limit: 1 })).toThrow(
      StoreError,
    );
  });

  it('paginates with opaque cursors without duplicates or skips', () => {
    const full = ids(store.listChats({ unreadOnly: false, includeArchived: true, limit: 100 }).items);
    for (const limit of [1, 2, 3, 7]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = store.listChats({ unreadOnly: false, includeArchived: true, limit, cursor });
        seen.push(...ids(page.items));
        if (page.nextCursor) expect(page.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor && pages < 50);
      expect(seen).toEqual(full);
      expect(pages).toBe(Math.ceil(full.length / limit));
    }
  });

  it('rejects malformed or foreign cursors', () => {
    const base = { unreadOnly: false, includeArchived: true, limit: 2 };
    expect(() => store.listChats({ ...base, cursor: 'not a cursor!' })).toThrow(
      expect.objectContaining({ code: 'invalid_cursor' }),
    );
    expect(() => store.listChats({ ...base, cursor: Buffer.from('{}').toString('base64url') })).toThrow(StoreError);
    store.apply(messages([msg({ id: 'a', timestamp: at(1) }), msg({ id: 'b', timestamp: at(2) })]));
    const messageCursor = store.listMessages({ chatId: ALICE, limit: 1 }).nextCursor!;
    expect(() => store.listChats({ ...base, cursor: messageCursor })).toThrow(
      expect.objectContaining({ code: 'invalid_cursor' }),
    );
  });
});

describe('messages', () => {
  it('stores messages, creates the chat, advances lastMessageAt without touching unread', () => {
    store.apply({ type: 'chats', chats: [chat({ id: ALICE, name: 'Alice', unreadCount: 1, lastMessageAt: at(1) })] });
    store.apply(messages([msg({ id: 'M1', timestamp: at(5), text: 'hi' })]));
    store.apply(messages([msg({ id: 'G1', chatId: GROUP, senderId: BOB, timestamp: at(2), text: 'group hi' })], 'history'));
    const chats = store.listChats({ unreadOnly: false, includeArchived: true, limit: 10 }).items;
    expect(chats.find((c) => c.id === ALICE)).toMatchObject({ unreadCount: 1, lastMessageAt: at(5), name: 'Alice' });
    expect(chats.find((c) => c.id === GROUP)).toMatchObject({ kind: 'group', unreadCount: 0, lastMessageAt: at(2), name: null });

    store.apply(messages([msg({ id: 'OLD', timestamp: at(0) })], 'history'));
    expect(store.listChats({ query: ALICE, unreadOnly: false, includeArchived: true, limit: 1 }).items[0]?.lastMessageAt).toBe(at(5));
    store.apply(messages([msg({ id: 'R1', kind: 'reaction', text: '👍', timestamp: at(50) })]));
    expect(store.listChats({ query: ALICE, unreadOnly: false, includeArchived: true, limit: 1 }).items[0]?.lastMessageAt).toBe(at(5));
  });

  it('round-trips every field including media JSON and raw payload', () => {
    const m = msg({
      id: 'IMG',
      chatId: GROUP,
      senderId: BOB,
      senderName: 'Bob',
      kind: 'image',
      text: 'caption here',
      timestamp: at(7),
      quotedMessageId: 'Q1',
      media: {
        kind: 'image',
        mimeType: 'image/jpeg',
        fileName: null,
        sizeBytes: 1234,
        sha256: 'ab'.repeat(32),
        durationSeconds: null,
        width: 640,
        height: 480,
        downloadable: true,
      },
    });
    const raw = JSON.stringify({ key: { id: 'IMG' }, message: { imageMessage: { url: 'x', mediaKey: 'k' } } });
    store.apply(messages([{ message: m, raw }]));
    const stored = store.getMessage({ chatId: GROUP, messageId: 'IMG' });
    expect(stored).toEqual({ message: m, raw });
    expect(() => MessageSchema.parse(stored?.message)).not.toThrow();
  });

  it('is idempotent and keeps raw/media when a replay omits them', () => {
    const m = msg({ id: 'M1', text: 'hello', timestamp: at(1), media: null });
    store.apply(messages([{ message: m, raw: '{"v":1}' }]));
    store.apply(messages([{ message: m, raw: '{"v":1}' }]));
    store.apply(messages([{ message: m, raw: null }], 'history'));
    expect(store.listMessages({ chatId: ALICE, limit: 10 }).items).toEqual([m]);
    expect(store.getMessage({ chatId: ALICE, messageId: 'M1' })?.raw).toBe('{"v":1}');
    expect(store.searchMessages({ query: 'hello', limit: 10 }).items).toHaveLength(1);
  });

  it('treats the same id in different chats as different messages', () => {
    store.apply(messages([msg({ id: 'X', text: 'one' }), msg({ id: 'X', chatId: BOB, senderId: BOB, text: 'two' })]));
    expect(store.getMessage({ chatId: ALICE, messageId: 'X' })?.message.text).toBe('one');
    expect(store.getMessage({ chatId: BOB, messageId: 'X' })?.message.text).toBe('two');
  });

  it('skips malformed items but keeps the valid ones in the batch', () => {
    store.apply({
      type: 'messages',
      source: 'history',
      items: [
        { message: msg({ id: 'ok1', timestamp: at(1) }), raw: null },
        { message: msg({ id: 'bad-ts', timestamp: 'yesterday' }), raw: null },
        { message: { ...msg({ id: '' }) }, raw: null },
        { message: msg({ id: 'no-sender', senderId: '' }), raw: null },
        null as never,
        { message: null as never, raw: null },
        { message: msg({ id: 'odd', kind: 'hologram' as never, status: 'teleported' as never, timestamp: at(2) }), raw: 5 as never },
      ],
    });
    const items = store.listMessages({ chatId: ALICE, limit: 10 }).items;
    expect(ids(items)).toEqual(['odd', 'ok1']);
    expect(items[0]).toMatchObject({ kind: 'unknown', status: null });
    expect(store.getMessage({ chatId: ALICE, messageId: 'odd' })?.raw).toBeNull();
  });

  it('normalises partial media objects into the MediaInfo shape', () => {
    store.apply(messages([msg({ id: 'DOC', kind: 'document', media: { kind: 'document', fileName: 'a.pdf' } as never })]));
    expect(store.getMessage({ chatId: ALICE, messageId: 'DOC' })?.message.media).toEqual({
      kind: 'document',
      mimeType: 'application/octet-stream',
      fileName: 'a.pdf',
      sizeBytes: null,
      sha256: null,
      durationSeconds: null,
      width: null,
      height: null,
      downloadable: true,
    });
  });

  it('never downgrades status, edits, or deletion when an older copy is replayed', () => {
    const sent = msg({ id: 'S1', fromMe: true, senderId: ME, status: 'sent', text: 'original', timestamp: at(1) });
    store.apply(messages([sent]));
    store.apply({ type: 'message_update', ref: { chatId: ALICE, messageId: 'S1' }, patch: { status: 'read' } });
    store.apply({
      type: 'message_update',
      ref: { chatId: ALICE, messageId: 'S1' },
      patch: { text: 'edited', editedAt: at(3) },
    });
    store.apply({ type: 'message_update', ref: { chatId: ALICE, messageId: 'S1' }, patch: { deleted: true } });
    store.apply(messages([sent], 'history'));
    expect(store.getMessage({ chatId: ALICE, messageId: 'S1' })?.message).toMatchObject({
      status: 'read',
      text: 'edited',
      editedAt: at(3),
      deleted: true,
    });
    store.apply(messages([{ ...sent, text: 'newer edit', editedAt: at(9) }]));
    expect(store.getMessage({ chatId: ALICE, messageId: 'S1' })?.message).toMatchObject({ text: 'newer edit', editedAt: at(9) });
  });
});

describe('message_update', () => {
  const ref = { chatId: ALICE, messageId: 'U1' };
  beforeEach(() => {
    store.apply(messages([msg({ id: 'U1', fromMe: true, senderId: ME, status: 'pending', text: 'pineapple pizza', timestamp: at(1) })]));
  });
  const get = () => store.getMessage(ref)!.message;

  it('advances status monotonically', () => {
    store.apply({ type: 'message_update', ref, patch: { status: 'sent' } });
    expect(get().status).toBe('sent');
    store.apply({ type: 'message_update', ref, patch: { status: 'read' } });
    store.apply({ type: 'message_update', ref, patch: { status: 'delivered' } });
    expect(get().status).toBe('read');
    store.apply({ type: 'message_update', ref, patch: { status: 'played' } });
    expect(get().status).toBe('played');
  });

  it('marks failures that happen before delivery', () => {
    store.apply({ type: 'message_update', ref, patch: { status: 'failed' } });
    expect(get().status).toBe('failed');
    store.apply({ type: 'message_update', ref, patch: { status: 'delivered' } });
    expect(get().status).toBe('delivered');
    store.apply({ type: 'message_update', ref, patch: { status: 'failed' } });
    expect(get().status).toBe('delivered');
  });

  it('edits text and keeps the search index in sync', () => {
    store.apply({ type: 'message_update', ref, patch: { text: 'mushroom risotto', editedAt: at(2) } });
    expect(get()).toMatchObject({ text: 'mushroom risotto', editedAt: at(2) });
    expect(store.searchMessages({ query: 'pineapple', limit: 5 }).items).toEqual([]);
    expect(ids(store.searchMessages({ query: 'risotto', limit: 5 }).items.map((r) => r.message))).toEqual(['U1']);
    store.apply({ type: 'message_update', ref, patch: { text: null } });
    expect(store.searchMessages({ query: 'risotto', limit: 5 }).items).toEqual([]);
    store.apply({ type: 'message_update', ref, patch: { editedAt: null } });
    expect(get().editedAt).toBeNull();
  });

  it('marks deletion without discarding text unless told to', () => {
    store.apply({ type: 'message_update', ref, patch: { deleted: true } });
    expect(get()).toMatchObject({ deleted: true, text: 'pineapple pizza' });
    store.apply({ type: 'message_update', ref, patch: { deleted: true, text: null } });
    expect(get()).toMatchObject({ deleted: true, text: null });
  });

  it('ignores unknown messages, empty patches, and malformed fields', () => {
    const before = get();
    store.apply({ type: 'message_update', ref: { chatId: ALICE, messageId: 'nope' }, patch: { status: 'read' } });
    store.apply({ type: 'message_update', ref, patch: {} });
    store.apply({
      type: 'message_update',
      ref,
      patch: { status: 'bogus', text: 42, editedAt: 'garbage', deleted: 'yes' } as never,
    });
    store.apply({ type: 'message_update', ref: null as never, patch: { status: 'read' } });
    store.apply({ type: 'message_update', ref, patch: null as never });
    expect(get()).toEqual(before);
    expect(store.getMessage({ chatId: ALICE, messageId: 'nope' })).toBeNull();
  });
});

describe('transactions', () => {
  it('rolls back a whole batch when processing fails midway', () => {
    store.apply(messages([msg({ id: 'pre', timestamp: at(0) })]));
    const exploding = {
      get message(): Message {
        throw new Error('boom');
      },
      raw: null,
    };
    expect(() =>
      store.apply({
        type: 'messages',
        source: 'history',
        items: [
          { message: msg({ id: 'a1', timestamp: at(1) }), raw: null },
          { message: msg({ id: 'a2', chatId: BOB, senderId: BOB, timestamp: at(2) }), raw: null },
          exploding,
        ],
      }),
    ).toThrow('boom');
    expect(ids(store.listMessages({ chatId: ALICE, limit: 10 }).items)).toEqual(['pre']);
    expect(store.listChats({ unreadOnly: false, includeArchived: true, limit: 10 }).items.map((c) => c.id)).toEqual([ALICE]);

    store.apply(messages([msg({ id: 'after', timestamp: at(3) })]));
    expect(ids(store.listMessages({ chatId: ALICE, limit: 10 }).items)).toEqual(['after', 'pre']);
  });

  it('applies a large history batch atomically', () => {
    const batch = Array.from({ length: 2000 }, (_, i) => msg({ id: `H${i}`, timestamp: at(i), text: `bulk ${i}` }));
    store.apply(messages(batch, 'history'));
    expect(store.listMessages({ chatId: ALICE, limit: 1 }).items[0]?.id).toBe('H1999');
    expect(store.searchMessages({ query: 'bulk', limit: 1 }).nextCursor).not.toBeNull();
  });
});

describe('listMessages', () => {
  beforeEach(() => {
    const items: Message[] = [];
    for (let i = 0; i < 10; i += 1) items.push(msg({ id: `m${i}`, timestamp: at(i * 10), text: `message ${i}` }));
    items.push(msg({ id: 'tieA', timestamp: at(50) }), msg({ id: 'tieB', timestamp: at(50) }));
    items.push(msg({ id: 'other', chatId: BOB, senderId: BOB, timestamp: at(55) }));
    store.apply(messages(items));
  });

  const walk = (query: { before?: string; after?: string }, limit: number) => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let guard = 0;
    do {
      const page = store.listMessages({ chatId: ALICE, ...query, limit, cursor });
      expect(page.items.length).toBeLessThanOrEqual(limit);
      seen.push(...ids(page.items));
      cursor = page.nextCursor ?? undefined;
      guard += 1;
    } while (cursor && guard < 100);
    return seen;
  };

  it('lists newest first with an id tiebreak, scoped to the chat', () => {
    expect(walk({}, 100)).toEqual(['m9', 'm8', 'm7', 'm6', 'tieB', 'tieA', 'm5', 'm4', 'm3', 'm2', 'm1', 'm0']);
  });

  it('pages through ties without duplicates or skips at every page size', () => {
    const full = walk({}, 100);
    for (const limit of [1, 2, 3, 5, 11, 12]) expect(walk({}, limit)).toEqual(full);
    expect(store.listMessages({ chatId: ALICE, limit: 12 }).nextCursor).toBeNull();
  });

  it('applies exclusive before/after bounds, alone, together, and with cursors', () => {
    expect(walk({ before: at(30) }, 2)).toEqual(['m2', 'm1', 'm0']);
    expect(walk({ after: at(60) }, 2)).toEqual(['m9', 'm8', 'm7']);
    expect(walk({ after: at(20), before: at(60) }, 2)).toEqual(['tieB', 'tieA', 'm5', 'm4', 'm3']);
    expect(walk({ after: at(90) }, 5)).toEqual([]);
    expect(walk({ before: '2026-01-01T05:00:00+05:00' }, 5)).toEqual([]);
  });

  it('returns an empty page for unknown chats and validates inputs', () => {
    expect(store.listMessages({ chatId: 'nobody@s.whatsapp.net', limit: 5 })).toEqual({ items: [], nextCursor: null });
    expect(() => store.listMessages({ chatId: ALICE, before: 'soon', limit: 5 })).toThrow(
      expect.objectContaining({ code: 'invalid_argument' }),
    );
    expect(() => store.listMessages({ chatId: ALICE, limit: 5, cursor: '!!' })).toThrow(
      expect.objectContaining({ code: 'invalid_cursor' }),
    );
  });

  it('caps extreme limits defensively', () => {
    const many = Array.from({ length: MAX_PAGE_SIZE + 20 }, (_, i) =>
      msg({ id: `x${String(i).padStart(4, '0')}`, chatId: GROUP, timestamp: at(i) }),
    );
    store.apply(messages(many));
    expect(store.listMessages({ chatId: GROUP, limit: 1_000_000 }).items).toHaveLength(MAX_PAGE_SIZE);
    expect(store.listMessages({ chatId: GROUP, limit: 0 }).items).toHaveLength(1);
    expect(store.listMessages({ chatId: GROUP, limit: Number.NaN }).items.length).toBeGreaterThan(0);
  });
});

describe('searchMessages', () => {
  const IMAGE = {
    kind: 'image' as const,
    mimeType: 'image/png',
    fileName: null,
    sizeBytes: 10,
    sha256: null,
    durationSeconds: null,
    width: null,
    height: null,
    downloadable: true,
  };

  beforeEach(() => {
    store.apply(
      messages([
        msg({ id: 's1', timestamp: at(1), text: 'Lunch at the café tomorrow?' }),
        msg({ id: 's2', timestamp: at(2), text: 'Sure, lunch sounds great', fromMe: true, senderId: ME }),
        msg({ id: 's3', chatId: GROUP, senderId: BOB, timestamp: at(3), text: 'Group lunch photo', kind: 'image', media: IMAGE }),
        msg({ id: 's4', chatId: GROUP, senderId: ALICE, timestamp: at(4), text: 'The quarterly report is attached' }),
        msg({ id: 's5', chatId: BOB, senderId: BOB, timestamp: at(5), text: 'reporting for duty: AND OR NOT "quotes" (parens) col:val' }),
        msg({ id: 's6', chatId: BOB, senderId: BOB, timestamp: at(6), text: null, kind: 'sticker' }),
      ]),
    );
  });

  const search = (query: string, extra: Record<string, unknown> = {}) =>
    store.searchMessages({ query, limit: 50, ...extra }).items.map((r) => r.message.id);

  it('matches words across chats newest first', () => {
    expect(search('lunch')).toEqual(['s3', 's2', 's1']);
    expect(search('LUNCH great')).toEqual(['s2']);
    expect(search('cafe')).toEqual(['s1']);
    expect(search('nothing-like-this')).toEqual([]);
  });

  it('supports quoted phrases and prefixes', () => {
    expect(search('"lunch sounds"')).toEqual(['s2']);
    expect(search('"sounds lunch"')).toEqual([]);
    expect(search('report*')).toEqual(['s5', 's4']);
    expect(search('report')).toEqual(['s4']);
    expect(search('"quarterly rep"*')).toEqual(['s4']);
  });

  it('applies chat, sender, time, and media filters', () => {
    expect(search('lunch', { chatId: GROUP })).toEqual(['s3']);
    expect(search('lunch', { senderId: ME })).toEqual(['s2']);
    expect(search('lunch', { after: at(1) })).toEqual(['s3', 's2']);
    expect(search('lunch', { before: at(3) })).toEqual(['s2', 's1']);
    expect(search('lunch', { hasMedia: true })).toEqual(['s3']);
    expect(search('lunch', { hasMedia: false })).toEqual(['s2', 's1']);
    expect(search('lunch', { chatId: ALICE, senderId: ALICE, before: at(5), after: at(0) })).toEqual(['s1']);
  });

  it('returns highlighted snippets', () => {
    const [result] = store.searchMessages({ query: 'quarterly', limit: 1 }).items;
    expect(result?.snippet).toBe('The **quarterly** report is attached');
    const long = 'word '.repeat(60) + 'needle ' + 'word '.repeat(60);
    store.apply(messages([msg({ id: 'long', timestamp: at(9), text: long })]));
    const snippet = store.searchMessages({ query: 'needle', limit: 1 }).items[0]!.snippet;
    expect(snippet).toContain('**needle**');
    expect(snippet).toContain('…');
    expect(snippet.length).toBeLessThan(long.length);
  });

  it('treats FTS syntax and special characters in user queries as plain text', () => {
    const nasty = [
      'AND',
      'OR',
      'NOT',
      'NEAR(a b)',
      '"',
      '"unclosed phrase',
      '""',
      '*',
      '**',
      'col:val',
      'text:lunch',
      '(parens)',
      '-lunch',
      '+lunch',
      '^lunch',
      "it's",
      'a"b',
      '\\',
      '\u0000lunch',
      ';DROP TABLE messages;--',
      '🙂',
      '%_',
      '{lunch}',
    ];
    for (const query of nasty) expect(() => store.searchMessages({ query, limit: 5 })).not.toThrow();
    expect(search('text:lunch')).toEqual([]);
    expect(search('col:val')).toEqual(['s5']);
    expect(search('(parens)')).toEqual(['s5']);
    expect(search('AND OR NOT')).toEqual(['s5']);
    expect(search('"quotes"')).toEqual(['s5']);
    expect(search('-lunch')).toEqual(['s3', 's2', 's1']);
    expect(search('\u0000lunch')).toEqual(['s3', 's2', 's1']);
    expect(search('"unclosed lunch')).toEqual([]);
    expect(store.searchMessages({ query: '  " * ', limit: 5 })).toEqual({ items: [], nextCursor: null });
    expect(store.listMessages({ chatId: BOB, limit: 10 }).items).toHaveLength(2);
  });

  it('paginates with cursors across chats without duplicates', () => {
    for (let i = 0; i < 7; i += 1) {
      store.apply(messages([msg({ id: `p${i}`, chatId: i % 2 ? GROUP : BOB, senderId: BOB, timestamp: at(20), text: 'paging test' })]));
    }
    const full = search('paging');
    expect(full).toHaveLength(7);
    for (const limit of [1, 2, 3]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = store.searchMessages({ query: 'paging', limit, cursor });
        seen.push(...page.items.map((r) => `${r.message.id}`));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen).toEqual(full);
    }
    const chatCursor = store.listChats({ unreadOnly: false, includeArchived: true, limit: 1 }).nextCursor!;
    expect(() => store.searchMessages({ query: 'paging', limit: 1, cursor: chatCursor })).toThrow(
      expect.objectContaining({ code: 'invalid_cursor' }),
    );
  });
});

describe('buildFtsQuery', () => {
  it('quotes every term and keeps phrases and prefixes', () => {
    expect(buildFtsQuery('hello world')).toBe('"hello" "world"');
    expect(buildFtsQuery('"hello world" foo*')).toBe('"hello world" "foo"*');
    expect(buildFtsQuery('"a phrase"*')).toBe('"a phrase"*');
    expect(buildFtsQuery('NEAR(a b)')).toBe('"NEAR(a" "b)"');
    expect(buildFtsQuery('a"b')).toBe('"a" "b"');
    expect(buildFtsQuery('mid*dle')).toBe('"mid dle"');
    expect(buildFtsQuery('  ')).toBeNull();
    expect(buildFtsQuery('" * - "')).toBeNull();
  });
});

describe('searchContacts', () => {
  beforeEach(() => {
    store.apply({
      type: 'contacts',
      contacts: [
        contact({ id: ALICE, phoneJid: ALICE, lid: '111111111111111@lid', name: 'Alice Smith', pushName: 'Ali' }),
        contact({ id: BOB, phoneJid: BOB, name: null, pushName: 'Bobby B', isBusiness: true }),
        contact({ id: '222222222222222@lid', lid: '222222222222222@lid', name: 'Zoë Lid-only' }),
        contact({ id: '15550000009@s.whatsapp.net', name: 'Malice Cooper' }),
      ],
    });
  });
  const find = (q: string, limit = 10) => ids(store.searchContacts(q, limit));

  it('matches name, push name, JIDs, and LIDs case and accent insensitively', () => {
    expect(find('smith')).toEqual([ALICE]);
    expect(find('bobby')).toEqual([BOB]);
    expect(find('zoe')).toEqual(['222222222222222@lid']);
    expect(find('111111111111111@lid')).toEqual([ALICE]);
    expect(find('@lid')).toHaveLength(2);
    expect(find('nobody')).toEqual([]);
    expect(find('   ')).toEqual([]);
  });

  it('matches phone digits regardless of formatting', () => {
    expect(find('+1 (555) 000-0002')).toEqual([BOB]);
    expect(find('5550000009')).toEqual(['15550000009@s.whatsapp.net']);
    expect(find('555').length).toBe(3);
  });

  it('ranks exact and prefix name matches ahead of substrings, and honours limit', () => {
    expect(find('alice')).toEqual([ALICE, '15550000009@s.whatsapp.net']);
    expect(find('ali')).toEqual([ALICE, '15550000009@s.whatsapp.net']);
    expect(find('alice', 1)).toEqual([ALICE]);
  });

  it('merges partial updates without erasing known fields', () => {
    store.apply({ type: 'contacts', contacts: [contact({ id: ALICE, pushName: 'Ally' })] });
    const [alice] = store.searchContacts('ally', 1);
    expect(alice).toEqual({
      id: ALICE,
      phoneJid: ALICE,
      lid: '111111111111111@lid',
      name: 'Alice Smith',
      pushName: 'Ally',
      isBusiness: false,
    });
    expect(() => ContactSchema.parse(alice)).not.toThrow();
    expect(find('ali ')).toEqual([ALICE, '15550000009@s.whatsapp.net']);
    expect(store.searchContacts('bobby', 1)[0]?.isBusiness).toBe(true);
  });
});

describe('getMessage and getContext', () => {
  beforeEach(() => {
    const items: TransportMessage[] = [];
    for (let i = 0; i < 8; i += 1) {
      items.push({ message: msg({ id: `c${i}`, timestamp: at(i), text: `ctx ${i}` }), raw: `{"n":${i}}` });
    }
    items.push({ message: msg({ id: 'c3b', timestamp: at(3) }), raw: null });
    items.push({ message: msg({ id: 'elsewhere', chatId: BOB, senderId: BOB, timestamp: at(4) }), raw: null });
    store.apply(messages(items));
  });

  it('returns the message with its raw payload, or null', () => {
    expect(store.getMessage({ chatId: ALICE, messageId: 'c2' })).toMatchObject({ message: { id: 'c2', text: 'ctx 2' }, raw: '{"n":2}' });
    expect(store.getMessage({ chatId: ALICE, messageId: 'c3b' })?.raw).toBeNull();
    expect(store.getMessage({ chatId: BOB, messageId: 'c2' })).toBeNull();
    expect(store.getMessage({ chatId: '', messageId: '' })).toBeNull();
  });

  it('returns chronological neighbours in the same chat, excluding the target', () => {
    const ctx = store.getContext({ chatId: ALICE, messageId: 'c4' }, 3, 2);
    expect(ids(ctx.before)).toEqual(['c2', 'c3', 'c3b']);
    expect(ids(ctx.after)).toEqual(['c5', 'c6']);
    const tie = store.getContext({ chatId: ALICE, messageId: 'c3' }, 1, 1);
    expect(ids(tie.before)).toEqual(['c2']);
    expect(ids(tie.after)).toEqual(['c3b']);
  });

  it('stops at the chat boundaries and honours zero counts', () => {
    expect(store.getContext({ chatId: ALICE, messageId: 'c0' }, 5, 2)).toMatchObject({ before: [] });
    expect(ids(store.getContext({ chatId: ALICE, messageId: 'c7' }, 2, 5).after)).toEqual([]);
    expect(ids(store.getContext({ chatId: ALICE, messageId: 'c1' }, 50, 0).before)).toEqual(['c0']);
    expect(store.getContext({ chatId: ALICE, messageId: 'c4' }, 0, 0)).toEqual({ before: [], after: [] });
    expect(store.getContext({ chatId: BOB, messageId: 'elsewhere' }, 5, 5)).toEqual({ before: [], after: [] });
    expect(store.getContext({ chatId: ALICE, messageId: 'missing' }, 5, 5)).toEqual({ before: [], after: [] });
    expect(store.getContext({ chatId: ALICE, messageId: 'c4' }, -3, 1e9).after).toHaveLength(3);
  });
});

describe('attachStore', () => {
  it('persists fake transport traffic and isolates apply errors', async () => {
    const transport = new FakeWhatsAppTransport({ paired: true, accountId: ME, now: () => new Date(at(30)) });
    const errors: unknown[] = [];
    const detach = attachStore(store, transport, (error) => errors.push(error));
    await transport.connect();
    transport.upsertChats([chat({ id: ALICE, name: 'Alice' })]);
    transport.receive([msg({ id: 'in1', text: 'ping', timestamp: at(29) })]);
    const sent = await transport.sendText({ chatId: ALICE, text: 'pong', replyTo: { chatId: ALICE, messageId: 'in1' } });
    expect(ids(store.listMessages({ chatId: ALICE, limit: 10 }).items)).toEqual([sent.message.id, 'in1']);
    expect(store.getMessage({ chatId: ALICE, messageId: sent.message.id })?.message).toEqual(sent.message);

    store.close();
    transport.receive([msg({ id: 'in2', timestamp: at(31) })]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(StoreError);
    detach();
  });
});

describe('identity merging (LID and phone JID)', () => {
  const LID = '333333333333333@lid';
  const all = (q = '') => store.listChats({ query: q || undefined, unreadOnly: false, includeArchived: true, limit: 50 }).items;

  it('folds a LID-keyed contact, chat and messages into the phone JID once the mapping is learned', () => {
    store.apply({ type: 'contacts', contacts: [contact({ id: LID, lid: LID, pushName: 'Carol' })] });
    store.apply({ type: 'chats', chats: [chat({ id: LID, unreadCount: 3, lastMessageAt: at(5) })] });
    store.apply(messages([msg({ id: 'L1', chatId: LID, senderId: LID, text: 'from the lid era', timestamp: at(5) })]));
    store.apply(
      messages([msg({ id: 'G1', chatId: GROUP, senderId: LID, text: 'group hello', timestamp: at(6) })]),
    );
    expect(store.searchContacts('carol', 5)).toHaveLength(1);

    store.apply({ type: 'contacts', contacts: [contact({ id: ALICE, phoneJid: ALICE, lid: LID, name: 'Carol Saved' })] });
    store.apply(messages([msg({ id: 'P1', chatId: ALICE, senderId: ALICE, text: 'from the phone era', timestamp: at(7) })]));

    expect(store.searchContacts('carol', 5)).toEqual([
      { id: ALICE, phoneJid: ALICE, lid: LID, name: 'Carol Saved', pushName: 'Carol', isBusiness: false },
    ]);
    expect(store.searchContacts(LID, 5).map((c) => c.id)).toEqual([ALICE]);
    expect(all().map((c) => c.id)).toEqual([ALICE, GROUP]);
    expect(all().find((c) => c.id === ALICE)).toMatchObject({ unreadCount: 3, lastMessageAt: at(7), name: 'Carol Saved' });
    expect(ids(store.listMessages({ chatId: ALICE, limit: 10 }).items)).toEqual(['P1', 'L1']);
    expect(store.listMessages({ chatId: LID, limit: 10 }).items).toEqual([]);
    expect(store.getMessage({ chatId: GROUP, messageId: 'G1' })?.message.senderId).toBe(ALICE);
    expect(ids(store.searchMessages({ query: 'era', limit: 10 }).items.map((r) => r.message))).toEqual(['P1', 'L1']);
    expect(store.searchMessages({ query: 'era', senderId: ALICE, limit: 10 }).items).toHaveLength(2);
  });

  it('keeps the phone row when a LID-keyed update arrives later, without duplicating messages', () => {
    store.apply({ type: 'contacts', contacts: [contact({ id: ALICE, phoneJid: ALICE, lid: LID, name: 'Alice' })] });
    store.apply(messages([msg({ id: 'X', chatId: ALICE, text: 'same message' })]));
    store.apply(messages([msg({ id: 'X', chatId: LID, senderId: LID, text: 'same message' })]));
    store.apply({ type: 'contacts', contacts: [contact({ id: LID, lid: LID, pushName: 'Ali' })] });

    expect(store.searchContacts('ali', 5)).toEqual([
      { id: ALICE, phoneJid: ALICE, lid: LID, name: 'Alice', pushName: 'Ali', isBusiness: false },
    ]);
    expect(ids(store.listMessages({ chatId: ALICE, limit: 10 }).items)).toEqual(['X']);
    expect(store.searchMessages({ query: 'same', limit: 10 }).items).toHaveLength(1);
  });

  it('falls back to the contact name for unnamed direct chats', () => {
    store.apply(messages([msg({ id: 'M', chatId: BOB, senderId: BOB, timestamp: at(1) })]));
    expect(all()[0]?.name).toBeNull();
    store.apply({ type: 'contacts', contacts: [contact({ id: BOB, phoneJid: BOB, pushName: 'Bobby' })] });
    expect(all()[0]?.name).toBe('Bobby');
    expect(all('bobby').map((c) => c.id)).toEqual([BOB]);
  });

  it('hides status@broadcast from chat lists and global search unless asked', () => {
    store.apply(messages([msg({ id: 'S', chatId: 'status@broadcast', senderId: BOB, text: 'story time' })]));
    expect(all()).toEqual([]);
    expect(ids(store.listChats({ kind: 'broadcast', unreadOnly: false, includeArchived: true, limit: 5 }).items)).toEqual([
      'status@broadcast',
    ]);
    expect(store.searchMessages({ query: 'story', limit: 5 }).items).toEqual([]);
    expect(store.searchMessages({ query: 'story', chatId: 'status@broadcast', limit: 5 }).items).toHaveLength(1);
  });
});
