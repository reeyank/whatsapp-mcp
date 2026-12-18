import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionCapacityError, SessionManager } from '../server/sessions.js';
import { FakeFactory } from './helpers.js';

describe('SessionManager', () => {
  let dataRoot: string;
  let factory: FakeFactory;
  let manager: SessionManager;
  let clock: number;

  beforeEach(async () => {
    dataRoot = await mkdtemp(join(tmpdir(), 'wa-sessions-'));
    factory = new FakeFactory();
    clock = 1_000_000;
    manager = new SessionManager({ dataRoot, factory, maxSessions: 2, idleEvictMs: 60_000, now: () => clock });
  });
  afterEach(async () => {
    await manager.closeAll();
    await rm(dataRoot, { recursive: true, force: true });
  });

  it('starts nothing until a user is acquired, then opens lazily and once', async () => {
    expect(manager.activeCount).toBe(0);
    expect(manager.status('user-a').state).toBe('disconnected');
    expect(factory.fakes.size).toBe(0);
    const [a1, a2] = await Promise.all([manager.acquire('user-a'), manager.acquire('user-a')]);
    expect(a1).toBe(a2);
    expect(factory.fakes.size).toBe(1);
    expect(a1.dir).toBe(join(dataRoot, 'users', 'user-a'));
    expect(existsSync(join(a1.dir, 'whatsapp.db'))).toBe(true);
    // No credentials: the socket is not opened and no QR is generated until pairing is requested.
    expect(a1.transport.status().state).toBe('disconnected');
  });

  it('rejects user ids that could escape the data root', async () => {
    await expect(manager.acquire('../evil')).rejects.toThrow(/Invalid user id/);
    await expect(manager.acquire('a/b')).rejects.toThrow(/Invalid user id/);
    expect(() => manager.userDir('')).toThrow(/Invalid user id/);
  });

  it('pairs by QR and reconnects with saved credentials after release', async () => {
    const status = await manager.startPairing('user-a', { method: 'qr', waitMs: 1000 });
    expect(status.state).toBe('awaiting_pairing');
    expect(status.pairing?.method).toBe('qr');
    factory.fake('user-a').completePairing();
    expect(manager.isPaired('user-a')).toBe(true);
    await manager.release('user-a');
    expect(manager.activeCount).toBe(0);
    const reopened = await manager.acquire('user-a');
    expect(reopened.transport.status().state).toBe('connected');
  });

  it('reconnects every user with credentials at boot', async () => {
    factory.paired.add('user-a');
    factory.paired.add('user-b');
    await mkdir(join(dataRoot, 'users', 'user-a'), { recursive: true });
    await mkdir(join(dataRoot, 'users', 'user-b'), { recursive: true });
    await mkdir(join(dataRoot, 'users', 'never-paired'), { recursive: true });
    expect(await manager.reconnectAll()).toBe(2);
    expect(manager.status('user-a').state).toBe('connected');
    expect(manager.status('user-b').state).toBe('connected');
    expect(manager.peek('never-paired')).toBeUndefined();
  });

  it('enforces the session cap and evicts idle unpaired sessions first', async () => {
    await manager.acquire('user-a');
    await manager.acquire('user-b');
    await expect(manager.acquire('user-c')).rejects.toBeInstanceOf(SessionCapacityError);
    clock += 120_000;
    const c = await manager.acquire('user-c');
    expect(c.userId).toBe('user-c');
    expect(manager.activeCount).toBeLessThanOrEqual(2);
  });

  it('never evicts connected sessions', async () => {
    factory.paired.add('user-a');
    factory.paired.add('user-b');
    await manager.acquire('user-a');
    await manager.acquire('user-b');
    clock += 3_600_000;
    await expect(manager.acquire('user-c')).rejects.toBeInstanceOf(SessionCapacityError);
  });

  it('logout unlinks and deletes credentials, database, and media', async () => {
    await manager.startPairing('user-a', { method: 'qr', waitMs: 1000 });
    factory.fake('user-a').completePairing();
    const dir = manager.userDir('user-a');
    await mkdir(join(dir, 'media'), { recursive: true });
    await writeFile(join(dir, 'media', 'x.bin'), 'x');
    const status = await manager.logout('user-a');
    expect(status.state).toBe('logged_out');
    expect(existsSync(dir)).toBe(false);
    expect(manager.isPaired('user-a')).toBe(false);
    expect(manager.peek('user-a')).toBeUndefined();
  });

  it('logout of a user with no session is a no-op that still succeeds', async () => {
    const status = await manager.logout('nobody');
    expect(status.state).toBe('disconnected');
  });
});
