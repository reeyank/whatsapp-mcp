import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/client';
import { DataProtectionError, SqliteMessageStore, detectStoreFormat, listLegacyAuthFiles, verifyEncryptedAuthDir, type Message } from 'whatsapp-mcp';
import { afterEach, describe, expect, it } from 'vitest';
import { HostedDataProtection } from '../server/data-protection.js';
import { api, authorize, connectMcp, registerClient, signUp, startTestServer, TEST_DATA_ENCRYPTION_KEY } from './helpers.js';

const MASTER_KEY = Buffer.from(TEST_DATA_ENCRYPTION_KEY, 'base64');
const OTHER_KEY = Buffer.alloc(32, 0x66).toString('base64');
const NOW = Date.now();
const ALICE = '15550004444@s.whatsapp.net';

function message(id: string, text: string, timestamp: Date, extra: Partial<Message> = {}): Message {
  return {
    id, chatId: ALICE, senderId: ALICE, senderName: 'Encrypted Friend', fromMe: false, timestamp: timestamp.toISOString(),
    kind: 'text', text, media: null, quotedMessageId: null, status: null, editedAt: null, deleted: false, ...extra,
  };
}
function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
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
async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

describe('hosted encrypted data, retention, migration, and preflight', () => {
  it('encrypts hosted message content while preserving MCP search/list/context and enforcing retention', async () => {
    const server = await startTestServer({ HOSTED_MESSAGE_RETENTION_DAYS: '30', HOSTED_MAX_STORED_MESSAGES: '2' });
    let client: Client | undefined;
    try {
      const base = server.base;
      const user = await signUp(base, 'encrypted@example.com');
      const registered = await registerClient(base);
      client = await connectMcp(base, (await authorize(base, user, registered.client_id)).access_token);
      const pairing = await api(base, user, '/api/whatsapp/pairing', { method: 'POST', body: { method: 'qr' } });
      expect(pairing.status).toBe(200);
      server.factory.fake(user.id).completePairing();
      await waitFor(() => server.app.sessions.peek(user.id)?.transport.status().state === 'connected');

      server.factory.fake(user.id).receive([
        message('MSGID-OLD-EXPIRED-000', 'HOSTED-EXPIRED-SECRET-111', new Date(NOW - 40 * 86_400_000)),
        message('MSGID-ONE-ALPHA-111', 'HOSTED-SECRET-ONE-222', new Date(NOW - 3 * 86_400_000)),
        message('MSGID-TWO-BETA-222', 'HOSTED-SECRET-TWO-333', new Date(NOW - 2 * 86_400_000)),
        message('MSGID-THREE-GAMMA-333', 'HOSTED-SECRET-THREE-444', new Date(NOW - 86_400_000)),
      ]);

      const listed = JSON.stringify(await client.callTool({ name: 'whatsapp_list_messages', arguments: { chatId: ALICE } }));
      expect(listed).toContain('HOSTED-SECRET-THREE-444');
      expect(listed).toContain('HOSTED-SECRET-TWO-333');
      expect(listed).not.toContain('HOSTED-SECRET-ONE-222');
      expect(listed).not.toContain('HOSTED-EXPIRED-SECRET-111');
      const search = JSON.stringify(await client.callTool({ name: 'whatsapp_search_messages', arguments: { query: 'HOSTED-SECRET-THREE' } }));
      expect(search).toContain('MSGID-THREE-GAMMA-333');
      expect(JSON.stringify(await client.callTool({ name: 'whatsapp_search_messages', arguments: { query: 'EXPIRED-SECRET' } }))).not.toContain('MSGID-OLD-EXPIRED-000');

      const userDir = join(server.dataDir, 'users', user.id);
      expect(detectStoreFormat(join(userDir, 'whatsapp.db'))).toBe('encrypted');
      expect(statSync(join(userDir, 'key.json')).mode & 0o077).toBe(0);
      assertNoPlaintext(userDir, [ALICE, 'HOSTED-SECRET-TWO-333', 'HOSTED-SECRET-THREE-444', 'Encrypted Friend', 'MSGID-TWO-BETA-222', 'MSGID-THREE-GAMMA-333']);
      expect(await (await fetch(`${base}/healthz`)).json()).toMatchObject({ ok: true, dataEncryption: 'ok' });
    } finally {
      await client?.close();
      await server.close();
    }
  });

  it('migrates legacy plaintext hosted users at startup, verifies encrypted auth, and rejects the wrong key', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'wa-hosted-migrate-'));
    try {
      const userId = 'legacyuser';
      const userDir = join(dataDir, 'users', userId);
      mkdirSync(join(userDir, 'auth'), { recursive: true, mode: 0o700 });
      const legacy = new SqliteMessageStore(join(userDir, 'whatsapp.db'));
      legacy.apply({
        type: 'chats',
        chats: [{ id: ALICE, kind: 'direct', name: 'LEGACY-HOSTED-CHAT', unreadCount: 0, lastMessageAt: new Date(NOW - 86_400_000).toISOString(), archived: false, pinned: false, mutedUntil: null }],
      });
      legacy.apply({
        type: 'messages',
        source: 'history',
        items: [
          { message: message('L1', 'LEGACY-HOSTED-EXPIRED', new Date(NOW - 45 * 86_400_000)), raw: null },
          { message: message('L2', 'LEGACY-HOSTED-KEPT-777', new Date(NOW - 86_400_000)), raw: '{"legacy":"RAW-HOSTED-MARKER"}' },
        ],
      });
      legacy.close();
      writeFileSync(join(userDir, 'auth', 'creds.json'), JSON.stringify({ me: { id: '15550009999:4@s.whatsapp.net', name: 'Hosted Legacy' }, advSecretKey: 'HOSTED-AUTH-SECRET-MARKER' }));
      writeFileSync(
        join(userDir, 'auth', 'pre-key-7.json'),
        JSON.stringify({ public: { type: 'Buffer', data: Buffer.from([1, 2]).toString('base64') }, private: { type: 'Buffer', data: Buffer.from([3, 4]).toString('base64') } }),
      );
      chmodSync(join(userDir, 'auth', 'creds.json'), 0o600);
      chmodSync(join(userDir, 'auth', 'pre-key-7.json'), 0o600);

      const server = await startTestServer({ HOSTED_MESSAGE_RETENTION_DAYS: '30', HOSTED_MAX_STORED_MESSAGES: '10' }, { dataDir });
      try {
        expect(detectStoreFormat(join(userDir, 'whatsapp.db'))).toBe('encrypted');
        expect(existsSync(join(userDir, 'key.json'))).toBe(true);
        expect(listLegacyAuthFiles(join(userDir, 'auth'))).toEqual([]);
        const prepared = server.app.dataProtection.prepareUser(userId);
        expect(verifyEncryptedAuthDir(join(userDir, 'auth'), prepared.protection)).toMatchObject({ hasCredentials: true, entries: 2 });
        assertNoPlaintext(userDir, [ALICE, 'LEGACY-HOSTED-CHAT', 'LEGACY-HOSTED-KEPT-777', 'RAW-HOSTED-MARKER', '15550009999', 'HOSTED-AUTH-SECRET-MARKER', 'creds.json', 'pre-key']);
        const store = server.app.dataProtection.openStore(userId, userDir);
        try {
          expect(store.listMessages({ chatId: ALICE, limit: 10 }).items.map((m) => m.id)).toEqual(['L2']);
          expect(store.searchMessages({ query: 'LEGACY-HOSTED-KEPT', limit: 5 }).items).toHaveLength(1);
          expect(store.searchMessages({ query: 'LEGACY-HOSTED-EXPIRED', limit: 5 }).items).toEqual([]);
          expect(store.getMessage({ chatId: ALICE, messageId: 'L2' })?.raw).toBe('{"legacy":"RAW-HOSTED-MARKER"}');
        } finally {
          store.close();
        }
      } finally {
        await server.close();
      }
      const beforeFiles = readdirSync(userDir).sort();
      const beforeStore = digest(join(userDir, 'whatsapp.db'));
      await expect(startTestServer({ HOSTED_DATA_ENCRYPTION_KEY: OTHER_KEY }, { dataDir })).rejects.toThrow(/master encryption key is wrong|tampered|Could not unlock/i);
      expect(readdirSync(userDir).sort()).toEqual(beforeFiles);
      expect(digest(join(userDir, 'whatsapp.db'))).toBe(beforeStore);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('keeps HostedDataProtection per-user keys isolated and refuses missing key files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wa-hosted-dp-'));
    try {
      const protection = new HostedDataProtection({ dataRoot: root, masterKey: MASTER_KEY, masterKeyId: '1', retention: { maxAgeMs: 30 * 86_400_000, maxMessages: 10 } });
      expect(protection.prepareUser('user-a')).toMatchObject({ createdKey: true, storeFormat: 'created' });
      const dir = protection.userDir('user-a');
      expect(() => protection.userDir('../escape')).toThrow(DataProtectionError);
      protection.prepareUser('user-b');
      writeFileSync(join(protection.userDir('user-b'), 'key.json'), readFileSync(join(dir, 'key.json')));
      expect(() => protection.prepareUser('user-b')).toThrow(/tampered|wrong|user/i);
      rmSync(join(dir, 'key.json'));
      expect(() => protection.prepareUser('user-a')).toThrow(/key\.json is missing|key file is missing/i);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
