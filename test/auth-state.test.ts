import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useMultiFileAuthState } from 'baileys';
import {
  DataProtectionError,
  UserDataProtection,
  createEncryptedAuthState,
  hasEncryptedCredentials,
  listLegacyAuthFiles,
  loadOrCreateUserProtection,
  migrateLegacyAuthDirectory,
  randomKey,
  verifyEncryptedAuthDir,
} from '../src/security/index.js';

const MASTER_KEY = Buffer.alloc(32, 0x31);
const ADV_SECRET = 'fixture-only';
const PN = '15550001111@s.whatsapp.net';
const ME = '15550009999:4@s.whatsapp.net';

let dir: string;
let folder: string;
let protection: UserDataProtection;

function scanMarkers(folder: string, markers: string[]): void {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    const bytes = readFileSync(path);
    for (const marker of markers) {
      expect(bytes.includes(Buffer.from(marker, 'utf8')), `${marker} leaked in ${name}`).toBe(false);
      expect(name.includes(marker), `${marker} leaked in filename ${name}`).toBe(false);
    }
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wa-auth-state-'));
  folder = join(dir, 'auth');
  protection = loadOrCreateUserProtection({ userId: 'user-a', dir: join(dir, 'keys'), masterKey: MASTER_KEY, masterKeyId: '1' }).protection;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('encrypted Baileys auth state', () => {
  it('writes only encrypted entries and round-trips creds and signal keys across reopen', async () => {
    const handle = await createEncryptedAuthState(folder, protection);
    handle.state.creds.me = { id: ME, name: 'Me' };
    handle.state.creds.account = {};
    handle.state.creds.advSecretKey = ADV_SECRET;
    await handle.saveCreds();
    await handle.state.keys.set({
      'pre-key': { '123': { public: new Uint8Array([1, 2, 3, 4]), private: new Uint8Array([5, 6, 7, 8]) } },
      session: { [PN]: new Uint8Array([9, 8, 7, 6]) },
      'lid-mapping': { [PN]: '987654321012345@lid' },
    });

    expect(hasEncryptedCredentials(folder)).toBe(true);
    expect(statSync(folder).mode & 0o077).toBe(0);
    const files = readdirSync(folder).sort();
    expect(files).toContain('creds.enc');
    expect(files.every((name) => name === 'creds.enc' || /^k-[0-9a-f]{64}\.enc$/.test(name))).toBe(true);
    for (const name of files) {
      const content = readFileSync(join(folder, name), 'utf8');
      expect(content).toMatch(/^v1\.1\./);
      expect(() => JSON.parse(content)).toThrow();
    }
    scanMarkers(folder, [PN, '15550009999', ADV_SECRET, 'advSecretKey', 'pre-key', 'session', 'creds.json']);
    expect(verifyEncryptedAuthDir(folder, protection)).toMatchObject({ hasCredentials: true });

    const reopened = await createEncryptedAuthState(folder, protection);
    expect(reopened.state.creds.me).toMatchObject({ id: ME, name: 'Me' });
    expect(reopened.state.creds.advSecretKey).toBe(ADV_SECRET);
    const pre = await reopened.state.keys.get('pre-key', ['123', 'missing']);
    expect(Buffer.from(pre['123']!.public)).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(Buffer.from((await reopened.state.keys.get('session', [PN]))[PN]!)).toEqual(Buffer.from([9, 8, 7, 6]));
    expect((await reopened.state.keys.get('lid-mapping', [PN]))[PN]).toBe('987654321012345@lid');
    await reopened.state.keys.set({ session: { [PN]: null } });
    expect(await reopened.state.keys.get('session', [PN])).toEqual({});
  });

  it('fails closed on wrong key, swapped or tampered files, and plaintext leftovers', async () => {
    const handle = await createEncryptedAuthState(folder, protection);
    handle.state.creds.me = { id: ME, name: 'Me' };
    await handle.saveCreds();
    await handle.state.keys.set({ session: { [PN]: new Uint8Array([1, 2]) } });
    const keyFile = readdirSync(folder).find((name) => name.startsWith('k-'))!;
    const wrong = new UserDataProtection('user-a', randomKey(), '1');
    expect(() => verifyEncryptedAuthDir(folder, wrong)).toThrow(DataProtectionError);
    await expect(createEncryptedAuthState(folder, wrong)).rejects.toThrow(DataProtectionError);

    const creds = readFileSync(join(folder, 'creds.enc'), 'utf8');
    const key = readFileSync(join(folder, keyFile), 'utf8');
    writeFileSync(join(folder, 'creds.enc'), key);
    writeFileSync(join(folder, keyFile), creds);
    expect(() => verifyEncryptedAuthDir(folder, protection)).toThrow(DataProtectionError);
    writeFileSync(join(folder, 'creds.enc'), creds.slice(0, 20) + (creds[20] === 'A' ? 'B' : 'A') + creds.slice(21));
    expect(() => verifyEncryptedAuthDir(folder, protection)).toThrow(DataProtectionError);
    await expect(createEncryptedAuthState(folder, protection)).rejects.toThrow(DataProtectionError);

    writeFileSync(join(folder, 'creds.json'), '{"me":{"id":"x"}}');
    await expect(createEncryptedAuthState(folder, protection)).rejects.toThrow(/Plaintext WhatsApp credentials are present/);
  });
});

describe('legacy Baileys auth migration', () => {
  it('migrates multi-file auth state, preserves creds/keys, removes plaintext, and is idempotent', async () => {
    const legacy = await useMultiFileAuthState(folder);
    legacy.state.creds.me = { id: ME, name: 'Me' };
    legacy.state.creds.account = {};
    legacy.state.creds.advSecretKey = ADV_SECRET;
    await legacy.saveCreds();
    await legacy.state.keys.set({
      'pre-key': { '55': { public: new Uint8Array([1, 2]), private: new Uint8Array([3, 4]) } },
      session: { [PN]: new Uint8Array([9, 9]) },
      'lid-mapping': { [PN]: '987654321012345@lid' },
    });
    copyFileSync(join(folder, 'creds.json'), join(folder, 'creds.json.bak'));
    writeFileSync(join(folder, 'creds.json.tmp'), '{"partial":');

    expect(migrateLegacyAuthDirectory(folder, protection)).toBe(true);
    expect(listLegacyAuthFiles(folder)).toEqual([]);
    expect(readdirSync(folder).every((name) => name.endsWith('.enc'))).toBe(true);
    expect(verifyEncryptedAuthDir(folder, protection).hasCredentials).toBe(true);
    scanMarkers(folder, [PN, '15550009999', ADV_SECRET, 'advSecretKey', 'creds.json', 'pre-key', 'session']);
    const handle = await createEncryptedAuthState(folder, protection);
    expect(handle.state.creds.me).toMatchObject({ id: ME, name: 'Me' });
    expect(handle.state.creds.advSecretKey).toBe(ADV_SECRET);
    expect(Buffer.from((await handle.state.keys.get('pre-key', ['55']))['55']!.public)).toEqual(Buffer.from([1, 2]));
    expect(Buffer.from((await handle.state.keys.get('session', [PN]))[PN]!)).toEqual(Buffer.from([9, 9]));

    const snapshot = readdirSync(folder).sort().map((name) => [name, readFileSync(join(folder, name), 'utf8')]);
    expect(migrateLegacyAuthDirectory(folder, protection)).toBe(false);
    expect(readdirSync(folder).sort().map((name) => [name, readFileSync(join(folder, name), 'utf8')])).toEqual(snapshot);
  });

  it('recovers partial migration state and rejects corrupt plaintext', async () => {
    const legacy = await useMultiFileAuthState(folder);
    legacy.state.creds.me = { id: ME, name: 'Me' };
    legacy.state.creds.advSecretKey = ADV_SECRET;
    await legacy.saveCreds();
    await legacy.state.keys.set({ 'pre-key': { '1': { public: new Uint8Array([1]), private: new Uint8Array([2]) } } });
    expect(migrateLegacyAuthDirectory(folder, protection)).toBe(true);

    writeFileSync(join(folder, 'creds.json'), JSON.stringify({ me: { id: ME, name: 'Me' }, advSecretKey: ADV_SECRET }));
    writeFileSync(join(folder, 'pre-key-2.json'), '{broken primary');
    writeFileSync(
      join(folder, 'pre-key-2.json.bak'),
      JSON.stringify({ public: { type: 'Buffer', data: Buffer.from([7]).toString('base64') }, private: { type: 'Buffer', data: Buffer.from([8]).toString('base64') } }),
    );
    expect(migrateLegacyAuthDirectory(folder, protection)).toBe(true);
    expect(listLegacyAuthFiles(folder)).toEqual([]);
    const handle = await createEncryptedAuthState(folder, protection);
    expect(handle.state.creds.me?.id).toBe(ME);
    expect(Buffer.from((await handle.state.keys.get('pre-key', ['2']))['2']!.private)).toEqual(Buffer.from([8]));

  });
});
