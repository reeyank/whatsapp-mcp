import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export type DataProtectionErrorCode =
  | 'config'
  | 'invalid_key'
  | 'missing_key'
  | 'key_mismatch'
  | 'decrypt_failed'
  | 'corrupt_data'
  | 'unsupported_version'
  | 'corrupt_store'
  | 'corrupt_auth'
  | 'legacy_store';

export class DataProtectionError extends Error {
  override name = 'DataProtectionError';
  constructor(
    readonly code: DataProtectionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export const MASTER_KEY_BYTES = 32;
export const DATA_KEY_BYTES = 32;
export const GCM_IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;
export const KEY_FILE_VERSION = 1;
export const DATA_KEY_VERSION = 1;
export const VALUE_VERSION = 'v1';
export const KEY_FILE_NAME = 'key.json';
export const MAX_KEY_ID_LENGTH = 64;

export interface MasterKeyConfig {
  key: Buffer;
  keyId: string;
}

export interface DataKeyFile {
  version: number;
  keyVersion: number;
  keyId: string;
  algorithm: 'AES-256-GCM';
  createdAt: string;
  iv: string;
  tag: string;
  wrappedKey: string;
}

/**
 * Parse a 32-byte master key from hex (64 chars) or base64/base64url. The raw
 * value never appears in thrown messages.
 */
export function decodeMasterKey(raw: string | undefined, envName: string): Buffer {
  if (raw === undefined || raw.trim() === '') {
    throw new DataProtectionError(
      'config',
      `${envName} is required (generate a random 32-byte key with: openssl rand -base64 32)`,
    );
  }
  const value = raw.trim();
  let decoded: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    decoded = Buffer.from(value, 'hex');
  } else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    decoded = Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  } else {
    throw new DataProtectionError(
      'config',
      `${envName} is not valid hex or base64; provide 32 random bytes encoded as hex or base64`,
    );
  }
  if (decoded.length !== MASTER_KEY_BYTES) {
    throw new DataProtectionError(
      'config',
      `${envName} must decode to exactly 32 bytes (${MASTER_KEY_BYTES * 8} bits); provide 32 random bytes encoded as hex or base64`,
    );
  }
  return decoded;
}

export function validateKeyId(raw: string | undefined, envName: string, fallback = '1'): string {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = raw.trim();
  if (value.length > MAX_KEY_ID_LENGTH || !/^[A-Za-z0-9._-]+$/.test(value)) {
    throw new DataProtectionError(
      'config',
      `${envName} must be 1-${MAX_KEY_ID_LENGTH} characters of letters, digits, dot, underscore, or hyphen`,
    );
  }
  return value;
}

export function randomKey(bytes = DATA_KEY_BYTES): Buffer {
  return randomBytes(bytes);
}

function keyFileAad(keyId: string, userId: string): string {
  return `wa-mcp:data-key:${KEY_FILE_VERSION}:${keyId}:user:${userId}`;
}

