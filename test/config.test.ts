import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadBridgeConfig, loadConfig } from '../src/config.js';
import { createBearerVerifier } from '../src/http/auth.js';

const token = 'x'.repeat(32);
const dataKey = Buffer.alloc(32, 7).toString('base64');

describe('loadConfig', () => {
  it('requires a token of at least 32 characters', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({ WHATSAPP_MCP_TOKEN: 'short' })).toThrow(/at least 32/);
  });

  it('applies safe defaults', () => {
    const config = loadConfig({ WHATSAPP_MCP_TOKEN: token, WHATSAPP_MCP_DATA_ENCRYPTION_KEY: dataKey });
    expect(config).toMatchObject({
      host: '127.0.0.1',
      port: 8787,
      transport: 'baileys',
      readOnly: false,
      allowedHosts: [],
      mediaMaxBytes: 16 * 1024 * 1024,
      retention: { days: 30, maxAgeMs: 30 * 86_400_000, maxMessages: 10_000, sweepIntervalMs: 3_600_000 },
    });
    expect(config.dataEncryption.key).toEqual(Buffer.alloc(32, 7));
    expect(config.dataEncryption.keyId).toBe('1');
    expect(config.dataDir).toBe(resolve('./data'));
  });

  it('parses overrides', () => {
    const config = loadConfig({
      WHATSAPP_MCP_TOKEN: token,
      WHATSAPP_MCP_DATA_ENCRYPTION_KEY: dataKey,
      WHATSAPP_MCP_PORT: '9000',
      WHATSAPP_MCP_ALLOWED_HOSTS: 'Mac.tailnet.ts.net, mcp.example.com',
      WHATSAPP_MCP_READ_ONLY: 'true',
      WHATSAPP_MCP_TRANSPORT: 'fake',
      WHATSAPP_MCP_MEDIA_MAX_BYTES: '1048576',
      WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID: '2026-12',
      WHATSAPP_MCP_MESSAGE_RETENTION_DAYS: '7',
      WHATSAPP_MCP_MAX_STORED_MESSAGES: '25',
      WHATSAPP_MCP_RETENTION_SWEEP_INTERVAL_SECONDS: '60',
    });
    expect(config).toMatchObject({
      port: 9000,
      readOnly: true,
      transport: 'fake',
      mediaMaxBytes: 1_048_576,
      allowedHosts: ['mac.tailnet.ts.net', 'mcp.example.com'],
      dataEncryption: { keyId: '2026-12' },
      retention: { days: 7, maxAgeMs: 7 * 86_400_000, maxMessages: 25, sweepIntervalMs: 60_000 },
    });
  });

  it('rejects unknown transports and out-of-range media limits', () => {
    expect(() => loadConfig({ WHATSAPP_MCP_TOKEN: token, WHATSAPP_MCP_DATA_ENCRYPTION_KEY: dataKey, WHATSAPP_MCP_TRANSPORT: 'web' })).toThrow(ConfigError);
    expect(() => loadConfig({ WHATSAPP_MCP_TOKEN: token, WHATSAPP_MCP_DATA_ENCRYPTION_KEY: dataKey, WHATSAPP_MCP_MEDIA_MAX_BYTES: '10' })).toThrow(/at least 1024/);
  });

  it('requires a valid 32-byte data encryption key', () => {
    expect(() => loadConfig({ WHATSAPP_MCP_TOKEN: token })).toThrow(/WHATSAPP_MCP_DATA_ENCRYPTION_KEY is required/);
    expect(() => loadConfig({ WHATSAPP_MCP_TOKEN: token, WHATSAPP_MCP_DATA_ENCRYPTION_KEY: 'short' })).toThrow(ConfigError);
    expect(() => loadConfig({ WHATSAPP_MCP_TOKEN: token, WHATSAPP_MCP_DATA_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/exactly 32 bytes/);
    expect(loadConfig({ WHATSAPP_MCP_TOKEN: token, WHATSAPP_MCP_DATA_ENCRYPTION_KEY: 'ab'.repeat(32) }).dataEncryption.key).toEqual(Buffer.alloc(32, 0xab));
    expect(() => loadConfig({ WHATSAPP_MCP_TOKEN: token, WHATSAPP_MCP_DATA_ENCRYPTION_KEY: dataKey, WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID: 'bad id' })).toThrow(ConfigError);
  });

  it('validates the bridge config', () => {
    expect(() => loadBridgeConfig({})).toThrow(ConfigError);
    expect(loadBridgeConfig({ WHATSAPP_MCP_TOKEN: token }).url.href).toBe('http://127.0.0.1:8787/mcp');
  });
});

describe('createBearerVerifier', () => {
  const verify = createBearerVerifier(token);
  it('accepts only the exact bearer token', () => {
    expect(verify(`Bearer ${token}`)).toBe(true);
    expect(verify(`bearer ${token}`)).toBe(true);
    expect(verify(undefined)).toBe(false);
    expect(verify('')).toBe(false);
    expect(verify(token)).toBe(false);
    expect(verify(`Basic ${token}`)).toBe(false);
    expect(verify(`Bearer ${token}x`)).toBe(false);
    expect(verify(`Bearer ${token} extra`)).toBe(false);
  });
});
