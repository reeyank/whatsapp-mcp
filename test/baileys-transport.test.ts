import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DisconnectReason, initAuthCreds, type AuthenticationState, type BaileysEventMap, type WAMessage } from 'baileys';
import {
  BaileysTransport,
  type BaileysAuthHandle,
  type BaileysSocket,
  type BaileysTransportOptions,
} from '../src/transport/baileys.js';
import type { TransportEvent } from '../src/transport/types.js';
import { TransportError } from '../src/transport/types.js';

const PN = '15550001111@s.whatsapp.net';
const LID = '987654321012345@lid';
const ME_PN = '15559990000@s.whatsapp.net';
const ME_LID = '111222333444555@lid';
const TS = 1_766_000_000;

type Events = Partial<BaileysEventMap>;

class FakeSocket {
  handler: ((events: Events) => void) | null = null;
  user: BaileysSocket['user'] = undefined;
  readonly sent: Array<{ jid: string; content: Record<string, unknown>; options: { quoted?: WAMessage } | undefined }> = [];
  readonly pairingCalls: string[] = [];
  ended = 0;
  loggedOut = 0;
  pairingError: Error | null = null;
  nextId = 1;
  lidStore = new Map<string, string>();

  ev = {
    process: (handler: (events: Events) => void) => {
      this.handler = handler;
      return () => {
        this.handler = null;
      };
    },
  };

  signalRepository = {
    lidMapping: {
      getPNsForLIDs: async (lids: string[]) =>
        lids.filter((lid) => this.lidStore.has(lid)).map((lid) => ({ lid, pn: this.lidStore.get(lid)! })),
    },
  };

  requestPairingCode = async (phone: string) => {
    this.pairingCalls.push(phone);
    if (this.pairingError) throw this.pairingError;
    return 'ABCD1234';
  };

  sendMessage = async (jid: string, content: Record<string, unknown>, options?: { quoted?: WAMessage }) => {
    this.sent.push({ jid, content, options });
    const message =
      'text' in content
        ? { extendedTextMessage: { text: content.text as string } }
        : 'image' in content
          ? { imageMessage: { mimetype: content.mimetype as string, caption: content.caption as string, mediaKey: new Uint8Array([9]), directPath: '/v/img', fileLength: 3 } }
          : 'audio' in content
            ? { audioMessage: { mimetype: content.mimetype as string, ptt: content.ptt as boolean, mediaKey: new Uint8Array([9]), directPath: '/v/aud' } }
            : { documentMessage: { mimetype: content.mimetype as string, fileName: content.fileName as string, mediaKey: new Uint8Array([9]), directPath: '/v/doc' } };
    return { key: { remoteJid: jid, fromMe: true, id: 'OUT' + this.nextId++ }, message, messageTimestamp: TS, status: 1 } as WAMessage;
  };

  logout = async () => {
    this.loggedOut++;
  };

  end = async () => {
    this.ended++;
  };

  updateMediaMessage = async (m: WAMessage) => m;

  fire(events: Events): void {
    if (!this.handler) throw new Error('socket is not bound');
    this.handler(events);
  }
}

function memoryAuth(paired = false): BaileysAuthHandle & { saves: number } {
  const creds = initAuthCreds();
  if (paired) {
    creds.me = { id: '15559990000:4@s.whatsapp.net', lid: ME_LID, name: 'Me' };
    creds.account = {};
  }
  const handle = {
    saves: 0,
    state: { creds, keys: {} as AuthenticationState['keys'] },
    saveCreds: async () => {
      handle.saves++;
    },
  };
  return handle;
}

function boom(statusCode: number, message = 'closed'): Error {
  return Object.assign(new Error(message), { output: { statusCode } });
}

let dataDir: string;
let clock: Date;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'wa-baileys-test-'));
  clock = new Date('2026-12-18T12:00:00.000Z');
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

