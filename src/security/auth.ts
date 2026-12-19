import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataTypeMap,
  type SignalKeyStore,
} from 'baileys';
import { DataProtectionError } from './crypto.js';
import { CREDS_FILE_NAME, atomicWriteFileSync, isTempFileName, type UserDataProtection } from './context.js';
import type { BaileysAuthHandle } from '../transport/baileys.js';

const KEY_FILE_PATTERN = /^k-[0-9a-f]{64}\.enc$/;

/** Known Baileys signal-key types, longest first so type prefixes cannot collide. */
const LEGACY_KEY_TYPES = [
  'app-state-sync-version',
  'app-state-sync-key',
  'sender-key-memory',
  'message-secret',
  'identity-key',
  'pre-key',
  'sender-key',
  'device-list',
  'lid-mapping',
  'session',
  'tctoken',
] as const;

interface AuthEntryPayload {
  version: 1;
  kind: 'creds' | 'key';
  type: string;
  id: string;
  value: unknown;
}

function serializeEntry(payload: AuthEntryPayload): string {
  return JSON.stringify(payload, BufferJSON.replacer as unknown as (key: string, value: unknown) => unknown);
}

function parseEntry(plaintext: string, fileName: string): AuthEntryPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext, BufferJSON.reviver as unknown as (key: string, value: unknown) => unknown);
  } catch {
    throw new DataProtectionError('corrupt_auth', `Encrypted WhatsApp credential entry ${fileName} is corrupt`);
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new DataProtectionError('corrupt_auth', `Encrypted WhatsApp credential entry ${fileName} is malformed`);
  }
  const entry = parsed as Partial<AuthEntryPayload>;
  if (entry.version !== 1 || (entry.kind !== 'creds' && entry.kind !== 'key') || typeof entry.type !== 'string' || typeof entry.id !== 'string') {
    throw new DataProtectionError('corrupt_auth', `Encrypted WhatsApp credential entry ${fileName} is malformed`);
  }
  return entry as AuthEntryPayload;
}

function writeEntry(folder: string, protection: UserDataProtection, fileName: string, payload: AuthEntryPayload): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const ciphertext = protection.sealAuth(fileName, serializeEntry(payload));
  atomicWriteFileSync(join(folder, fileName), ciphertext, 0o600);
}

