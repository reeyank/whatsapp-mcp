import { describe, expect, it } from 'vitest';
import {
  buildClaudeConnectorUrl,
  CLAUDE_CONNECTOR_NAME,
  resolvePublicMcpUrl,
} from '../lib/claude-connector.js';

const LIVE_LINK =
  'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=WhatsApp%20MCP&connectorUrl=https%3A%2F%2Fwhatsapp.reeyan.md%2Fmcp';

describe('buildClaudeConnectorUrl', () => {
  it('builds the exact Claude connector link for the hosted deployment', () => {
    expect(buildClaudeConnectorUrl('https://whatsapp.reeyan.md/mcp', { appUrl: 'https://whatsapp.reeyan.md' })).toBe(LIVE_LINK);

    const parsed = new URL(LIVE_LINK);
    expect(parsed.origin + parsed.pathname).toBe('https://claude.ai/customize/connectors');
    expect(parsed.searchParams.get('modal')).toBe('add-custom-connector');
    expect(parsed.searchParams.get('connectorName')).toBe('WhatsApp MCP');
    expect(parsed.searchParams.get('connectorUrl')).toBe('https://whatsapp.reeyan.md/mcp');
  });

  it('defaults the connector name to WhatsApp MCP and encodes custom names', () => {
    expect(CLAUDE_CONNECTOR_NAME).toBe('WhatsApp MCP');
    const link = buildClaudeConnectorUrl('https://wa.example.com/mcp', {
      connectorName: 'Team & Co / WhatsApp',
    });
    expect(link).toBeTruthy();
    const parsed = new URL(link!);
    expect(parsed.searchParams.get('connectorName')).toBe('Team & Co / WhatsApp');
    expect(link!).toContain('connectorName=Team%20%26%20Co%20%2F%20WhatsApp');
    expect(link!).not.toContain('+');
  });

  it('works for any self-hosted base URL and preserves endpoint path/query', () => {
    expect(buildClaudeConnectorUrl('https://wa.example.com:8443/custom/mcp?tenant=1')).toBe(
      'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=WhatsApp%20MCP&connectorUrl=https%3A%2F%2Fwa.example.com%3A8443%2Fcustom%2Fmcp%3Ftenant%3D1',
    );
    expect(buildClaudeConnectorUrl('http://localhost:3000/mcp')).toContain(
      'connectorUrl=http%3A%2F%2Flocalhost%3A3000%2Fmcp',
    );
    expect(buildClaudeConnectorUrl('https://wa.example.com/mcp#section')).toContain(
      'connectorUrl=https%3A%2F%2Fwa.example.com%2Fmcp',
    );
  });

  it('resolves relative /mcp using appUrl or the browser origin', () => {
    expect(resolvePublicMcpUrl('/mcp', { appUrl: 'https://wa.example.com' })).toBe('https://wa.example.com/mcp');
    expect(resolvePublicMcpUrl('/mcp', { browserOrigin: 'http://127.0.0.1:3000' })).toBe('http://127.0.0.1:3000/mcp');
    expect(resolvePublicMcpUrl('/mcp', { appUrl: 'https://wa.example.com', browserOrigin: 'https://other.example' })).toBe(
      'https://wa.example.com/mcp',
    );
    expect(resolvePublicMcpUrl('/prefix/mcp', { appUrl: 'https://wa.example.com/docs' })).toBe('https://wa.example.com/prefix/mcp');
    expect(resolvePublicMcpUrl('', { appUrl: 'https://wa.example.com' })).toBe('https://wa.example.com/mcp');
    expect(buildClaudeConnectorUrl('/mcp', { appUrl: 'https://wa.example.com' })).toBe(
      'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=WhatsApp%20MCP&connectorUrl=https%3A%2F%2Fwa.example.com%2Fmcp',
    );
  });

  it('falls back to null instead of emitting malformed links', () => {
    expect(buildClaudeConnectorUrl('/mcp')).toBeNull();
    expect(buildClaudeConnectorUrl('')).toBeNull();
    expect(buildClaudeConnectorUrl('/mcp', { appUrl: 'not-a-url' })).toBeNull();
    expect(buildClaudeConnectorUrl('javascript:alert(1)')).toBeNull();
    expect(buildClaudeConnectorUrl('ftp://wa.example.com/mcp')).toBeNull();
    expect(buildClaudeConnectorUrl('https://user:pass@wa.example.com/mcp')).toBeNull();
    expect(buildClaudeConnectorUrl('//evil.example/mcp', { appUrl: 'https://wa.example.com' })).toBeNull();
    expect(buildClaudeConnectorUrl('mcp')).toBeNull();
    expect(buildClaudeConnectorUrl('/mcp', { appUrl: 'javascript:alert(1)' })).toBeNull();
    expect(resolvePublicMcpUrl('/mcp', { appUrl: 'https://user:pass@wa.example.com' })).toBeNull();
  });
});
