import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  attachStore,
  BaileysTransport,
  FakeWhatsAppTransport,
  openMessageStore,
  TransportError,
  type BaileysAuthFactory,
  type ConnectionStatus,
  type CreateTransportOptions,
  type MessageStore,
  type WhatsAppTransport,
} from 'whatsapp-mcp';

/**
 * Builds one user's WhatsApp transport inside that user's directory. The
 * Baileys factory keeps credentials in `<userDir>/auth`; tests inject fakes.
 */
export interface TransportFactory {
  readonly kind: string;
  create(userDir: string, options: CreateTransportOptions): WhatsAppTransport;
  /** Whether `userDir` holds linked-device credentials (so a reconnect needs no QR). */
  hasCredentials(userDir: string): boolean;
}

export function baileysTransportFactory(): TransportFactory {
  return {
    kind: 'baileys',
    create: (userDir, options) =>
      new BaileysTransport({ dataDir: userDir, loadMessage: options.loadMessage, authFactory: options.authFactory }),
    hasCredentials: (userDir) =>
      existsSync(join(userDir, 'auth', 'creds.enc')) || existsSync(join(userDir, 'auth', 'creds.json')),
  };
}

/** Development transport: every user gets an unpaired in-memory fake (pairing completes after a short delay). */
export function fakeTransportFactory(autoPairMs = 3_000): TransportFactory {
  return {
    kind: 'fake',
    create: () => {
      const transport = new FakeWhatsAppTransport({ paired: false });
      transport.subscribe((event) => {
        if (event.type === 'connection' && event.status.state === 'awaiting_pairing' && event.status.pairing?.method === 'qr') {
          setTimeout(() => {
            if (transport.status().state === 'awaiting_pairing') transport.completePairing();
          }, autoPairMs).unref();
        }
      });
      return transport;
    },
    hasCredentials: () => false,
  };
}

export interface UserSession {
  readonly userId: string;
  readonly dir: string;
  readonly store: MessageStore;
  readonly transport: WhatsAppTransport;
  readonly openedAt: number;
  lastUsedAt: number;
}

export class SessionCapacityError extends Error {
  readonly code = 'capacity';
  constructor(max: number) {
    super(`This server is at its limit of ${max} active WhatsApp sessions; try again later`);
    this.name = 'SessionCapacityError';
  }
}

export interface SessionManagerOptions {
  /** Root for per-user state: `<dataRoot>/users/<userId>/{key.json, auth/, whatsapp.db}`. */
  dataRoot: string;
  factory: TransportFactory;
  maxSessions: number;
  /** Sessions that are not connected and unused for this long may be evicted to make room. */
  idleEvictMs?: number;
  /** Run per-user encryption/migration preflight before opening a session. */
  prepareUser?: (userId: string, dir: string) => Promise<void>;
  /** Open the user's message store; defaults to the unencrypted SQLite store for standalone unit tests. */
  openStore?: (userId: string, dir: string) => MessageStore;
  /** Encrypted Baileys auth-state factory for this user, forwarded to `factory.create`. */
  createAuthFactory?: (userId: string, dir: string) => BaileysAuthFactory;
  /** Periodic retention sweep interval for open stores (unref'ed timer). */
  retentionSweepIntervalMs?: number;
  log?: (message: string) => void;
  now?: () => number;
}

export interface PairingRequest {
  method: 'qr' | 'phone_code';
  phoneNumber?: string;
  waitMs?: number;
}

const USER_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Owns every user's long-lived WhatsApp session in this process. Each user
 * gets a private directory, SQLite store, and transport; nothing is shared
 * between users, and every public method is keyed by the authenticated user
 * id so callers cannot address another tenant's session.
 *
 * Sessions start lazily on first use. Users with saved credentials reconnect
 * when their session opens (and at boot with `reconnectAll`).
 */
