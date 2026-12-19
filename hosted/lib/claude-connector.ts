export const CLAUDE_CONNECTOR_NAME = 'WhatsApp MCP';

const CLAUDE_CONNECTORS_ENDPOINT = 'https://claude.ai/customize/connectors';

export interface ClaudeConnectorOptions {
  appUrl?: string | null;
  browserOrigin?: string | null;
  connectorName?: string | null;
}

function parseHttpUrl(raw: string | null | undefined): URL | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function resolveBaseOrigin(candidates: Array<string | null | undefined>): URL | null {
  for (const candidate of candidates) {
    const parsed = parseHttpUrl(candidate);
    if (parsed) return parsed;
  }
  return null;
}

export function resolvePublicMcpUrl(mcpUrl: string | null | undefined, options: ClaudeConnectorOptions = {}): string | null {
  const raw = typeof mcpUrl === 'string' ? mcpUrl.trim() : '';

  if (raw) {
    const absolute = parseHttpUrl(raw);
    if (absolute) {
      absolute.hash = '';
      return absolute.toString();
    }
    if (!raw.startsWith('/') || raw.startsWith('//')) return null;

    const base = resolveBaseOrigin([options.appUrl, options.browserOrigin]);
    if (!base) return null;
    try {
      const resolved = new URL(raw, base.origin);
      if (resolved.origin !== base.origin) return null;
      resolved.hash = '';
      return resolved.toString();
    } catch {
      return null;
    }
  }

  const base = resolveBaseOrigin([options.appUrl, options.browserOrigin]);
  return base ? new URL('/mcp', base.origin).toString() : null;
}

export function buildClaudeConnectorUrl(mcpUrl: string | null | undefined, options: ClaudeConnectorOptions = {}): string | null {
  const endpoint = resolvePublicMcpUrl(mcpUrl, options);
  if (!endpoint) return null;

  const connectorName = (options.connectorName ?? CLAUDE_CONNECTOR_NAME).trim() || CLAUDE_CONNECTOR_NAME;
  const url = new URL(CLAUDE_CONNECTORS_ENDPOINT);
  const params = new URLSearchParams();
  params.set('modal', 'add-custom-connector');
  params.set('connectorName', connectorName);
  params.set('connectorUrl', endpoint);
  url.search = params.toString().replace(/\+/g, '%20');
  return url.toString();
}
