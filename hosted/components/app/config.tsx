'use client';

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { PublicConfig } from '../../lib/auth-client';

const ConfigContext = createContext<PublicConfig | null>(null);

/** Fetches the public, unauthenticated `/api/config` once for the auth screens. */
export function ConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/config', { cache: 'no-store' })
      .then((response) => (response.ok ? (response.json() as Promise<PublicConfig>) : null))
      .then((body) => {
        if (!cancelled && body) setConfig(body);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return <ConfigContext.Provider value={config}>{children}</ConfigContext.Provider>;
}

export function usePublicConfig(): PublicConfig | null {
  return useContext(ConfigContext);
}
