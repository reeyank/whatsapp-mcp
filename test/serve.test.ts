import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initAuthCreds, type AuthenticationState, type BaileysEventMap, type WAMessage } from 'baileys';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../src/config.js';
import type { ConnectionStatus, Message } from '../src/contract/models.js';
import { startServer, type RunningServer } from '../src/serve.js';
import { BaileysTransport, serializeWAMessage, type BaileysSocket } from '../src/transport/baileys.js';
import { FakeWhatsAppTransport } from '../src/transport/fake.js';
import type { WhatsAppTransport } from '../src/transport/types.js';
import { connectClient, TEST_TOKEN } from './helpers.js';

const DATA_KEY = Buffer.alloc(32, 3).toString('base64');
const PN = '15550001111@s.whatsapp.net';
const TS = 1_766_000_000;
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

let dataDir: string;
let server: RunningServer | undefined;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'wa-serve-'));
  chmodSync(dataDir, 0o755);
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

function config(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    WHATSAPP_MCP_TOKEN: TEST_TOKEN,
    WHATSAPP_MCP_DATA_ENCRYPTION_KEY: DATA_KEY,
    WHATSAPP_MCP_PORT: '0',
    WHATSAPP_MCP_DATA_DIR: dataDir,
    WHATSAPP_MCP_TRANSPORT: 'fake',
    WHATSAPP_MCP_MESSAGE_RETENTION_DAYS: '3650',
    ...overrides,
  });
}

describe('startServer wiring', () => {
  it('opens <dataDir>/whatsapp.db, feeds it from the transport, serves MCP, and closes cleanly', async () => {
    const logs: string[] = [];
    server = await startServer(config(), { log: (line) => logs.push(line) });
    expect(existsSync(join(dataDir, 'whatsapp.db'))).toBe(true);
    expect(statSync(dataDir).mode & 0o077).toBe(0);
    expect(server.transport.status().state).toBe('connected');
    expect(logs.some((line) => line.startsWith(`listening on ${server!.url}`))).toBe(true);

    const health = await (await fetch(`${server.url}/healthz`)).json();
    expect(health).toMatchObject({ ok: true, transport: 'fake', whatsapp: 'connected' });

    (server.transport as FakeWhatsAppTransport).receive([
      {
        id: 'IN1',
        chatId: PN,
        senderId: PN,
        senderName: 'Pat',
        fromMe: false,
        timestamp: '2026-12-18T12:00:00.000Z',
        kind: 'text',
        text: 'hello from the fake',
        media: null,
        quotedMessageId: null,
        status: null,
        editedAt: null,
        deleted: false,
      },
    ]);
    const client = await connectClient(new URL('/mcp', server.url));
    expect((await client.listTools()).tools).toHaveLength(11);
    const listed = await client.callTool({ name: 'whatsapp_list_messages', arguments: { chatId: PN } });
    expect((listed.structuredContent as { messages: Message[] }).messages.map((m) => m.text)).toEqual(['hello from the fake']);
    await client.close();

    const store = server.store;
    await server.close();
    await server.close();
    expect(() => store.listChats({ unreadOnly: false, includeArchived: true, limit: 1 })).toThrow(/closed/);
    expect(server.transport.status().state).toBe('disconnected');
    expect(logs.join('\n')).not.toMatch(/FAKE-QR/);
  });
});

// ---------------------------------------------------------------------------
// Baileys adapter + SQLite store + MCP, with a mocked socket (no network)
// ---------------------------------------------------------------------------

type Events = Partial<BaileysEventMap>;

class MockSocket {
  handler: ((events: Events) => void) | null = null;
  user: BaileysSocket['user'] = undefined;
  readonly sent: Array<{ jid: string; content: Record<string, unknown>; options?: { quoted?: WAMessage } }> = [];
  readonly pairingCalls: string[] = [];
  ev = {
    process: (handler: (events: Events) => void) => {
      this.handler = handler;
      return () => {
        this.handler = null;
      };
    },
  };
  signalRepository = { lidMapping: { getPNsForLIDs: async () => [] } };
  requestPairingCode = async (phone: string) => {
    this.pairingCalls.push(phone);
    return 'ABCD1234';
  };
  sendMessage = async (jid: string, content: Record<string, unknown>, options?: { quoted?: WAMessage }) => {
    this.sent.push({ jid, content, options });
    return {
      key: { remoteJid: jid, fromMe: true, id: `OUT${this.sent.length}` },
      message: { extendedTextMessage: { text: content.text as string } },
      messageTimestamp: TS + this.sent.length,
      status: 1,
    } as WAMessage;
  };
  logout = async () => {};
  end = async () => {};
  updateMediaMessage = async (m: WAMessage) => m;
  fire(events: Events) {
    if (!this.handler) throw new Error('socket not bound');
    this.handler(events);
  }
}