function readEntry(folder: string, protection: UserDataProtection, fileName: string): AuthEntryPayload | null {
  let content: string;
  try {
    content = readFileSync(join(folder, fileName), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
  const plaintext = protection.openAuth(fileName, content);
  return parseEntry(plaintext, fileName);
}

function maybeFromObject<T extends keyof SignalDataTypeMap>(type: T, value: unknown): SignalDataTypeMap[T] {
  if (type === 'app-state-sync-key' && value) {
    return proto.Message.AppStateSyncKeyData.fromObject(value as object) as unknown as SignalDataTypeMap[T];
  }
  return value as SignalDataTypeMap[T];
}

function credsFileName(type: string, id: string, protection: UserDataProtection): string {
  return type === 'creds' && id === 'creds' ? CREDS_FILE_NAME : protection.authEntryFileName(type, id);
}

/** Plaintext multi-file auth artifacts that must be migrated before encrypted auth state is used. */
export function listLegacyAuthFiles(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const out: string[] = [];
  for (const name of readdirSync(folder)) {
    if (name === '.DS_Store') continue;
    if (name.endsWith('.enc')) continue;
    if (name.endsWith('.json') || name.endsWith('.json.tmp') || name.endsWith('.json.bak')) out.push(name);
  }
  return out.sort();
}

export function hasEncryptedCredentials(folder: string): boolean {
  return existsSync(join(folder, CREDS_FILE_NAME));
}

export interface VerifyAuthResult {
  entries: number;
  hasCredentials: boolean;
}

/**
 * Authenticated-encryption replacement for Baileys' multi-file auth state.
 * Each record is stored as an AES-256-GCM envelope with AAD bound to the user
 * and its opaque filename; key-entry filenames are keyed HMACs so JIDs/key ids
 * do not appear in directory listings. No plaintext JSON is written.
 */
export async function createEncryptedAuthState(folder: string, protection: UserDataProtection): Promise<BaileysAuthHandle> {
  const legacy = listLegacyAuthFiles(folder);
  if (legacy.length > 0) {
    throw new DataProtectionError(
      'corrupt_auth',
      `Plaintext WhatsApp credentials are present in ${folder}; run the data migration before opening encrypted auth state`,
    );
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });

  const readCreds = (): AuthenticationCreds => {
    const entry = readEntry(folder, protection, CREDS_FILE_NAME);
    if (!entry) return initAuthCreds();
    if (entry.kind !== 'creds' || entry.type !== 'creds' || entry.id !== 'creds') {
      throw new DataProtectionError('corrupt_auth', 'Encrypted WhatsApp credentials entry is malformed');
    }
    return entry.value as AuthenticationCreds;
  };

  const creds = readCreds();

  const readKey = <T extends keyof SignalDataTypeMap>(type: T, id: string): SignalDataTypeMap[T] | undefined => {
    const fileName = protection.authEntryFileName(type, id);
    const entry = readEntry(folder, protection, fileName);
    if (!entry) return undefined;
    if (entry.kind !== 'key' || entry.type !== type || entry.id !== id) {
      throw new DataProtectionError('corrupt_auth', `Encrypted WhatsApp key entry ${fileName} does not match its requested key`);
    }
    return maybeFromObject(type, entry.value);
  };

  const keys: SignalKeyStore = {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      const data: { [id: string]: SignalDataTypeMap[T] } = {};
      await Promise.all(
        ids.map(async (id) => {
          const value = readKey(type, id);
          if (value !== undefined && value !== null) data[id] = value;
        }),
      );
      return data;
    },
    set: async (data: SignalDataSet) => {
      for (const category of Object.keys(data)) {
        const type = category as keyof SignalDataTypeMap;
        const bucket = data[type];
        if (!bucket) continue;
        for (const id of Object.keys(bucket)) {
          const value = (bucket as Record<string, unknown>)[id];
          const fileName = protection.authEntryFileName(type, id);
          if (value === null || value === undefined) {
            try {
              unlinkSync(join(folder, fileName));
            } catch (error) {
              if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
            }
          } else {
            writeEntry(folder, protection, fileName, { version: 1, kind: 'key', type, id, value });
          }
        }
      }
    },
    clear: async () => {
      for (const name of readdirSync(folder)) {
        if (KEY_FILE_PATTERN.test(name) || isTempFileName(name)) {
          try {
            unlinkSync(join(folder, name));
          } catch {
            // ignore ENOENT
          }
        }
      }
    },
    list: async function* <T extends keyof SignalDataTypeMap>(type: T) {
      for (const name of readdirSync(folder)) {
        if (!KEY_FILE_PATTERN.test(name)) continue;
        const entry = readEntry(folder, protection, name);
        if (!entry || entry.kind !== 'key' || entry.type !== type) continue;
        if (protection.authEntryFileName(entry.type, entry.id) !== name) continue;
        yield [entry.id, maybeFromObject(type, entry.value)] as readonly [string, SignalDataTypeMap[T]];
      }
    },
    listIds: async function* <T extends keyof SignalDataTypeMap>(type: T) {
      for (const name of readdirSync(folder)) {
        if (!KEY_FILE_PATTERN.test(name)) continue;
        const entry = readEntry(folder, protection, name);
        if (!entry || entry.kind !== 'key' || entry.type !== type) continue;
        if (protection.authEntryFileName(entry.type, entry.id) !== name) continue;
        yield entry.id;
      }
    },
  };

  const state: AuthenticationState = { creds, keys };
  return {
    state,
    saveCreds: async () => {
      writeEntry(folder, protection, CREDS_FILE_NAME, { version: 1, kind: 'creds', type: 'creds', id: 'creds', value: state.creds });
    },
  };
}

