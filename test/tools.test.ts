import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConnectionStatus, Message as MessageSchema, type Message } from '../src/contract/models.js';
import { TOOL_CONTRACTS } from '../src/contract/tools.js';
import { MediaFetchError, type MediaFetcher } from '../src/media/fetch.js';
import { FakeWhatsAppTransport } from '../src/transport/fake.js';
import { connectClient, startApp, type Running } from './helpers.js';

const ALICE = '15550000001@s.whatsapp.net';
const BOB = '15550000002@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const BASE = Date.parse('2026-12-01T10:00:00.000Z');
const at = (minutes: number) => new Date(BASE + minutes * 60_000).toISOString();
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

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

type Result = Awaited<ReturnType<Client['callTool']>>;
const out = <T = Record<string, unknown>>(result: Result) => {
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return result.structuredContent as T;
};
const errorText = (result: Result) => {
  expect(result.isError).toBe(true);
  return (result.content as Array<{ type: string; text: string }>).map((c) => c.text).join(' ');
};

let dataDir: string;
let running: Running | undefined;
const clients: Client[] = [];

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'wa-tools-'));
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  await running?.close();
  running = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

async function boot(
  options: { transport?: FakeWhatsAppTransport; readOnly?: boolean; mode?: 'legacy' | 'auto'; fetchMedia?: MediaFetcher; mediaMaxBytes?: number } = {},
) {
  const transport = options.transport ?? new FakeWhatsAppTransport({ paired: true });
  if (!options.transport) await transport.connect();
  running = await startApp(transport, {
    readOnly: options.readOnly,
    dataDir,
    fetchMedia: options.fetchMedia,
    mediaMaxBytes: options.mediaMaxBytes,
  });
  const client = await connectClient(running.mcpUrl, { mode: options.mode });
  clients.push(client);
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  return { transport, client, call, store: running.store };
}

function seed(transport: FakeWhatsAppTransport) {
  transport.upsertChats([
    { id: ALICE, kind: 'direct', name: 'Alice', unreadCount: 2, lastMessageAt: null, archived: false, pinned: false, mutedUntil: null },
    { id: GROUP, kind: 'group', name: 'Family', unreadCount: 0, lastMessageAt: null, archived: false, pinned: true, mutedUntil: null },
    { id: BOB, kind: 'direct', name: 'Bob', unreadCount: 0, lastMessageAt: null, archived: true, pinned: false, mutedUntil: null },
    { id: 'status@broadcast', kind: 'broadcast', name: null, unreadCount: 5, lastMessageAt: null, archived: false, pinned: false, mutedUntil: null },
  ]);
  transport.receive(
    [
      msg({ id: 'A1', text: 'Lunch tomorrow at the café?', timestamp: at(1) }),
      msg({ id: 'A2', text: 'Bring the slides', timestamp: at(2) }),
      msg({ id: 'A3', fromMe: true, senderId: '10000000000@s.whatsapp.net', text: 'Sure, lunch works', timestamp: at(3), quotedMessageId: 'A1' }),
      msg({ id: 'A4', text: 'See you then', timestamp: at(4) }),
      msg({ id: 'A5', text: 'lunch place link', timestamp: at(5) }),
      msg({ id: 'G1', chatId: GROUP, senderId: BOB, senderName: 'Bob', text: 'Family lunch Sunday', timestamp: at(6) }),
      msg({ id: 'S1', chatId: 'status@broadcast', senderId: BOB, text: 'my lunch status', timestamp: at(7) }),
    ],
    { source: 'history' },
  );
  transport.receive(
    [
      msg({
        id: 'IMG1',
        kind: 'image',
        text: 'photo caption',
        timestamp: at(8),
        media: {
          kind: 'image',
          mimeType: 'image/png',
          fileName: null,
          sizeBytes: PNG_1X1.byteLength,
          sha256: null,
          durationSeconds: null,
          width: 1,
          height: 1,
          downloadable: true,
        },
      }),
    ],
    { media: [{ mimeType: 'image/png', fileName: null, data: new Uint8Array(PNG_1X1) }] },
  );
}

