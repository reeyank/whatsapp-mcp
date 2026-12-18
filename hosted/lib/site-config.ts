export const DEFAULT_APP_NAME = 'WhatsApp MCP';
export const DEFAULT_REPO_URL = 'https://github.com/reeyank/whatsapp-mcp';
export const DEFAULT_REPO_LABEL = 'reeyank/whatsapp-mcp';

export interface SiteConfig {
  appName: string;
  /** Public origin, no trailing slash. Empty until /api/config or the browser origin is known. */
  appUrl: string;
  /** Remote MCP endpoint, e.g. https://host/mcp. Falls back to /mcp before runtime config loads. */
  mcpUrl: string;
  repoUrl: string;
  repoLabel: string;
}

export function normalizeOrigin(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    if (url.username || url.password) return '';
    return url.origin;
  } catch {
    return '';
  }
}

export function buildSiteConfig(overrides: Partial<SiteConfig> = {}): SiteConfig {
  const appName = (overrides.appName || process.env.NEXT_PUBLIC_APP_NAME || DEFAULT_APP_NAME).trim() || DEFAULT_APP_NAME;
  const repoUrl = (overrides.repoUrl || process.env.NEXT_PUBLIC_REPO_URL || DEFAULT_REPO_URL).replace(/\/+$/, '');
  const repoLabel =
    (overrides.repoLabel || process.env.NEXT_PUBLIC_REPO_LABEL || repoUrl.replace(/^https?:\/\/(www\.)?github\.com\//, '')).trim() ||
    DEFAULT_REPO_LABEL;
  const appUrl = normalizeOrigin(overrides.appUrl ?? process.env.NEXT_PUBLIC_APP_URL);
  const mcpUrl = overrides.mcpUrl || (appUrl ? `${appUrl}/mcp` : '/mcp');
  return { appName, appUrl, mcpUrl, repoUrl, repoLabel };
}

export function siteConfigWithRuntime(overrides: Partial<SiteConfig> = {}): SiteConfig {
  return buildSiteConfig(overrides);
}