export function parseLegacyAuthBaseName(baseName: string): { kind: 'creds' | 'key'; type: string; id: string } | null {
  if (!baseName.endsWith('.json')) return null;
  if (baseName === 'creds.json') return { kind: 'creds', type: 'creds', id: 'creds' };
  for (const type of LEGACY_KEY_TYPES) {
    const prefix = `${type}-`;
    if (!baseName.startsWith(prefix)) continue;
    let encodedId = baseName.slice(prefix.length, -'.json'.length);
    if (encodedId.length === 0) continue;
    if (type === 'sender-key') encodedId = encodedId.replace(/--/g, '::');
    else if (type === 'app-state-sync-key') encodedId = encodedId.replace(/__/g, '/');
    return { kind: 'key', type, id: encodedId };
  }
  return null;
}

export function verifyEncryptedAuthDir(
  folder: string,
  protection: UserDataProtection,
  options: { requireNoPlaintext?: boolean } = {},
): VerifyAuthResult {
  if (!existsSync(folder)) return { entries: 0, hasCredentials: false };
  const requireNoPlaintext = options.requireNoPlaintext ?? true;
  let entries = 0;
  let hasCredentials = false;
  for (const name of readdirSync(folder)) {
    if (name === '.DS_Store') {
      if (requireNoPlaintext) {
        throw new DataProtectionError('corrupt_auth', 'Unexpected file .DS_Store remains in the WhatsApp auth directory');
      }
      continue;
    }
    if (isTempFileName(name)) {
      if (requireNoPlaintext) {
        throw new DataProtectionError('corrupt_auth', `Stale temporary file ${name} remains in the WhatsApp auth directory`);
      }
      continue;
    }
    if (!name.endsWith('.enc')) {
      if (requireNoPlaintext) {
        throw new DataProtectionError(
          'corrupt_auth',
          `Plaintext or unexpected file ${name} remains in the WhatsApp auth directory; migration is incomplete`,
        );
      }
      continue;
    }
    if (name !== CREDS_FILE_NAME && !KEY_FILE_PATTERN.test(name)) {
      throw new DataProtectionError('corrupt_auth', `Unexpected encrypted auth file ${name}`);
    }
    const entry = readEntry(folder, protection, name);
    if (!entry) throw new DataProtectionError('corrupt_auth', `Encrypted auth entry ${name} could not be read`);
    if (name === CREDS_FILE_NAME) {
      if (entry.kind !== 'creds' || entry.type !== 'creds' || entry.id !== 'creds') {
        throw new DataProtectionError('corrupt_auth', 'Encrypted WhatsApp credentials entry is malformed');
      }
      hasCredentials = true;
    } else {
      if (entry.kind !== 'key') throw new DataProtectionError('corrupt_auth', `Encrypted auth entry ${name} is malformed`);
      if (protection.authEntryFileName(entry.type, entry.id) !== name) {
        throw new DataProtectionError('corrupt_auth', `Encrypted auth entry ${name} is bound to a different key name`);
      }
    }
    entries += 1;
  }
  return { entries, hasCredentials };
}

/**
 * Idempotent, crash-safe plaintext -> encrypted auth migration. Writes and
 * verifies every encrypted entry before deleting plaintext originals; if a
 * crash leaves both, the next run re-verifies/rewrites and finishes cleanup.
 */