function setup(options: { paired?: boolean; auth?: BaileysAuthHandle; extra?: Partial<BaileysTransportOptions> } = {}) {
  const sockets: FakeSocket[] = [];
  const configs: Array<Record<string, unknown>> = [];
  const auth = options.auth ?? memoryAuth(options.paired);
  const transport = new BaileysTransport({
    dataDir,
    now: () => clock,
    reconnectDelayMs: () => 1,
    pairingReadyTimeoutMs: 500,
    logger: { level: 'silent', child() { return this; }, trace() {}, debug() {}, info() {}, warn() {}, error() {} },
    authFactory: async () => auth,
    socketFactory: (config) => {
      configs.push(config as unknown as Record<string, unknown>);
      const sock = new FakeSocket();
      sockets.push(sock);
      return sock as unknown as BaileysSocket;
    },
    ...options.extra,
  });
  const events: TransportEvent[] = [];
  transport.subscribe((event) => events.push(event));
  const last = () => sockets.at(-1)!;
  const fire = async (e: Events, sock = last()) => {
    sock.fire(e);
    await transport.idle();
  };
  const ofType = <T extends TransportEvent['type']>(type: T) =>
    events.filter((e): e is Extract<TransportEvent, { type: T }> => e.type === type);
  return { transport, sockets, configs, auth, events, last, fire, ofType };
}

async function connected(paired = true) {
  const ctx = setup({ paired });
  await ctx.transport.connect();
  ctx.last().user = { id: '15559990000:4@s.whatsapp.net', lid: '111222333444555:4@lid', name: 'Me' };
  await ctx.fire({ 'connection.update': { connection: 'open' } });
  return ctx;
}