function setupBaileys(paired: boolean) {
  const sockets: MockSocket[] = [];
  const downloads: WAMessage[] = [];
  const creds = initAuthCreds();
  if (paired) {
    creds.me = { id: '15559990000:4@s.whatsapp.net', name: 'Me' };
    creds.account = {};
  }
  const auth = { state: { creds, keys: {} as AuthenticationState['keys'] }, saveCreds: async () => {} };
  let transport: BaileysTransport | undefined;
  let loadMessage: ((ref: { chatId: string; messageId: string }) => string | null | undefined) | undefined;
  const createTransport = (_config: Pick<Config, 'transport' | 'dataDir'>, options: { loadMessage?: typeof loadMessage } = {}) => {
    loadMessage = options.loadMessage;
    transport = new BaileysTransport({
      dataDir,
      loadMessage: options.loadMessage,
      logger: { level: 'silent', child() { return this; }, trace() {}, debug() {}, info() {}, warn() {}, error() {} },
      authFactory: async () => auth,
      socketFactory: () => {
        const sock = new MockSocket();
        sockets.push(sock);
        return sock as unknown as BaileysSocket;
      },
      mediaDownloader: async (message) => {
        downloads.push(message);
        if (!message.message?.imageMessage?.mediaKey) throw Object.assign(new Error('media gone'), { output: { statusCode: 410 } });
        return new Uint8Array(Buffer.from('JPEGBYTES'));
      },
    });
    return transport as WhatsAppTransport;
  };
  return {
    createTransport,
    sockets,
    downloads,
    get transport() {
      return transport!;
    },
    get loadMessage() {
      return loadMessage;
    },
    async fire(events: Events) {
      sockets.at(-1)!.fire(events);
      await transport!.idle();
    },
  };
}