describe.each(['legacy', 'auto'] as const)('MCP tools over HTTP (%s era)', (mode) => {
  it('lists all 11 tools and reads chats, messages, search and context from the store', async () => {
    const { transport, client, call } = await boot({ mode });
    expect(client.getProtocolEra()).toBe(mode === 'auto' ? 'modern' : 'legacy');
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(TOOL_CONTRACTS.map((t) => t.name).sort());
    seed(transport);

    const chats = out<{ chats: Array<{ id: string; lastMessageAt: string | null }>; nextCursor: string | null }>(
      await call('whatsapp_list_chats'),
    );
    expect(chats.chats.map((c) => c.id)).toEqual([GROUP, ALICE]);
    expect(chats.chats[1]?.lastMessageAt).toBe(at(8));
    expect(chats.nextCursor).toBeNull();

    const messages = out<{ messages: Message[]; nextCursor: string | null }>(
      await call('whatsapp_list_messages', { chatId: ALICE, limit: 3 }),
    );
    expect(messages.messages.map((m) => m.id)).toEqual(['IMG1', 'A5', 'A4']);
    for (const m of messages.messages) expect(() => MessageSchema.parse(m)).not.toThrow();
    expect(messages.messages[0]).not.toHaveProperty('raw');

    const search = out<{ results: Array<{ message: Message; snippet: string }> }>(
      await call('whatsapp_search_messages', { query: 'lunch' }),
    );
    expect(search.results.map((r) => r.message.id)).toEqual(['G1', 'A5', 'A3', 'A1']);
    expect(search.results[0]?.snippet).toContain('**lunch**');

    const got = out<{ message: Message; quoted: Message | null; before: Message[]; after: Message[] }>(
      await call('whatsapp_get_message', { chatId: ALICE, messageId: 'A3', contextBefore: 1, contextAfter: 2 }),
    );
    expect(got.message.id).toBe('A3');
    expect(got.quoted?.id).toBe('A1');
    expect(got.before.map((m) => m.id)).toEqual(['A2']);
    expect(got.after.map((m) => m.id)).toEqual(['A4', 'A5']);
  });

  it('sends text and media, and downloads media back', async () => {
    const { transport, call, store } = await boot({ mode });
    seed(transport);

    const sent = out<{ message: Message }>(
      await call('whatsapp_send_text', { chatId: ALICE, text: 'On my way', replyTo: 'A4' }),
    );
    expect(sent.message).toMatchObject({ chatId: ALICE, fromMe: true, text: 'On my way', quotedMessageId: 'A4' });
    expect(store.getMessage({ chatId: ALICE, messageId: sent.message.id })?.message.text).toBe('On my way');

    const media = out<{ message: Message }>(
      await call('whatsapp_send_media', {
        chatId: GROUP,
        kind: 'image',
        caption: 'a pixel',
        source: { type: 'base64', data: PNG_1X1.toString('base64'), mimeType: 'image/png', fileName: 'pixel.png' },
      }),
    );
    expect(media.message).toMatchObject({ chatId: GROUP, kind: 'image', text: 'a pixel' });
    expect(media.message.media).toMatchObject({ mimeType: 'image/png', fileName: 'pixel.png', sizeBytes: PNG_1X1.byteLength });

    const download = await call('whatsapp_download_media', { chatId: GROUP, messageId: media.message.id });
    const body = out<{ inline: boolean; dataBase64: string; savedPath: string | null }>(download);
    expect(body).toMatchObject({ inline: true, savedPath: null });
    expect(Buffer.from(body.dataBase64, 'base64').equals(PNG_1X1)).toBe(true);
    expect(download.content).toContainEqual({ type: 'image', data: PNG_1X1.toString('base64'), mimeType: 'image/png' });
  });
});