describe('BaileysTransport connection lifecycle', () => {
  it('publishes QR challenges while awaiting pairing and keeps one socket', async () => {
    const { transport, sockets, configs, fire, ofType } = setup();
    expect(transport.status()).toMatchObject({ state: 'disconnected', transport: 'baileys' });
    await Promise.all([transport.connect(), transport.connect()]);
    await transport.connect();
    expect(sockets).toHaveLength(1);
    expect(transport.status().state).toBe('connecting');
    expect(configs[0]).toMatchObject({ markOnlineOnConnect: false });

    await fire({ 'connection.update': { connection: 'connecting', qr: 'QR-1' } });
    const first = transport.status();
    expect(first).toMatchObject({
      state: 'awaiting_pairing',
      pairing: { method: 'qr', qr: 'QR-1', expiresAt: '2026-12-18T12:01:00.000Z' },
      account: null,
    });

    clock = new Date('2026-12-18T12:01:00.000Z');
    await fire({ 'connection.update': { qr: 'QR-2' } });
    const second = transport.status();
    expect(second.pairing).toEqual({ method: 'qr', qr: 'QR-2', expiresAt: '2026-12-18T12:01:20.000Z' });
    expect(second.since).toBe(first.since);
    expect(ofType('connection').map((e) => e.status.state)).toEqual(['connecting', 'awaiting_pairing', 'awaiting_pairing']);
  });

  it('requests a phone pairing code once the socket is ready and keeps it over later QRs', async () => {
    const { transport, last, fire } = setup();
    const pending = transport.requestPairingCode('+15550001111');
    await vi.waitFor(() => expect(last()).toBeDefined());
    await fire({ 'connection.update': { qr: 'QR-1' } });
    await expect(pending).resolves.toBe('ABCD1234');
    expect(last().pairingCalls).toEqual(['15550001111']);
    expect(transport.status().pairing).toEqual({ method: 'phone_code', code: 'ABCD1234', expiresAt: '2026-12-18T12:03:00.000Z' });

    await fire({ 'connection.update': { qr: 'QR-2' } });
    expect(transport.status().pairing?.method).toBe('phone_code');
  });

  it('validates pairing requests and maps pairing errors', async () => {
    const { transport, last, fire } = setup();
    await expect(transport.requestPairingCode('12ab')).rejects.toMatchObject({ code: 'unsupported' });
    await transport.connect();
    await fire({ 'connection.update': { qr: 'QR-1' } });
    last().pairingError = new Error('rate-overlimit');
    await expect(transport.requestPairingCode('15550001111')).rejects.toMatchObject({ code: 'rate_limited' });

    const paired = await connected();
    await expect(paired.transport.requestPairingCode('15550001111')).rejects.toMatchObject({ code: 'already_paired' });
  });

  it('fails pairing with not_connected when WhatsApp never offers a QR', async () => {
    const { transport } = setup({ extra: { pairingReadyTimeoutMs: 30 } });
    await expect(transport.requestPairingCode('15550001111')).rejects.toMatchObject({ code: 'not_connected' });
  });

  it('saves credentials, restarts after pairing, and reports the account once open', async () => {
    const { transport, sockets, auth, fire, last } = setup();
    await transport.connect();
    await fire({ 'connection.update': { qr: 'QR-1' } });
    auth.state.creds.me = { id: '15559990000:4@s.whatsapp.net', lid: ME_LID };
    auth.state.creds.account = {};
    await fire({ 'creds.update': { me: auth.state.creds.me } });
    expect((auth as ReturnType<typeof memoryAuth>).saves).toBe(1);

    await fire({ 'connection.update': { connection: 'close', lastDisconnect: { error: boom(DisconnectReason.restartRequired), date: clock } } });
    expect(sockets).toHaveLength(2);
    expect(transport.status().state).toBe('connecting');

    last().user = { id: '15559990000:4@s.whatsapp.net', lid: ME_LID, name: 'Reeyan' };
    await fire({ 'connection.update': { connection: 'open' } });
    expect(transport.status()).toMatchObject({
      state: 'connected',
      account: { id: ME_PN, name: 'Reeyan' },
      pairing: null,
      lastError: null,
    });
    expect(transport.identity.phoneFor(ME_LID)).toBe(ME_PN);
  });

  it('reconnects with backoff on transient closes', async () => {
    const { transport, sockets, fire } = await connected();
    const oldSocket = sockets[0]!;
    await fire({ 'connection.update': { connection: 'close', lastDisconnect: { error: boom(DisconnectReason.connectionLost, 'Connection Lost'), date: clock } } });
    expect(transport.status()).toMatchObject({ state: 'connecting', lastError: 'Connection Lost (408)' });
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    expect(oldSocket.handler).toBeNull();
    await fire({ 'connection.update': { connection: 'open' } });
    expect(transport.status()).toMatchObject({ state: 'connected', lastError: null });
  });

  it('moves to logged_out and clears credentials when WhatsApp logs the device out', async () => {
    const { transport, sockets, fire } = await connected();
    await mkdir(transport.authDirectory, { recursive: true });
    await writeFile(join(transport.authDirectory, 'creds.json'), '{}');
    await fire({ 'connection.update': { connection: 'close', lastDisconnect: { error: boom(DisconnectReason.loggedOut, 'Connection Failure'), date: clock } } });
    expect(transport.status()).toMatchObject({ state: 'logged_out', lastError: 'Connection Failure (401)', account: null });
    expect(existsSync(transport.authDirectory)).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(sockets).toHaveLength(1);
    await expect(transport.sendText({ chatId: PN, text: 'x', replyTo: null })).rejects.toMatchObject({ code: 'not_paired' });
  });

  it('does not reconnect when replaced by another session or when pairing lapses', async () => {
    const replaced = await connected();
    await replaced.fire({ 'connection.update': { connection: 'close', lastDisconnect: { error: boom(DisconnectReason.connectionReplaced), date: clock } } });
    expect(replaced.transport.status().state).toBe('disconnected');

    const unpaired = setup();
    await unpaired.transport.connect();
    await unpaired.fire({ 'connection.update': { qr: 'QR-1' } });
    await unpaired.fire({ 'connection.update': { connection: 'close', lastDisconnect: { error: boom(DisconnectReason.timedOut, 'QR refs attempts ended'), date: clock } } });
    expect(unpaired.transport.status()).toMatchObject({ state: 'disconnected', pairing: null });
    expect(unpaired.transport.status().lastError).toMatch(/Pairing was not completed/);

    await new Promise((r) => setTimeout(r, 20));
    expect(replaced.sockets).toHaveLength(1);
    expect(unpaired.sockets).toHaveLength(1);
  });

  it('disconnect ends the socket and ignores its late events', async () => {
    const { transport, sockets } = await connected();
    const sock = sockets[0]!;
    const handler = sock.handler!;
    await transport.disconnect();
    expect(sock.ended).toBe(1);
    expect(transport.status()).toMatchObject({ state: 'disconnected', account: null });
    handler({ 'connection.update': { connection: 'open' } });
    await transport.idle();
    expect(transport.status().state).toBe('disconnected');
    await transport.connect();
    expect(sockets).toHaveLength(2);
  });

  it('logout unlinks, removes the on-disk auth state, and can pair again', async () => {
    const { useMultiFileAuthState } = await import('baileys');
    const authDir = join(dataDir, 'auth');
    const real = await useMultiFileAuthState(authDir);
    real.state.creds.me = { id: '15559990000:4@s.whatsapp.net' };
    real.state.creds.account = {};
    await real.saveCreds();
    expect(existsSync(join(authDir, 'creds.json'))).toBe(true);

    let loads = 0;
    const ctx = setup({
      extra: {
        authFactory: async (folder) => {
          loads++;
          expect(folder).toBe(authDir);
          return loads === 1 ? real : useMultiFileAuthState(folder);
        },
      },
    });
    await ctx.transport.connect();
    ctx.last().user = { id: '15559990000:4@s.whatsapp.net' };
    await ctx.fire({ 'connection.update': { connection: 'open' } });
    expect(ctx.transport.status().state).toBe('connected');

    await ctx.transport.logout();
    expect(ctx.sockets[0]!.loggedOut).toBe(1);
    expect(existsSync(authDir)).toBe(false);
    expect(ctx.transport.status()).toMatchObject({ state: 'logged_out', account: null });

    await ctx.transport.connect();
    expect(loads).toBe(2);
    await ctx.fire({ 'connection.update': { qr: 'QR-NEW' } });
    expect(ctx.transport.status().state).toBe('awaiting_pairing');
  });
});

