import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { STORE_FILE_NAME } from '../store/index.js';
import {
  DATA_KEY_VERSION,
  KEY_FILE_NAME,
  DataProtectionError,
  decryptDataKeyFile,
  deriveSubkey,
  encryptDataKeyFile,
  hmacHex,
  openValue,
  randomKey,
  sealValue,
} from './crypto.js';

export const CREDS_FILE_NAME = 'creds.enc';
export const MIGRATING_STORE_PREFIX = `${STORE_FILE_NAME}.migrating`;
export const TEMP_MARKER = '.wa-tmp-';
export const SELF_HOSTED_USER_ID = 'self-hosted';

const STORE_CONTENT_INFO = 'whatsapp-mcp:store-content:v1';
const AUTH_CONTENT_INFO = 'whatsapp-mcp:auth-content:v1';
const AUTH_FILENAME_INFO = 'whatsapp-mcp:auth-filename:v1';
const INDEX_INFO = 'whatsapp-mcp:index:v1';

export function isTempFileName(name: string): boolean {
  return name.includes(TEMP_MARKER);
}

/** Atomically write a private file: temp in the same directory, fsync, rename, fsync directory. */
export function atomicWriteFileSync(path: string, data: string | Buffer, mode = 0o600): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = `${path}${TEMP_MARKER}${randomBytes(6).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = openSync(temp, 'wx', mode);
    writeFileSync(fd, data);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    chmodSync(temp, mode);
    renameSync(temp, path);
    try {
      const dirFd = openSync(dir, 'r');
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch {
      // Best effort: the file itself is already fsynced and renamed.
    }
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
    try {
      unlinkSync(temp);
    } catch {
      // ignore
    }
    throw error;
  }
}

export interface LoadProtectionOptions {
  userId: string;
  dir: string;
  masterKey: Buffer;
  masterKeyId: string;
  /** Create a new random per-user data key when `key.json` is absent. */
  createIfMissing?: boolean;
}

export interface LoadedProtection {
  protection: UserDataProtection;
  createdKey: boolean;
}

/**
 * Per-user envelope encryption context. The per-user data key (DEK) is
 * unwrapped once when the user's directory is opened; purpose-specific subkeys
 * are derived with HKDF and every ciphertext uses AES-256-GCM with a fresh
 * random nonce and AAD bound to this user, file, and purpose/row.
 */
export class UserDataProtection {
  readonly userId: string;
  readonly keyId: string;
  readonly keyVersion: number;
  private readonly storeKey: Buffer;
  private readonly authKey: Buffer;
  private readonly authNameKey: Buffer;
  private readonly indexKey: Buffer;
  private readonly dek: Buffer;

  constructor(userId: string, dek: Buffer, keyId: string, keyVersion = DATA_KEY_VERSION) {
    this.userId = userId;
    this.keyId = keyId;
    this.keyVersion = keyVersion;
    this.dek = dek;
    this.storeKey = deriveSubkey(dek, STORE_CONTENT_INFO);
    this.authKey = deriveSubkey(dek, AUTH_CONTENT_INFO);
    this.authNameKey = deriveSubkey(dek, AUTH_FILENAME_INFO);
    this.indexKey = deriveSubkey(dek, INDEX_INFO);
  }

  private storeAad(aad: string): string {
    return `user:${this.userId}|file:${STORE_FILE_NAME}|${aad}`;
  }

  private authAad(fileName: string): string {
    return `user:${this.userId}|purpose:auth|file:${fileName}`;
  }

  sealStore(aad: string, plaintext: string | Buffer): string {
    return sealValue(this.storeKey, this.keyVersion, plaintext, this.storeAad(aad));
  }

  openStore(aad: string, value: string, what = 'Encrypted store data'): Buffer {
    return openValue(this.storeKey, this.keyVersion, value, this.storeAad(aad), what);
  }

  sealStoreString(aad: string, plaintext: string): string {
    return this.sealStore(aad, plaintext);
  }

  openStoreString(aad: string, value: string, what = 'Encrypted store data'): string {
    return this.openStore(aad, value, what).toString('utf8');
  }

  sealAuth(fileName: string, plaintext: string): string {
    return sealValue(this.authKey, this.keyVersion, plaintext, this.authAad(fileName));
  }

  openAuth(fileName: string, value: string): string {
    return openValue(this.authKey, this.keyVersion, value, this.authAad(fileName), 'Encrypted WhatsApp credentials').toString('utf8');
  }

  /** Deterministic opaque filename for one Baileys key entry; hides type/id from directory listings. */
  authEntryFileName(type: string, id: string): string {
    return `k-${hmacHex(this.authNameKey, `auth\0${type}\0${id}`)}.enc`;
  }

  /** Deterministic blind index for identifiers (equality lookup / grouping only). */
  indexId(kind: 'chat' | 'message' | 'contact', value: string): string {
    return hmacHex(this.indexKey, `idx\0${kind}\0${value}`);
  }

  /** Keyed token hash used by the encrypted search index. */
  tokenHash(foldedToken: string): string {
    return hmacHex(this.indexKey, `tok\0${foldedToken}`);
  }

  /** Constant-time check of the unwrapped data key (used to verify a freshly written key file). */
  keyMatches(other: Buffer): boolean {
    return this.dek.length === other.length && timingSafeEqual(this.dek, other);
  }

  /** Zeroize derived key material on close (best effort in JS). */
  wipe(): void {
    for (const key of [this.dek, this.storeKey, this.authKey, this.authNameKey, this.indexKey]) key.fill(0);
  }
}

export function keyFilePath(dir: string): string {
  return join(dir, KEY_FILE_NAME);
}

export function loadOrCreateUserProtection(options: LoadProtectionOptions): LoadedProtection {
  const { userId, dir, masterKey, masterKeyId } = options;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const keyPath = keyFilePath(dir);
  if (!existsSync(keyPath)) {
    if (options.createIfMissing === false) {
      throw new DataProtectionError(
        'missing_key',
        `Cannot open encrypted user data for ${userId}: ${keyFilePath(dir)} is missing. Restore the user key file from backup; do not generate a new key over existing encrypted data.`,
      );
    }
    const dek = randomKey();
    const file = encryptDataKeyFile(dek, masterKey, masterKeyId, userId);
    atomicWriteFileSync(keyPath, JSON.stringify(file, null, 2));
    const readBack = loadExistingProtection({ userId, dir, masterKey, masterKeyId });
    if (!readBack.keyMatches(dek)) {
      dek.fill(0);
      throw new DataProtectionError('key_mismatch', `Could not verify the newly created data key for ${userId}`);
    }
    return { protection: readBack, createdKey: true };
  }
  return { protection: loadExistingProtection({ userId, dir, masterKey, masterKeyId }), createdKey: false };
}

function loadExistingProtection(options: Omit<LoadProtectionOptions, 'createIfMissing'>): UserDataProtection {
  const { userId, dir, masterKey, masterKeyId } = options;
  const keyPath = keyFilePath(dir);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(keyPath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new DataProtectionError(
        'missing_key',
        `Cannot open encrypted user data for ${userId}: key file is missing`,
      );
    }
    throw new DataProtectionError('corrupt_data', `User data key file for ${userId} is unreadable or corrupt`);
  }
  const { dek, keyVersion } = decryptDataKeyFile(parsed, masterKey, masterKeyId, userId);
  return new UserDataProtection(userId, dek, masterKeyId, keyVersion);
}