describe('pairing and session tools', () => {
  it('returns the QR challenge with a scannable PNG image block', async () => {
    const transport = new FakeWhatsAppTransport();
    const { call } = await boot({ transport });
    const result = await call('whatsapp_start_pairing', { method: 'qr' });
    const body = out<{ status: ConnectionStatus; challenge: { method: string; qr: string } }>(result);
    expect(body.status.state).toBe('awaiting_pairing');
    expect(body.challenge.method).toBe('qr');
    const blocks = result.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    expect(blocks[0]?.type).toBe('text');
    expect(JSON.parse(blocks[0]!.text!)).toEqual(body);
    const image = blocks.find((b) => b.type === 'image');
    expect(image?.mimeType).toBe('image/png');
    const png = Buffer.from(image!.data!, 'base64');
    expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(png.byteLength).toBeGreaterThan(200);

    transport.completePairing();
    const again = await call('whatsapp_start_pairing', {});
    expect(out<{ challenge: unknown }>(again).challenge).toBeNull();
    expect((again.content as Array<{ type: string }>).some((b) => b.type === 'image')).toBe(false);
  });

  it('returns an 8-character phone code without an image, and requires phoneNumber', async () => {
    const transport = new FakeWhatsAppTransport();
    const { call } = await boot({ transport });
    expect(errorText(await call('whatsapp_start_pairing', { method: 'phone_code' }))).toMatch(/^invalid_argument: phoneNumber/);
    const result = await call('whatsapp_start_pairing', { method: 'phone_code', phoneNumber: '15551234567' });
    const body = out<{ challenge: { method: string; code: string } }>(result);
    expect(body.challenge).toMatchObject({ method: 'phone_code', code: 'FAKE1234' });
    expect(body.challenge.code).toHaveLength(8);
    expect((result.content as Array<{ type: string }>).map((b) => b.type)).toEqual(['text']);
  });

  it('logs out only with confirm: true', async () => {
    const { call } = await boot();
    expect((await call('whatsapp_logout', {})).isError).toBe(true);
    expect((await call('whatsapp_logout', { confirm: false })).isError).toBe(true);
    expect(out<{ status: ConnectionStatus }>(await call('whatsapp_get_status')).status.state).toBe('connected');
    const done = out<{ status: ConnectionStatus }>(await call('whatsapp_logout', { confirm: true }));
    expect(done.status).toMatchObject({ state: 'logged_out', account: null });
    expect(errorText(await call('whatsapp_send_text', { chatId: ALICE, text: 'hi' }))).toMatch(/^not_connected: /);
  });

  it('hides the send tools in read-only mode', async () => {
    const { client, call } = await boot({ readOnly: true });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toHaveLength(9);
    expect(names).not.toContain('whatsapp_send_text');
    expect(names).not.toContain('whatsapp_send_media');
    await expect(call('whatsapp_send_text', { chatId: ALICE, text: 'hi' })).rejects.toThrow(/not found/);
  });
});