describe('BaileysTransport inbound events', () => {
  it('maps live messages with LID addressing, push names and contacts', async () => {
    const { fire, ofType, last } = await connected();
    last().lidStore.set('222333444555666@lid', '15552223333@s.whatsapp.net');
    await fire({
      'messages.upsert': {
        type: 'notify',
        messages: [
          { key: { remoteJid: LID, remoteJidAlt: PN, fromMe: false, id: 'IN1' }, messageTimestamp: TS, pushName: 'Alice', message: { conversation: 'hi' } },
          { key: { remoteJid: '222333444555666@lid', fromMe: false, id: 'IN2' }, messageTimestamp: TS, message: { conversation: 'yo' } },
          { key: { remoteJid: PN, fromMe: true, id: 'OWN1' }, messageTimestamp: TS, status: 2, message: { conversation: 'mine' } },
          { key: { remoteJid: PN, fromMe: false, id: 'P1' }, messageTimestamp: TS, message: { protocolMessage: { type: 0, key: { id: 'X' } } } },
        ],
      },
    });
    const contacts = ofType('contacts').flatMap((e) => e.contacts);
    expect(contacts).toContainEqual({ id: PN, phoneJid: PN, lid: LID, name: null, pushName: 'Alice', isBusiness: false });
    const batch = ofType('messages');
    expect(batch).toHaveLength(1);
    expect(batch[0]!.source).toBe('live');
    expect(batch[0]!.items.map((i) => [i.message.id, i.message.chatId, i.message.senderId])).toEqual([
      ['IN1', PN, PN],
      ['IN2', '15552223333@s.whatsapp.net', '15552223333@s.whatsapp.net'],
      ['OWN1', PN, ME_PN],
    ]);
    expect(batch[0]!.items[2]!.message.status).toBe('sent');
    expect(batch[0]!.items.every((i) => typeof i.raw === 'string')).toBe(true);
  });

  it('maps history sync, chats, contacts and LID mapping updates', async () => {
    const { fire, ofType } = await connected();
    await fire({
      'messaging-history.set': {
        chats: [{ id: LID, name: 'Alice', unreadCount: 2, conversationTimestamp: TS }],
        contacts: [{ id: LID, notify: 'Ali' }],
        messages: [{ key: { remoteJid: LID, fromMe: false, id: 'H1' }, messageTimestamp: TS, message: { conversation: 'old' } }],
        lidPnMappings: [{ lid: LID, pn: PN }],
        isLatest: true,
      },
    });
    expect(ofType('contacts').flatMap((e) => e.contacts)).toContainEqual({ id: PN, phoneJid: PN, lid: LID, name: null, pushName: 'Ali', isBusiness: false });
    expect(ofType('chats')[0]!.chats).toEqual([
      { id: PN, kind: 'direct', name: 'Alice', unreadCount: 2, lastMessageAt: new Date(TS * 1000).toISOString(), archived: false, pinned: false, mutedUntil: null },
    ]);
    expect(ofType('messages')[0]).toMatchObject({ source: 'history', items: [{ message: { id: 'H1', chatId: PN } }] });

    const lid2 = '555666777888999@lid';
    await fire({ 'contacts.upsert': [{ id: lid2, name: 'Bob' }] });
    await fire({ 'lid-mapping.update': { lid: lid2, pn: '15553334444@s.whatsapp.net' } });
    expect(ofType('contacts').at(-1)!.contacts).toEqual([
      { id: '15553334444@s.whatsapp.net', phoneJid: '15553334444@s.whatsapp.net', lid: lid2, name: 'Bob', pushName: null, isBusiness: false },
    ]);

    await fire({ 'chats.upsert': [{ id: '120363000000000001@g.us', name: 'Team' }] });
    await fire({ 'chats.update': [{ id: PN, unreadCount: 0, archived: true }] });
    await fire({ 'groups.update': [{ id: '120363000000000001@g.us', subject: 'Team 2' }] });
    expect(ofType('chats').at(-1)!.chats[0]).toMatchObject({ id: '120363000000000001@g.us', kind: 'group', name: 'Team' });
    expect(ofType('chat_update')).toEqual([
      { type: 'chat_update', chatId: PN, patch: { unreadCount: 0, archived: true } },
      { type: 'chat_update', chatId: '120363000000000001@g.us', patch: { name: 'Team 2' } },
    ]);
  });

  it('maps receipts, edits, revokes and deletes to message updates', async () => {
    const { fire, ofType } = await connected();
    await fire({
      'messages.update': [
        { key: { remoteJid: PN, fromMe: true, id: 'A' }, update: { status: 4 } },
        { key: { remoteJid: PN, id: 'B' }, update: { message: { editedMessage: { message: { conversation: 'edited' } } }, messageTimestamp: TS } },
        { key: { remoteJid: PN, id: 'C' }, update: { message: null, messageStubType: 1 } },
      ],
    });
    await fire({ 'messages.delete': { keys: [{ remoteJid: PN, id: 'D' }] } });
    expect(ofType('message_update').map((e) => [e.ref.messageId, e.patch])).toEqual([
      ['A', { status: 'read' }],
      ['B', { text: 'edited', editedAt: new Date(TS * 1000).toISOString() }],
      ['C', { deleted: true, text: null }],
      ['D', { deleted: true, text: null }],
    ]);
  });

  it('keeps processing when a listener throws', async () => {
    const { transport, fire, ofType } = await connected();
    transport.subscribe(() => {
      throw new Error('listener bug');
    });
    await fire({ 'messages.upsert': { type: 'notify', messages: [{ key: { remoteJid: PN, id: 'Z' }, messageTimestamp: TS, message: { conversation: 'z' } }] } });
    expect(ofType('messages')).toHaveLength(1);
  });
});

