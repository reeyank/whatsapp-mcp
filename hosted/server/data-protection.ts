import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DataProtectionError,
  EncryptedSqliteMessageStore,
  STORE_FILE_NAME,
  createEncryptedAuthState,
  hasEncryptedCredentials,
  prepareUserData,
  type BaileysAuthFactory,
  type MessageStore,
  type PreparedUserData,
  type UserDataProtection,
} from 'whatsapp-mcp';

const USER_ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface HostedDataProtectionOptions {
  dataRoot: string;
  masterKey: Buffer;
  masterKeyId: string;
  retention: { maxAgeMs: number; maxMessages: number };
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * Owns per-user envelope encryption for the hosted service: startup preflight
 * and idempotent plaintext migration for every existing user directory, then
 * encrypted stores and Baileys auth-state factories for live sessions.
 */
export class HostedDataProtection {
  private readonly prepared = new Map<string, PreparedUserData>();

  constructor(private readonly options: HostedDataProtectionOptions) {}

  userDir(userId: string): string {
    if (!USER_ID.test(userId)) throw new DataProtectionError('config', 'Invalid user id for user data directory');
    return join(this.options.dataRoot, 'users', userId);
  }

  prepareUser(userId: string): PreparedUserData {
    const dir = this.userDir(userId);
    try {
      const prepared = prepareUserData({
        dir,
        userId,
        masterKey: this.options.masterKey,
        masterKeyId: this.options.masterKeyId,
        retention: this.options.retention,
        now: this.options.now,
        log: this.options.log,
      });
      this.prepared.set(userId, prepared);
      return prepared;
    } catch (error) {
      this.prepared.delete(userId);
      if (error instanceof DataProtectionError) {
        throw new DataProtectionError(error.code, `User data protection failed for ${userId}: ${error.message}`);
      }
      throw new DataProtectionError(
        'corrupt_store',
        `User data protection failed for ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async prepareUserAsync(userId: string): Promise<PreparedUserData> {
    return this.prepareUser(userId);
  }

  /** Migrate/verify every existing per-user directory before the server starts serving. */
  async prepareAllUsers(): Promise<void> {
    const usersDir = join(this.options.dataRoot, 'users');
    let entries;
    try {
      entries = await readdir(usersDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      throw new DataProtectionError(
        'corrupt_store',
        `Could not read the hosted user data directory: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !USER_ID.test(entry.name)) continue;
      this.prepareUser(entry.name);
    }
  }

  protectionFor(userId: string): UserDataProtection {
    const existing = this.prepared.get(userId);
    if (existing) return existing.protection;
    return this.prepareUser(userId).protection;
  }

  openStore(userId: string, dir: string): MessageStore {
    const protection = this.protectionFor(userId);
    return new EncryptedSqliteMessageStore(join(dir, STORE_FILE_NAME), {
      protection,
      retention: this.options.retention,
      now: this.options.now,
    });
  }

  createAuthFactory(userId: string): BaileysAuthFactory {
    const protection = this.protectionFor(userId);
    return (folder: string) => createEncryptedAuthState(folder, protection);
  }

  hasCredentials(userId: string, dir: string): boolean {
    const authDir = join(dir, 'auth');
    return hasEncryptedCredentials(authDir) || existsSync(join(authDir, 'creds.json'));
  }
}