export class SessionManager {
  private readonly sessions = new Map<string, UserSession>();
  private readonly opening = new Map<string, Promise<UserSession>>();
  private readonly detachers = new Map<string, () => void>();
  private readonly log: (message: string) => void;
  private readonly now: () => number;
  private closed = false;
  private readonly sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: SessionManagerOptions) {
    this.log = options.log ?? (() => {});
    this.now = options.now ?? Date.now;
    const interval = options.retentionSweepIntervalMs;
    if (interval !== undefined && interval > 0) {
      this.sweepTimer = setInterval(() => this.sweepOpenStores(), interval);
      this.sweepTimer.unref();
    }
  }

  private sweepOpenStores(): void {
    for (const session of this.sessions.values()) {
      const store = session.store as MessageStore & {
        enforceRetention?: (options?: { vacuum?: boolean; now?: number }) => { deletedTotal?: number };
      };
      if (typeof store.enforceRetention !== 'function') continue;
      try {
        const result = store.enforceRetention({ vacuum: true });
        if (result.deletedTotal && result.deletedTotal > 0) {
          this.log(`[${session.userId}] retention: removed ${result.deletedTotal} stored message(s)`);
        }
      } catch (error) {
        this.log(`[${session.userId}] retention sweep failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  get transportKind(): string {
    return this.options.factory.kind;
  }

  get activeCount(): number {
    return this.sessions.size;
  }

  userDir(userId: string): string {
    if (!USER_ID.test(userId)) throw new Error('Invalid user id');
    return join(this.options.dataRoot, 'users', userId);
  }

  /** Whether the user has linked-device credentials on disk. */
  isPaired(userId: string): boolean {
    return this.options.factory.hasCredentials(this.userDir(userId));
  }

  peek(userId: string): UserSession | undefined {
    return this.sessions.get(userId);
  }

  /** Current status without opening a session. */
  status(userId: string): ConnectionStatus {
    const session = this.sessions.get(userId);
    if (session) return session.transport.status();
    return {
      state: 'disconnected',
      transport: this.options.factory.kind,
      account: null,
      pairing: null,
      lastError: null,
      since: new Date(this.now()).toISOString(),
    };
  }

  /** Open (or return) the user's session. Concurrent calls share one open. */
  async acquire(userId: string): Promise<UserSession> {
    if (this.closed) throw new Error('Session manager is closed');
    const existing = this.sessions.get(userId);
    if (existing) {
      existing.lastUsedAt = this.now();
      return existing;
    }
    const pending = this.opening.get(userId);
    if (pending) return pending;
    const promise = this.open(userId).finally(() => this.opening.delete(userId));
    this.opening.set(userId, promise);
    return promise;
  }

  private async open(userId: string): Promise<UserSession> {
    const dir = this.userDir(userId);
    this.makeRoom();
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    if (this.options.prepareUser) await this.options.prepareUser(userId, dir);
    const store = this.options.openStore ? this.options.openStore(userId, dir) : openMessageStore(dir);
    const retainable = store as MessageStore & { enforceRetention?: (options?: { vacuum?: boolean }) => unknown };
    if (typeof retainable.enforceRetention === 'function') {
      try {
        retainable.enforceRetention({ vacuum: true });
      } catch (error) {
        store.close();
        throw error;
      }
    }
    let transport: WhatsAppTransport;
    try {
      const authFactory = this.options.createAuthFactory?.(userId, dir);
      transport = this.options.factory.create(dir, {
        loadMessage: (ref) => store.getMessage(ref)?.raw ?? null,
        ...(authFactory ? { authFactory } : {}),
      });
    } catch (error) {
      store.close();
      throw error;
    }
    const detachStore = attachStore(store, transport, (error, event) =>
      this.log(`[${userId}] store: failed to apply ${event.type}: ${error instanceof Error ? error.message : String(error)}`),
    );
    let last: string | null = null;
    const detachLog = transport.subscribe((event) => {
      if (event.type !== 'connection' || event.status.state === last) return;
      last = event.status.state;
      this.log(`[${userId}] whatsapp: ${event.status.state}${event.status.lastError ? ` (${event.status.lastError})` : ''}`);
    });
    const session: UserSession = { userId, dir, store, transport, openedAt: this.now(), lastUsedAt: this.now() };
    this.sessions.set(userId, session);
    this.detachers.set(userId, () => {
      detachLog();
      detachStore();
    });
    if (this.options.factory.hasCredentials(dir)) {
      await transport.connect().catch((error: unknown) => {
        this.log(`[${userId}] whatsapp: connect failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
    return session;
  }

  /** Enforce maxSessions by evicting idle sessions that are not connected; throw when still full. */
  private makeRoom(): void {
    const max = this.options.maxSessions;
    if (this.sessions.size + this.opening.size < max) return;
    const idleMs = this.options.idleEvictMs ?? 10 * 60_000;
    const candidates = [...this.sessions.values()]
      .filter((s) => s.transport.status().state !== 'connected' && this.now() - s.lastUsedAt >= idleMs)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    for (const victim of candidates) {
      if (this.sessions.size + this.opening.size < max) break;
      void this.release(victim.userId);
    }
    if (this.sessions.size + this.opening.size >= max) throw new SessionCapacityError(max);
  }

  /**
   * Start (or continue) linking WhatsApp for this user and wait briefly for a
   * QR or phone code. Returns the status; `pairing` holds the challenge.
   */
  async startPairing(userId: string, request: PairingRequest): Promise<ConnectionStatus> {
    const { transport } = await this.acquire(userId);
    const current = transport.status();
    if (current.state === 'connected') return current;
    if (request.method === 'phone_code') {
      if (!request.phoneNumber) throw new TransportError('unsupported', 'phoneNumber is required for method=phone_code');
      await transport.requestPairingCode(request.phoneNumber);
    } else if (current.state !== 'awaiting_pairing' || current.pairing?.method !== 'qr') {
      await transport.connect();
    }
    return waitForChallenge(transport, request.waitMs ?? 20_000);
  }

  /**
   * Unlink WhatsApp and delete everything stored for this user: credentials,
   * message database, and downloaded media.
   */
  async logout(userId: string): Promise<ConnectionStatus> {
    const dir = this.userDir(userId);
    const session = this.sessions.get(userId) ?? (existsSync(dir) ? await this.acquire(userId) : undefined);
    let status: ConnectionStatus = this.status(userId);
    if (session) {
      try {
        await session.transport.logout();
      } catch (error) {
        this.log(`[${userId}] whatsapp: logout failed (credentials are deleted anyway): ${error instanceof Error ? error.message : String(error)}`);
      }
      status = { ...session.transport.status(), state: 'logged_out', account: null, pairing: null };
      this.detach(userId)?.store.close();
    }
    await rm(dir, { recursive: true, force: true });
    return status;
  }

  /** Close the session but keep its credentials and data. */
  async release(userId: string): Promise<void> {
    const session = this.detach(userId);
    if (!session) return;
    await session.transport.disconnect().catch((error: unknown) => {
      this.log(`[${userId}] whatsapp: disconnect failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    session.store.close();
  }

  /** Remove a session from the registry synchronously (so capacity frees at once) and stop feeding its store. */
  private detach(userId: string): UserSession | undefined {
    const session = this.sessions.get(userId);
    if (!session) return undefined;
    this.sessions.delete(userId);
    this.detachers.get(userId)?.();
    this.detachers.delete(userId);
    return session;
  }

  /** Reopen every user whose credentials are on disk (server boot). */
  async reconnectAll(): Promise<number> {
    const usersDir = join(this.options.dataRoot, 'users');
    let names: string[];
    try {
      names = await readdir(usersDir);
    } catch {
      return 0;
    }
    let count = 0;
    for (const userId of names) {
      if (!USER_ID.test(userId) || !this.options.factory.hasCredentials(join(usersDir, userId))) continue;
      try {
        await this.acquire(userId);
        count += 1;
      } catch (error) {
        this.log(`[${userId}] reconnect at boot failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return count;
  }

  /** Disconnect every session (credentials kept). */
  async closeAll(): Promise<void> {
    this.closed = true;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    await Promise.allSettled([...this.opening.values()]);
    await Promise.all([...this.sessions.keys()].map((userId) => this.release(userId)));
  }
}

function waitForChallenge(transport: WhatsAppTransport, timeoutMs: number): Promise<ConnectionStatus> {
  const settled = (s: ConnectionStatus) =>
    s.state === 'connected' || s.state === 'logged_out' || s.state === 'disconnected' || s.pairing !== null;
  const initial = transport.status();
  if (settled(initial)) return Promise.resolve(initial);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsubscribe();
      resolve(transport.status());
    }, timeoutMs);
    const unsubscribe = transport.subscribe((event) => {
      if (event.type === 'connection' && settled(event.status)) {
        clearTimeout(timer);
        unsubscribe();
        resolve(event.status);
      }
    });
  });
}
