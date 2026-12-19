import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DataProtectionError,
  decodeMasterKey,
  decryptDataKeyFile,
  deriveSubkey,
  encryptDataKeyFile,
  keyFilePath,
  loadOrCreateUserProtection,
  openValue,
  randomKey,
  sealValue,
} from '../src/security/index.js';

const KEY = Buffer.alloc(32, 0x11);
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wa-crypto-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('master key parsing', () => {
  it('accepts 32 bytes as hex/base64/base64url and rejects bad values without echoing them', () => {
    for (const value of [KEY.toString('hex'), KEY.toString('base64'), KEY.toString('base64url'), ` ${KEY.toString('base64')}\n`]) {
      expect(decodeMasterKey(value, 'TEST_KEY')).toEqual(KEY);
    }
    for (const [value, pattern] of [
      [undefined, /required/],
      ['not a key!!', /not valid hex or base64/],
      [Buffer.alloc(16).toString('base64'), /exactly 32 bytes/],
    ] as Array<[string | undefined, RegExp]>) {
      let caught: unknown;
      try {
        decodeMasterKey(value, 'TEST_KEY');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DataProtectionError);
      expect((caught as Error).message).toMatch(pattern);
      expect((caught as Error).message).not.toContain(String(value));
    }
  });
});

describe('envelope encryption', () => {
  it('wraps a DEK with fresh nonces and rejects wrong key/id/user and tampering', () => {
    const dek = randomKey();
    const file = encryptDataKeyFile(dek, KEY, '1', 'user-a');
    const again = encryptDataKeyFile(dek, KEY, '1', 'user-a');
    expect(again.iv).not.toBe(file.iv);
    expect(again.wrappedKey).not.toBe(file.wrappedKey);
    expect(JSON.stringify(file)).not.toContain(dek.toString('base64'));
    expect(decryptDataKeyFile(file, KEY, '1', 'user-a').dek).toEqual(dek);
    expect(() => decryptDataKeyFile(file, randomKey(), '1', 'user-a')).toThrow(/wrong|tampered/i);
    expect(() => decryptDataKeyFile(file, KEY, '2', 'user-a')).toThrow(/key id/);
    expect(() => decryptDataKeyFile(file, KEY, '1', 'user-b')).toThrow(DataProtectionError);
    expect(() => decryptDataKeyFile({ ...file, tag: Buffer.alloc(16, 2).toString('base64') }, KEY, '1', 'user-a')).toThrow(DataProtectionError);
  });

  it('seals values with random nonces and AAD/version binding', () => {
    const key = deriveSubkey(randomKey(), 'test');
    const aad = 'user:user-a|file:whatsapp.db|row:messages:1';
    const sealed = sealValue(key, 1, 'secret-message', aad);
    expect(sealed).not.toBe(sealValue(key, 1, 'secret-message', aad));
    expect(openValue(key, 1, sealed, aad).toString('utf8')).toBe('secret-message');
    expect(() => openValue(key, 1, sealed, `${aad}-other`)).toThrow(DataProtectionError);
    expect(() => openValue(deriveSubkey(randomKey(), 'test'), 1, sealed, aad)).toThrow(DataProtectionError);
    expect(() => openValue(key, 2, sealed, aad)).toThrow(/version/);
    expect(() => openValue(key, 1, sealed.slice(0, 20) + (sealed[20] === 'A' ? 'B' : 'A') + sealed.slice(21), aad)).toThrow(DataProtectionError);
  });
});

describe('user key files', () => {
  it('creates a private key.json, loads it, and fails on missing/wrong key or copied key files', () => {
    const created = loadOrCreateUserProtection({ userId: 'user-a', dir, masterKey: KEY, masterKeyId: '1' });
    expect(created.createdKey).toBe(true);
    expect(statSync(keyFilePath(dir)).mode & 0o077).toBe(0);
    const loaded = loadOrCreateUserProtection({ userId: 'user-a', dir, masterKey: KEY, masterKeyId: '1' });
    const sealed = loaded.protection.sealStoreString('row:1', 'secret');
    expect(loaded.protection.openStoreString('row:1', sealed)).toBe('secret');
    expect(() => loaded.protection.openStoreString('row:2', sealed)).toThrow(DataProtectionError);

    expect(() => loadOrCreateUserProtection({ userId: 'user-a', dir: join(dir, 'missing'), masterKey: KEY, masterKeyId: '1', createIfMissing: false })).toThrow(/missing/);
    expect(() => loadOrCreateUserProtection({ userId: 'user-a', dir, masterKey: randomKey(), masterKeyId: '1' })).toThrow(/wrong|tampered/i);
    writeFileSync(keyFilePath(dir), '{broken');
    expect(() => loadOrCreateUserProtection({ userId: 'user-a', dir, masterKey: KEY, masterKeyId: '1' })).toThrow(/corrupt/);
  });
});