export function encryptDataKeyFile(
  dek: Buffer,
  masterKey: Buffer,
  keyId: string,
  userId: string,
  createdAt = new Date().toISOString(),
): DataKeyFile {
  if (dek.length !== DATA_KEY_BYTES) throw new DataProtectionError('invalid_key', 'Data key must be 32 bytes');
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', masterKey, iv, { authTagLength: GCM_TAG_BYTES });
  cipher.setAAD(Buffer.from(keyFileAad(keyId, userId), 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
  return {
    version: KEY_FILE_VERSION,
    keyVersion: DATA_KEY_VERSION,
    keyId,
    algorithm: 'AES-256-GCM',
    createdAt,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    wrappedKey: ciphertext.toString('base64'),
  };
}

export function decryptDataKeyFile(file: unknown, masterKey: Buffer, keyId: string, userId: string): { dek: Buffer; keyVersion: number } {
  if (!file || typeof file !== 'object') {
    throw new DataProtectionError('corrupt_data', `User data key file for ${userId} is malformed`);
  }
  const f = file as Partial<DataKeyFile>;
  if (f.version !== KEY_FILE_VERSION) {
    throw new DataProtectionError(
      'unsupported_version',
      `User data key file version ${String(f.version)} is not supported by this build (expected ${KEY_FILE_VERSION})`,
    );
  }
  if (f.algorithm !== 'AES-256-GCM') {
    throw new DataProtectionError('corrupt_data', `User data key file for ${userId} uses an unsupported algorithm`);
  }
  if (typeof f.keyId !== 'string' || f.keyId.length === 0) {
    throw new DataProtectionError('corrupt_data', `User data key file for ${userId} is missing its key id`);
  }
  if (f.keyId !== keyId) {
    throw new DataProtectionError(
      'key_mismatch',
      `User data key for ${userId} is wrapped with master key id "${f.keyId}", but this server is configured with id "${keyId}" (wrong master key or key rotation not completed)`,
    );
  }
  if (typeof f.iv !== 'string' || typeof f.tag !== 'string' || typeof f.wrappedKey !== 'string') {
    throw new DataProtectionError('corrupt_data', `User data key file for ${userId} is malformed`);
  }
  let iv: Buffer;
  let tag: Buffer;
  let wrapped: Buffer;
  try {
    iv = Buffer.from(f.iv, 'base64');
    tag = Buffer.from(f.tag, 'base64');
    wrapped = Buffer.from(f.wrappedKey, 'base64');
  } catch {
    throw new DataProtectionError('corrupt_data', `User data key file for ${userId} is malformed`);
  }
  if (iv.length !== GCM_IV_BYTES || tag.length !== GCM_TAG_BYTES || wrapped.length !== DATA_KEY_BYTES) {
    throw new DataProtectionError('corrupt_data', `User data key file for ${userId} is malformed`);
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', masterKey, iv, { authTagLength: GCM_TAG_BYTES });
    decipher.setAAD(Buffer.from(keyFileAad(keyId, userId), 'utf8'));
    decipher.setAuthTag(tag);
    const dek = Buffer.concat([decipher.update(wrapped), decipher.final()]);
    if (dek.length !== DATA_KEY_BYTES) throw new Error('bad key length');
    const keyVersion = typeof f.keyVersion === 'number' && Number.isInteger(f.keyVersion) && f.keyVersion >= 1 ? f.keyVersion : DATA_KEY_VERSION;
    if (keyVersion !== DATA_KEY_VERSION) {
      throw new DataProtectionError(
        'unsupported_version',
        `User data key version ${keyVersion} for ${userId} is not supported by this build (expected ${DATA_KEY_VERSION})`,
      );
    }
    return { dek, keyVersion };
  } catch (error) {
    if (error instanceof DataProtectionError) throw error;
    throw new DataProtectionError(
      'key_mismatch',
      `Could not unlock user data for ${userId}: the master encryption key is wrong or the user key file was tampered with`,
    );
  }
}

export function deriveSubkey(dek: Buffer, info: string): Buffer {
  return Buffer.from(hkdfSync('sha256', dek, Buffer.alloc(0), Buffer.from(info, 'utf8'), 32));
}

export function hmacHex(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

export function sealValue(subkey: Buffer, keyVersion: number, plaintext: Buffer | string, aad: string): string {
  const iv = randomBytes(GCM_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', subkey, iv, { authTagLength: GCM_TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final(), cipher.getAuthTag()]);
  return `${VALUE_VERSION}.${keyVersion}.${iv.toString('base64')}.${ciphertext.toString('base64')}`;
}

export function openValue(subkey: Buffer, expectedKeyVersion: number, value: string, aad: string, what = 'Encrypted user data'): Buffer {
  if (typeof value !== 'string') throw new DataProtectionError('corrupt_data', `${what} is malformed`);
  const parts = value.split('.');
  if (parts.length !== 4 || parts[0] !== VALUE_VERSION) {
    throw new DataProtectionError('corrupt_data', `${what} is malformed or uses an unsupported format`);
  }
  const keyVersion = Number(parts[1]);
  if (!Number.isInteger(keyVersion) || keyVersion < 1) {
    throw new DataProtectionError('corrupt_data', `${what} has an invalid key version`);
  }
  if (keyVersion !== expectedKeyVersion) {
    throw new DataProtectionError(
      'unsupported_version',
      `${what} is encrypted with key version ${keyVersion}, but the active user key is version ${expectedKeyVersion}`,
    );
  }
  let iv: Buffer;
  let body: Buffer;
  try {
    iv = Buffer.from(parts[2]!, 'base64');
    body = Buffer.from(parts[3]!, 'base64');
  } catch {
    throw new DataProtectionError('corrupt_data', `${what} is malformed`);
  }
  if (iv.length !== GCM_IV_BYTES || body.length < GCM_TAG_BYTES) {
    throw new DataProtectionError('corrupt_data', `${what} is malformed`);
  }
  const ciphertext = body.subarray(0, body.length - GCM_TAG_BYTES);
  const tag = body.subarray(body.length - GCM_TAG_BYTES);
  try {
    const decipher = createDecipheriv('aes-256-gcm', subkey, iv, { authTagLength: GCM_TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new DataProtectionError(
      'decrypt_failed',
      `${what} could not be decrypted: the key is wrong or the data was tampered with`,
    );
  }
}

/** Constant-time string comparison for small metadata checks. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}
