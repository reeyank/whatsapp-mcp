import { describe, expect, it } from 'vitest';
import { ConfigError, loadBridgeConfig, loadConfig } from '../src/config.js';
import { createBearerVerifier } from '../src/http/auth.js';

const token = 'x'.repeat(32);

describe('loadConfig', () => {
  it('requires a token of at least 32 characters', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({ WHATSAPP_MCP_TOKEN: 'short' })).toThrow(/at least 32/);
  });

  it('applies safe defaults', () => {
    const config = loadConfig({ WHATSAPP_MCP_TOKEN: token });
    expect(config).toMatchObject({ host: '127.0.0.1', port: 8787, transport: 'fake', readOnly: false, allowedHosts: [] });
  });

  it('parses overrides', () => {
    const config = loadConfig({
      WHATSAPP_MCP_TOKEN: token,
      WHATSAPP_MCP_PORT: '9000',
      WHATSAPP_MCP_ALLOWED_HOSTS: 'Mac.tailnet.ts.net, mcp.example.com',
      WHATSAPP_MCP_READ_ONLY: 'true',
      WHATSAPP_MCP_TRANSPORT: 'baileys',
    });
    expect(config).toMatchObject({
      port: 9000,
      readOnly: true,
      transport: 'baileys',
      allowedHosts: ['mac.tailnet.ts.net', 'mcp.example.com'],
    });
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
