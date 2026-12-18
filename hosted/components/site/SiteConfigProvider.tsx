'use client';

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { normalizeOrigin, type SiteConfig } from '../../lib/site-config';

const SiteConfigContext = createContext<SiteConfig | null>(null);

interface PublicConfig {
  appName?: string;
  appUrl?: string;
  mcpUrl?: string;
}

export function SiteConfigProvider({ initial, children }: { initial: SiteConfig; children: ReactNode }) {
  const [config, setConfig] = useState<SiteConfig>(initial);

  useEffect(() => {
    let cancelled = false;
    const browserOrigin = typeof window === 'undefined' ? '' : normalizeOrigin(window.location.origin);

    async function load() {
      try {
        const response = await fetch('/api/config', { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) throw new Error(`config ${response.status}`);
        const body = (await response.json()) as PublicConfig;
        if (cancelled) return;
        const appUrl = normalizeOrigin(body.appUrl) || browserOrigin || initial.appUrl;
        const mcpUrl =
          typeof body.mcpUrl === 'string' && /^https?:\/\//.test(body.mcpUrl)
            ? body.mcpUrl
            : appUrl
              ? `${appUrl}/mcp`
              : '/mcp';
        setConfig((prev) => ({
          ...prev,
          appName: typeof body.appName === 'string' && body.appName.trim() ? body.appName.trim() : prev.appName,
          appUrl,
          mcpUrl,
        }));
      } catch {
        if (cancelled) return;
        if (!initial.appUrl && browserOrigin) {
          setConfig((prev) => ({ ...prev, appUrl: browserOrigin, mcpUrl: `${browserOrigin}/mcp` }));
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [initial.appUrl]);

  const value = useMemo(() => config, [config]);
  return <SiteConfigContext.Provider value={value}>{children}</SiteConfigContext.Provider>;
}

export function useSiteConfig(): SiteConfig {
  const context = useContext(SiteConfigContext);
  if (!context) throw new Error('useSiteConfig must be used inside SiteConfigProvider');
  return context;
}