describe('reading tools', () => {
  it('pages chats, messages and search results with cursors', async () => {
    const { transport, call } = await boot();
    seed(transport);

    const first = out<{ chats: Array<{ id: string }>; nextCursor: string }>(
      await call('whatsapp_list_chats', { includeArchived: true, limit: 2 }),
    );
    expect(first.chats.map((c) => c.id)).toEqual([GROUP, ALICE]);
    const second = out<{ chats: Array<{ id: string }>; nextCursor: string | null }>(
      await call('whatsapp_list_chats', { includeArchived: true, limit: 2, cursor: first.nextCursor }),
    );
    expect(second.chats.map((c) => c.id)).toEqual([BOB]);
    expect(second.nextCursor).toBeNull();

    const seen: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = out<{ messages: Message[]; nextCursor: string | null }>(
        await call('whatsapp_list_messages', { chatId: ALICE, limit: 2, ...(cursor ? { cursor } : {}) }),
      );
      seen.push(...page.messages.map((m) => m.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(['IMG1', 'A5', 'A4', 'A3', 'A2', 'A1']);

    const bounded = out<{ messages: Message[] }>(
      await call('whatsapp_list_messages', { chatId: ALICE, after: at(1), before: '2026-12-01T05:04:00-05:00' }),
    );
    expect(bounded.messages.map((m) => m.id)).toEqual(['A3', 'A2']);

    const s1 = out<{ results: Array<{ message: Message }>; nextCursor: string }>(
      await call('whatsapp_search_messages', { query: 'lunch', chatId: ALICE, limit: 1 }),
    );
    const s2 = out<{ results: Array<{ message: Message }>; nextCursor: string | null }>(
      await call('whatsapp_search_messages', { query: 'lunch', chatId: ALICE, limit: 5, cursor: s1.nextCursor }),
    );
    expect([...s1.results, ...s2.results].map((r) => r.message.id)).toEqual(['A5', 'A3', 'A1']);
    expect(s2.nextCursor).toBeNull();

    const media = out<{ results: Array<{ message: Message }> }>(
      await call('whatsapp_search_messages', { query: 'photo', hasMedia: true }),
    );
    expect(media.results.map((r) => r.message.id)).toEqual(['IMG1']);
  });

  it('filters chats and hides the status broadcast unless asked', async () => {
    const { transport, call } = await boot();
    seed(transport);
    const ids = async (args: Record<string, unknown>) =>
      out<{ chats: Array<{ id: string }> }>(await call('whatsapp_list_chats', args)).chats.map((c) => c.id);
    expect(await ids({ query: 'fam' })).toEqual([GROUP]);
    expect(await ids({ kind: 'direct', includeArchived: true })).toEqual([ALICE, BOB]);
    expect(await ids({ unreadOnly: true })).toEqual([ALICE]);
    expect(await ids({ kind: 'broadcast' })).toEqual(['status@broadcast']);
    const statusSearch = out<{ results: Array<{ message: Message }> }>(
      await call('whatsapp_search_messages', { query: 'status' }),
    );
    expect(statusSearch.results).toEqual([]);
    const explicit = out<{ results: Array<{ message: Message }> }>(
      await call('whatsapp_search_messages', { query: 'status', chatId: 'status@broadcast' }),
    );
    expect(explicit.results.map((r) => r.message.id)).toEqual(['S1']);
  });

  it('searches contacts', async () => {
    const { call, store } = await boot();
    store.apply({
      type: 'contacts',
      contacts: [
        { id: ALICE, phoneJid: ALICE, lid: null, name: 'Alice Smith', pushName: 'Ali', isBusiness: false },
        { id: BOB, phoneJid: BOB, lid: null, name: null, pushName: 'Bobby', isBusiness: true },
      ],
    });
    const byName = out<{ contacts: Array<{ id: string }> }>(await call('whatsapp_search_contacts', { query: 'alice' }));
    expect(byName.contacts.map((c) => c.id)).toEqual([ALICE]);
    const byDigits = out<{ contacts: Array<{ id: string }> }>(
      await call('whatsapp_search_contacts', { query: '+1 555 000 0002' }),
    );
    expect(byDigits.contacts).toEqual([{ id: BOB, phoneJid: BOB, lid: null, name: null, pushName: 'Bobby', isBusiness: true }]);
    expect((await call('whatsapp_search_contacts', { query: '' })).isError).toBe(true);
  });

  it('maps store and lookup failures to tool errors', async () => {
    const { transport, call, store } = await boot();
    seed(transport);
    expect(errorText(await call('whatsapp_list_messages', { chatId: ALICE, cursor: 'garbage!' }))).toMatch(/^invalid_cursor: /);
    const chatCursor = out<{ nextCursor: string }>(await call('whatsapp_list_chats', { limit: 1 })).nextCursor;
    expect(errorText(await call('whatsapp_list_messages', { chatId: ALICE, cursor: chatCursor }))).toMatch(/^invalid_cursor: /);
    expect(errorText(await call('whatsapp_get_message', { chatId: ALICE, messageId: 'NOPE' }))).toMatch(/^not_found: /);
    expect(errorText(await call('whatsapp_download_media', { chatId: ALICE, messageId: 'A1' }))).toMatch(
      /^media_unavailable: .*no media/,
    );
    expect((await call('whatsapp_list_messages', { chatId: ALICE, limit: 500 })).isError).toBe(true);
    expect((await call('whatsapp_list_messages', { chatId: ALICE, before: 'yesterday' })).isError).toBe(true);
    store.close();
    expect(errorText(await call('whatsapp_list_chats'))).toMatch(/^closed: /);
  });
});

describe('media tools', () => {
  it('saves media larger than maxInlineBytes under <dataDir>/media with private permissions', async () => {
    const { transport, call } = await boot();
    seed(transport);
    const result = await call('whatsapp_download_media', { chatId: ALICE, messageId: 'IMG1', maxInlineBytes: 10 });
    const body = out<{ inline: boolean; dataBase64: null; savedPath: string; media: { sizeBytes: number } }>(result);
    expect(body).toMatchObject({ inline: false, dataBase64: null, media: { sizeBytes: PNG_1X1.byteLength } });
    expect(body.savedPath).toBe(join(dataDir, 'media', '15550000001_s.whatsapp.net_IMG1.png'));
    expect(readFileSync(body.savedPath).equals(PNG_1X1)).toBe(true);
    expect(statSync(body.savedPath).mode & 0o077).toBe(0);
    expect((result.content as Array<{ type: string }>).map((b) => b.type)).toEqual(['text']);
  });

  it('keeps saved media inside the media directory for hostile ids', async () => {
    const { transport, call } = await boot();
    transport.receive(
      [
        msg({
          id: '../../../etc/passwd',
          chatId: '../../x@s.whatsapp.net',
          kind: 'document',
          media: {
            kind: 'document',
            mimeType: 'text/plain',
            fileName: '../../evil.sh',
            sizeBytes: 3,
            sha256: null,
            durationSeconds: null,
            width: null,
            height: null,
            downloadable: true,
          },
        }),
      ],
      { media: [{ mimeType: 'text/plain', fileName: '../../evil.sh', data: new Uint8Array([1, 2, 3]) }] },
    );
    const body = out<{ savedPath: string }>(
      await call('whatsapp_download_media', { chatId: '../../x@s.whatsapp.net', messageId: '../../../etc/passwd', maxInlineBytes: 0 }),
    );
    expect(body.savedPath.startsWith(join(dataDir, 'media') + '/')).toBe(true);
    expect(body.savedPath).not.toContain('..');
    expect(body.savedPath.endsWith('.sh')).toBe(true);
  });

  it('reports media the transport can no longer fetch as media_unavailable', async () => {
    const { transport, call } = await boot();
    transport.receive([
      msg({
        id: 'OLD',
        kind: 'video',
        media: {
          kind: 'video',
          mimeType: 'video/mp4',
          fileName: null,
          sizeBytes: 10,
          sha256: null,
          durationSeconds: 1,
          width: null,
          height: null,
          downloadable: false,
        },
      }),
    ]);
    expect(errorText(await call('whatsapp_download_media', { chatId: ALICE, messageId: 'OLD' }))).toMatch(/^media_unavailable: /);
  });

  it('validates media type, size and source before sending', async () => {
    const fetches: string[] = [];
    const fetchMedia: MediaFetcher = async (url) => {
      fetches.push(url);
      if (url.includes('blocked')) throw new MediaFetchError('blocked_url', 'nope');
      return { data: new Uint8Array(PNG_1X1), contentType: 'image/png', url: new URL(url) };
    };
    const { transport, call } = await boot({ fetchMedia, mediaMaxBytes: 2048 });
    const base64 = (data: Buffer, mimeType: string) => ({ type: 'base64', data: data.toString('base64'), mimeType });

    expect(errorText(await call('whatsapp_send_media', { chatId: ALICE, kind: 'video', source: base64(PNG_1X1, 'image/png') }))).toMatch(
      /^invalid_argument: MIME type image\/png does not match kind video/,
    );
    expect(errorText(await call('whatsapp_send_media', { chatId: ALICE, kind: 'sticker', source: base64(PNG_1X1, 'image/png') }))).toMatch(
      /Stickers must be image\/webp/,
    );
    expect(
      errorText(await call('whatsapp_send_media', { chatId: ALICE, kind: 'document', source: base64(Buffer.alloc(4096), 'application/pdf') })),
    ).toMatch(/^invalid_argument: Media is .* the limit is 2048/);
    expect((await call('whatsapp_send_media', { chatId: ALICE, kind: 'image', source: { type: 'base64', data: '***', mimeType: 'image/png' } })).isError).toBe(true);
    expect((await call('whatsapp_send_media', { chatId: ALICE, kind: 'image', source: { type: 'url', url: 'file:///etc/passwd' } })).isError).toBe(true);
    expect(
      errorText(await call('whatsapp_send_media', { chatId: ALICE, kind: 'image', source: { type: 'url', url: 'https://blocked.example/x.png' } })),
    ).toBe('blocked_url: nope');
    expect(transport.sent).toHaveLength(0);

    const viaUrl = out<{ message: Message }>(
      await call('whatsapp_send_media', {
        chatId: ALICE,
        kind: 'document',
        source: { type: 'url', url: 'https://cdn.example/files/report%202026.png?sig=1' },
        caption: 'report',
      }),
    );
    expect(viaUrl.message.media).toMatchObject({ kind: 'document', mimeType: 'image/png', fileName: 'report 2026.png' });
    expect(fetches).toEqual(['https://blocked.example/x.png', 'https://cdn.example/files/report%202026.png?sig=1']);

    const voice = out<{ message: Message }>(
      await call('whatsapp_send_media', {
        chatId: ALICE,
        kind: 'voice',
        source: { type: 'base64', data: Buffer.from('OggS').toString('base64'), mimeType: 'audio/ogg; codecs=opus' },
      }),
    );
    expect(voice.message.media?.mimeType).toBe('audio/ogg; codecs=opus');
  });
});
