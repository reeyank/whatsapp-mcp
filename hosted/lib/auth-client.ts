'use client';

import { oauthProviderClient } from '@better-auth/oauth-provider/client';
import { createAuthClient } from 'better-auth/react';

/**
 * Browser auth client. `oauthProviderClient` forwards the signed OAuth query
 * (present while an MCP client is being authorized) with sign-in, sign-up, and
 * consent calls so Better Auth can resume the authorization request.
 */
export const authClient = createAuthClient({ plugins: [oauthProviderClient()] });

export interface PublicConfig {
  appName: string;
  appUrl: string;
  mcpUrl: string;
  signupEnabled: boolean;
  socialProviders: Array<'github' | 'google'>;
}

export async function fetchPublicConfig(): Promise<PublicConfig> {
  const response = await fetch('/api/config', { cache: 'no-store' });
  return (await response.json()) as PublicConfig;
}

/** Follow a Better Auth `{ redirect, url }` answer, or go to `fallback`. Returns false when nothing to follow. */
export function followRedirect(data: unknown, fallback?: string): boolean {
  const body = data as { redirect?: boolean; url?: string } | null;
  if (body?.url && (body.redirect ?? true)) {
    window.location.assign(body.url);
    return true;
  }
  if (fallback) {
    window.location.assign(fallback);
    return true;
  }
  return false;
}

/** True while an OAuth authorization request is in flight (the page URL carries a signed query). */
export function inOAuthFlow(): boolean {
  return typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('sig');
}

export function errorMessage(error: unknown): string {
  if (!error) return 'Something went wrong';
  if (typeof error === 'string') return error;
  const e = error as { message?: string; statusText?: string };
  return e.message || e.statusText || 'Something went wrong';
}