describe('BaileysTransport outbound', () => {
  it('requires a connection to send', async () => {
    const { transport } = setup();
    await expect(transport.sendText({ chatId: PN, text: 'x', replyTo: null })).rejects.toMatchObject({ code: 'not_connected' });
  });

  it('sends text and quotes cached, stored, or unknown messages', async () => {
    const loadMessage = vi.fn(async () =>
      JSON.stringify({ key: { remoteJid: PN, fromMe: false, id: 'STORED' }, message: { conversation: 'from store' } }),
    );
    const ctx = setup({ paired: true, extra: { loadMessage } });
    await ctx.transport.connect();
    ctx.last().user = { id: ME_PN };
    await ctx.fire({ 'connection.update': { connection: 'open' } });
    await ctx.fire({ 'messages.upsert': { type: 'notify', messages: [{ key: { remoteJid: PN, id: 'SEEN' }, messageTimestamp: TS, message: { conversation: 'orig' } }] } });

    const plain = await ctx.transport.sendText({ chatId: PN, text: 'hello', replyTo: null });
    expect(plain.message).toMatchObject({ chatId: PN, fromMe: true, senderId: ME_PN, kind: 'text', text: 'hello', status: 'pending' });
    expect(plain.raw).toContain('OUT1');

    await ctx.transport.sendText({ chatId: PN, text: 'r1', replyTo: { chatId: PN, messageId: 'SEEN' } });
    await ctx.transport.sendText({ chatId: PN, text: 'r2', replyTo: { chatId: PN, messageId: 'STORED' } });
    loadMessage.mockResolvedValueOnce(null as never);
    await ctx.transport.sendText({ chatId: PN, text: 'r3', replyTo: { chatId: PN, messageId: 'GONE' } });
    const sent = ctx.last().sent;
    expect(sent[0]).toMatchObject({ jid: PN, content: { text: 'hello' }, options: undefined });
    expect(sent[1]!.options!.quoted!.message).toEqual({ conversation: 'orig' });
    expect(sent[2]!.options!.quoted!.message).toEqual({ conversation: 'from store' });
    expect(sent[3]!.options!.quoted).toEqual({ key: { remoteJid: PN, id: 'GONE', fromMe: false }, message: { conversation: '' } });

    const getMessage = ctx.configs[0]!.getMessage as (key: unknown) => Promise<unknown>;
    await expect(getMessage({ remoteJid: PN, id: 'OUT1', fromMe: true })).resolves.toEqual({ extendedTextMessage: { text: 'hello' } });
    await expect(getMessage({ remoteJid: PN, id: 'OUT1', fromMe: false })).resolves.toBeUndefined();
  });

  it('sends media and maps send failures', async () => {
    const { transport, last } = await connected();
    const data = new Uint8Array([1, 2, 3]);
    const image = await transport.sendMedia({
      chatId: '15550001111',
      media: { kind: 'image', mimeType: 'image/png', fileName: 'a.png', data },
      caption: 'pic',
      replyTo: null,
    });
    expect(last().sent[0]!.jid).toBe(PN);
    expect(last().sent[0]!.content).toMatchObject({ mimetype: 'image/png', caption: 'pic' });
    expect(image.message).toMatchObject({ kind: 'image', text: 'pic', media: { kind: 'image', mimeType: 'image/png', fileName: 'a.png', downloadable: true } });

    const voice = await transport.sendMedia({
      chatId: PN,
      media: { kind: 'voice', mimeType: 'audio/ogg; codecs=opus', fileName: null, data },
      caption: null,
      replyTo: null,
    });
    expect(last().sent[1]!.content).toMatchObject({ ptt: true });
    expect(voice.message.kind).toBe('voice');

    await expect(
      transport.sendMedia({ chatId: PN, media: { kind: 'sticker', mimeType: 'image/webp', fileName: null, data }, caption: 'x', replyTo: null }),
    ).rejects.toMatchObject({ code: 'unsupported' });

    last().sendMessage = async () => {
      throw boom(428, 'Connection Closed');
    };
    await expect(transport.sendText({ chatId: PN, text: 'x', replyTo: null })).rejects.toMatchObject({ code: 'not_connected' });
  });

  it('downloads media from the stored raw payload', async () => {
    const downloads: WAMessage[] = [];
    const mediaDownloader = vi.fn(async (msg: WAMessage, reupload: unknown) => {
      downloads.push(msg);
      expect(typeof reupload).toBe('function');
      return new Uint8Array([7, 7, 7]);
    });
    const ctx = setup({ paired: true, extra: { mediaDownloader } });
    await ctx.transport.connect();
    ctx.last().user = { id: ME_PN };
    await ctx.fire({ 'connection.update': { connection: 'open' } });
    await ctx.fire({
      'messages.upsert': {
        type: 'notify',
        messages: [
          {
            key: { remoteJid: PN, id: 'IMG' },
            messageTimestamp: TS,
            message: { imageMessage: { mimetype: 'image/jpeg', mediaKey: new Uint8Array([1, 2]), directPath: '/v/t62/x' } },
          },
        ],
      },
    });
    const item = ctx.ofType('messages')[0]!.items[0]!;
    const result = await ctx.transport.downloadMedia(item);
    expect(result).toEqual({ mimeType: 'image/jpeg', fileName: null, data: new Uint8Array([7, 7, 7]) });
    const revived = downloads[0]!;
    expect(Buffer.isBuffer(revived.message?.imageMessage?.mediaKey)).toBe(true);
    expect(revived.message?.imageMessage).toHaveProperty('url', null);

    mediaDownloader.mockRejectedValueOnce(boom(410, 'gone'));
    await expect(ctx.transport.downloadMedia(item)).rejects.toMatchObject({ code: 'media_unavailable' });
    await expect(ctx.transport.downloadMedia({ message: { ...item.message, id: 'NOPE' }, raw: null })).rejects.toMatchObject({
      code: 'media_unavailable',
    });
    await expect(ctx.transport.downloadMedia({ message: { ...item.message, media: null }, raw: item.raw })).rejects.toBeInstanceOf(TransportError);
  });
});