async function waitFor(check: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('Baileys transport wired to the store and MCP (mocked socket)', () => {
  it('pairs by QR, re-arms an expired unpaired session, and reports connected', async () => {
    const wa = setupBaileys(false);
    const logs: string[] = [];
    server = await startServer(config({ WHATSAPP_MCP_TRANSPORT: 'baileys' }), {
      createTransport: wa.createTransport,
      log: (line) => logs.push(line),
    });
    expect(wa.sockets).toHaveLength(1);
    const client = await connectClient(new URL('/mcp', server.url));

    await wa.fire({ 'connection.update': { qr: 'QR-PAYLOAD-1' } });
    const first = await client.callTool({ name: 'whatsapp_start_pairing', arguments: {} });
    expect((first.structuredContent as { challenge: { qr: string } }).challenge.qr).toBe('QR-PAYLOAD-1');
    expect((first.content as Array<{ type: string; mimeType?: string }>).find((b) => b.type === 'image')?.mimeType).toBe('image/png');

    // QR refs run out: Baileys closes the unpaired socket (408) and the adapter goes to disconnected.
    await wa.fire({
      'connection.update': { connection: 'close', lastDisconnect: { error: Object.assign(new Error('QR refs attempts ended'), { output: { statusCode: 408 } }), date: new Date() } },
    });
    expect(wa.transport.status().state).toBe('disconnected');

    const pending = client.callTool({ name: 'whatsapp_start_pairing', arguments: { method: 'qr' } });
    await waitFor(() => wa.sockets.length === 2 && wa.sockets[1]!.handler !== null);
    await wa.fire({ 'connection.update': { qr: 'QR-PAYLOAD-2' } });
    const second = await pending;
    expect((second.structuredContent as { challenge: { qr: string } }).challenge.qr).toBe('QR-PAYLOAD-2');

    const phone = await client.callTool({ name: 'whatsapp_start_pairing', arguments: { method: 'phone_code', phoneNumber: '15550001111' } });
    expect((phone.structuredContent as { challenge: { code: string } }).challenge.code).toBe('ABCD1234');
    expect(wa.sockets[1]!.pairingCalls).toEqual(['15550001111']);

    wa.sockets[1]!.user = { id: '15559990000:4@s.whatsapp.net', name: 'Me' };
    await wa.fire({ 'connection.update': { connection: 'open' } });
    const status = await client.callTool({ name: 'whatsapp_get_status', arguments: {} });
    expect((status.structuredContent as { status: ConnectionStatus }).status).toMatchObject({
      state: 'connected',
      account: { id: '15559990000@s.whatsapp.net', name: 'Me' },
    });
    await client.close();
    expect(logs).toContain('whatsapp: awaiting_pairing');
    expect(logs).toContain('whatsapp: connected');
    expect(logs.join('\n')).not.toMatch(/QR-PAYLOAD/);
  });

  it('stores inbound messages with raw payloads and uses them for replies and media downloads', async () => {
    const wa = setupBaileys(true);
    server = await startServer(config({ WHATSAPP_MCP_TRANSPORT: 'baileys' }), { createTransport: wa.createTransport });
    wa.sockets[0]!.user = { id: '15559990000:4@s.whatsapp.net', name: 'Me' };
    await wa.fire({ 'connection.update': { connection: 'open' } });
    const client = await connectClient(new URL('/mcp', server.url));

    const inbound: WAMessage = {
      key: { remoteJid: PN, fromMe: false, id: 'IN-IMG' },
      message: { imageMessage: { mimetype: 'image/jpeg', caption: 'sunset', mediaKey: new Uint8Array([1, 2, 3]), directPath: '/v/x', fileLength: 9 } },
      messageTimestamp: TS,
      pushName: 'Pat',
    };
    await wa.fire({ 'messages.upsert': { messages: [inbound], type: 'notify' } });
    const stored = server.store.getMessage({ chatId: PN, messageId: 'IN-IMG' });
    expect(stored?.message).toMatchObject({ kind: 'image', text: 'sunset', senderName: 'Pat' });
    expect(stored?.raw).toContain('IN-IMG');

    // A message the adapter never saw in this process (e.g. synced before a restart).
    const old: WAMessage = { key: { remoteJid: PN, fromMe: false, id: 'OLD-TEXT' }, message: { conversation: 'from last week' }, messageTimestamp: TS - 86_400 };
    server.store.apply({
      type: 'messages',
      source: 'history',
      items: [
        {
          message: {
            id: 'OLD-TEXT', chatId: PN, senderId: PN, senderName: 'Pat', fromMe: false, timestamp: new Date((TS - 86_400) * 1000).toISOString(),
            kind: 'text', text: 'from last week', media: null, quotedMessageId: null, status: null, editedAt: null, deleted: false,
          },
          raw: serializeWAMessage(old),
        },
      ],
    });
    expect(wa.loadMessage?.({ chatId: PN, messageId: 'OLD-TEXT' })).toBe(serializeWAMessage(old));

    const reply = await client.callTool({ name: 'whatsapp_send_text', arguments: { chatId: PN, text: 'replying', replyTo: 'OLD-TEXT' } });
    expect(reply.isError).toBeFalsy();
    expect(wa.sockets[0]!.sent[0]!.options?.quoted?.message).toEqual({ conversation: 'from last week' });

    const download = await client.callTool({ name: 'whatsapp_download_media', arguments: { chatId: PN, messageId: 'IN-IMG' } });
    expect(download.structuredContent).toMatchObject({ inline: true, dataBase64: Buffer.from('JPEGBYTES').toString('base64'), media: { mimeType: 'image/jpeg', sizeBytes: 9 } });
    expect(wa.downloads[0]?.key.id).toBe('IN-IMG');
    expect(JSON.stringify(download)).not.toContain('mediaKey');

    const noMedia = await client.callTool({ name: 'whatsapp_list_messages', arguments: { chatId: PN } });
    expect(JSON.stringify(noMedia)).not.toContain('"raw"');
    await client.close();
  });
});

describe('whatsapp-mcp serve (CLI process)', () => {
  it('starts with the fake transport, creates the store, and exits 0 on SIGTERM', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'serve'], {
      cwd: repoRoot,
      env: {
        PATH: process.env.PATH,
        WHATSAPP_MCP_TOKEN: TEST_TOKEN,
        WHATSAPP_MCP_DATA_ENCRYPTION_KEY: DATA_KEY,
        WHATSAPP_MCP_PORT: '0',
        WHATSAPP_MCP_DATA_DIR: dataDir,
        WHATSAPP_MCP_TRANSPORT: 'fake',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    try {
      await waitFor(() => /listening on (http:\/\/[^ ]+)/.test(stderr), 10_000);
      const base = /listening on (http:\/\/[^ ]+)/.exec(stderr)![1]!;
      expect(stderr).toContain('transport: fake');
      expect((await fetch(`${base}/healthz`)).status).toBe(200);
      expect((await fetch(`${base}/mcp`, { method: 'POST' })).status).toBe(401);
      expect(existsSync(join(dataDir, 'whatsapp.db'))).toBe(true);
    } finally {
      child.kill('SIGTERM');
    }
    expect(await exited).toBe(0);
    expect(stderr).toContain('received SIGTERM, shutting down');
  }, 20_000);
});
