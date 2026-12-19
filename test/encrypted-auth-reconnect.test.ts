import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AuthenticationState, BaileysEventMap, WAMessage } from 'baileys';
import { BaileysTransport, createEncryptedAuthState, loadOrCreateUserProtection, type BaileysAuthFactory } from '../src/index.js';
import type { BaileysSocket } from '../src/transport/baileys.js';

const MASTER_KEY = Buffer.alloc(32, 0x51);
const PN = '15550003333@s.whatsapp.net';
const ME = '15550009999:4@s.whatsapp.net';
const silentLogger = { level: 'silent' as const, child() { return this; }, trace() {}, debug() {}, info() {}, warn() {}, error() {} };

class FakeSocket {
  handler: ((events: Partial<BaileysEventMap>) => void) | null = null;
  user: BaileysSocket['user'] = undefined;
  ev = {
    process: (handler: (events: Partial<BaileysEventMap>) => void) => {
      this.handler = handler;
      return () => {
        this.handler = null;
      };
    },
  };
  signalRepository = { lidMapping: { getPNsForLIDs: async () => [] } };
  requestPairingCode = async () => 'ABCD1234';
  sendMessage = async () => ({ key: { remoteJid: PN, id: 'OUT', fromMe: true }, message: { conversation: '' }, messageTimestamp: 1 }) as WAMessage;
  logout = async () => {};
  end = async () => {};
  updateMediaMessage = async (m: WAMessage) => m;
  fire(events: Partial<BaileysEventMap>) {
    this.handler?.(events);
  }
}

function makeTransport(dataDir: string, authFactory: BaileysAuthFactory) {
  const sockets: FakeSocket[] = [];
  const auths: AuthenticationState[] = [];
  const transport = new BaileysTransport({
    dataDir,
    authFactory,
    logger: silentLogger,
    reconnectDelayMs: () => 1,
    socketFactory: (config) => {
      const socket = new FakeSocket();
      sockets.push(socket);
      auths.push((config as unknown as { auth: AuthenticationState }).auth);
      return socket as unknown as BaileysSocket;
    },
  });
  return { transport, sockets, auths };
}

function assertNoPlaintext(folder: string, markers: string[]): void {
  for (const name of readdirSync(folder)) {
    const bytes = readFileSync(join(folder, name));
    for (const marker of markers) {
      expect(bytes.includes(Buffer.from(marker, 'utf8')), `${marker} leaked in ${name}`).toBe(false);
      expect(name.includes(marker), `${marker} leaked in file name ${name}`).toBe(false);
    }
  }
}

let dir: string;
let dataDir: string;
let authDir: string;
let authFactory: BaileysAuthFactory;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wa-auth-reconnect-'));
  dataDir = join(dir, 'data');
  authDir = join(dataDir, 'auth');
  const { protection } = loadOrCreateUserProtection({ userId: 'self-hosted', dir, masterKey: MASTER_KEY, masterKeyId: '1' });
  authFactory = (folder) => createEncryptedAuthState(folder, protection);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('Baileys reconnect with encrypted auth state across restart', () => {
  it('persists creds and signal keys only encrypted and reconnects without QR after restart', async () => {
    const first = makeTransport(dataDir, authFactory);
    await first.transport.connect();
    const auth1 = first.auths[0]!;
    auth1.creds.me = { id: ME, name: 'Me' };
    auth1.creds.account = {};
    auth1.creds.advSecretKey = 'fixture-auth-adv';
    first.sockets[0]!.fire({ 'creds.update': {} });
    await first.transport.idle();
    await auth1.keys.set({ 'lid-mapping': { [PN]: '123456@lid' } });
    assertNoPlaintext(authDir, [ME, PN, 'fixture-auth-adv', 'creds.json', 'lid-mapping']);
    await first.transport.disconnect();

    const second = makeTransport(dataDir, authFactory);
    await second.transport.connect();
    const auth2 = second.auths[0]!;
    expect(auth2.creds.me).toMatchObject({ id: ME, name: 'Me' });
    expect(auth2.creds.advSecretKey).toBe('fixture-auth-adv');
    expect((await auth2.keys.get('lid-mapping', [PN]))[PN]).toBe('123456@lid');
    second.sockets[0]!.user = { id: ME, name: 'Me' };
    second.sockets[0]!.fire({ 'connection.update': { connection: 'open' } });
    await second.transport.idle();
    expect(second.transport.status().state).toBe('connected');
    await second.transport.disconnect();
  });

});