describe('BaileysTransport with a real Baileys socket (never connected)', () => {
  it('routes events emitted on the real socket emitter through the adapter', async () => {
    const transport = new BaileysTransport({
      dataDir,
      now: () => clock,
      logger: { level: 'silent', child() { return this; }, trace() {}, debug() {}, info() {}, warn() {}, error() {} },
      socketConfig: { autoConnect: false },
    });
    const events: TransportEvent[] = [];
    transport.subscribe((event) => events.push(event));
    await transport.connect();
    const sock = (transport as unknown as { socket: import('baileys').WASocket }).socket;
    expect(sock.status).toBe('idle');
    expect(typeof sock.signalRepository.lidMapping.getPNsForLIDs).toBe('function');

    sock.ev.emit('connection.update', { qr: 'REAL-QR' });
    sock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [{ key: { remoteJid: LID, remoteJidAlt: PN, fromMe: false, id: 'REAL1' }, messageTimestamp: TS, message: { conversation: 'real' } }],
    });
    await vi.waitFor(async () => {
      await transport.idle();
      expect(events.some((e) => e.type === 'messages')).toBe(true);
    });
    expect(transport.status().pairing).toMatchObject({ method: 'qr', qr: 'REAL-QR' });
    const batch = events.find((e): e is Extract<TransportEvent, { type: 'messages' }> => e.type === 'messages')!;
    expect(batch.items[0]!.message).toMatchObject({ id: 'REAL1', chatId: PN, text: 'real' });
    await transport.disconnect();
    expect(transport.status().state).toBe('disconnected');
  });
});