export function migrateLegacyAuthDirectory(folder: string, protection: UserDataProtection): boolean {
  if (!existsSync(folder)) return false;
  const entries = readdirSync(folder);
  if (entries.length === 0) return false;
  const groups = new Map<string, { parsed: { kind: 'creds' | 'key'; type: string; id: string }; primary?: string; bak?: string; tmp?: string }>();
  const removableTemps: string[] = [];
  let migrated = false;
  for (const name of entries) {
    if (name === '.DS_Store') {
      removableTemps.push(name);
      continue;
    }
    if (isTempFileName(name)) {
      removableTemps.push(name);
      continue;
    }
    if (name.endsWith('.enc')) continue;
    let base: string;
    let role: 'primary' | 'bak' | 'tmp';
    if (name.endsWith('.json')) {
      base = name;
      role = 'primary';
    } else if (name.endsWith('.json.bak')) {
      base = name.slice(0, -4);
      role = 'bak';
    } else if (name.endsWith('.json.tmp')) {
      base = name.slice(0, -4);
      role = 'tmp';
    } else {
      throw new DataProtectionError(
        'corrupt_auth',
        `Unexpected file in WhatsApp auth directory: ${name}; refusing to continue with unrecognized data present`,
      );
    }
    const parsed = parseLegacyAuthBaseName(base);
    if (!parsed) {
      throw new DataProtectionError(
        'corrupt_auth',
        `Unrecognized plaintext WhatsApp auth file: ${name}; refusing to delete or ignore it`,
      );
    }
    const group = groups.get(base) ?? { parsed };
    if (role === 'primary') group.primary = name;
    else if (role === 'bak') group.bak = name;
    else group.tmp = name;
    groups.set(base, group);
  }

  const toDelete: string[] = [];
  for (const [base, group] of groups) {
    const tryParse = (name: string | undefined): { ok: true; value: unknown } | { ok: false } => {
      if (!name) return { ok: false };
      try {
        const raw = readFileSync(join(folder, name), 'utf8');
        return { ok: true, value: JSON.parse(raw, BufferJSON.reviver as unknown as (key: string, value: unknown) => unknown) };
      } catch {
        return { ok: false };
      }
    };
    let chosen: unknown;
    let hasValue = false;
    const primary = tryParse(group.primary);
    if (primary.ok) {
      chosen = primary.value;
      hasValue = true;
    } else {
      const bak = tryParse(group.bak);
      if (bak.ok) {
        chosen = bak.value;
        hasValue = true;
      } else {
        const tmp = tryParse(group.tmp);
        if (tmp.ok) {
          chosen = tmp.value;
          hasValue = true;
        } else if (group.primary) {
          const fileNamePeek = credsFileName(group.parsed.type, group.parsed.id, protection);
          let existingValid = false;
          try {
            const existing = readEntry(folder, protection, fileNamePeek);
            existingValid = !!existing && existing.kind === group.parsed.kind && existing.type === group.parsed.type && existing.id === group.parsed.id;
          } catch {
            existingValid = false;
          }
          if (!existingValid) {
            throw new DataProtectionError(
              'corrupt_auth',
              `Plaintext WhatsApp auth file ${group.primary} is corrupt and no valid backup exists; refusing to discard credentials`,
            );
          }
        }
      }
    }
    const fileName = credsFileName(group.parsed.type, group.parsed.id, protection);
    if (hasValue) {
      const payload: AuthEntryPayload =
        group.parsed.kind === 'creds'
          ? { version: 1, kind: 'creds', type: 'creds', id: 'creds', value: chosen }
          : { version: 1, kind: 'key', type: group.parsed.type, id: group.parsed.id, value: chosen };
      writeEntry(folder, protection, fileName, payload);
      const readBack = readEntry(folder, protection, fileName);
      if (!readBack) throw new DataProtectionError('corrupt_auth', `Failed to verify encrypted auth entry for ${fileName}`);
    } else {
      const existing = readEntry(folder, protection, fileName);
      if (!existing) {
        if (!group.primary && !group.bak) {
          // Only an incomplete .tmp write existed; safe to discard below.
          if (group.tmp) toDelete.push(group.tmp);
          continue;
        }
        throw new DataProtectionError('corrupt_auth', `Missing WhatsApp auth data for ${base}`);
      }
    }
    for (const name of [group.primary, group.bak, group.tmp]) if (name) toDelete.push(name);
    if (group.primary || group.bak || group.tmp) migrated = true;
  }

  verifyEncryptedAuthDir(folder, protection, { requireNoPlaintext: false });
  for (const name of new Set([...toDelete, ...removableTemps])) {
    try {
      unlinkSync(join(folder, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
    }
  }
  verifyEncryptedAuthDir(folder, protection, { requireNoPlaintext: true });
  return migrated;
}
