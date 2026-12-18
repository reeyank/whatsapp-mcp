'use client';

/** Typed fetchers for the dashboard JSON API (see docs/hosted-architecture.md#dashboard-api). */

export interface ConnectionStatus {
  state: 'disconnected' | 'connecting' | 'awaiting_pairing' | 'connected' | 'logged_out';
  transport: string;
  account: { id: string; name: string | null } | null;
  pairing: { method: 'qr'; qr: string; expiresAt: string } | { method: 'phone_code'; code: string; expiresAt: string } | null;
  lastError: string | null;
  since: string;
}

export interface WhatsAppStatusBody {
  status: ConnectionStatus;
  paired: boolean;
  sessionActive: boolean;
  sendEnabled: boolean;
  qrPngDataUrl: string | null;
  limits: { maxSessions: number; mediaMaxBytes: number; mcpPerMinute: number; sendPerMinute: number; sendPerDay: number; pairingPerHour: number };
}

export interface MeBody {
  user: { id: string; email: string; name: string; image: string | null; emailVerified: boolean; createdAt: string };
  mcp: { url: string; resource: string; scopes: string[] };
}

export interface ConnectedClient {
  consentId: string;
  clientId: string;
  name: string | null;
  uri: string | null;
  scopes: string[];
  createdAt: string;
  updatedAt: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(path, {
    method: init.method ?? 'GET',
    headers: init.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!response.ok) throw new ApiError(response.status, body.error ?? 'error', body.message ?? response.statusText);
  return body as T;
}

export const dashboardApi = {
  me: () => call<MeBody>('/api/me'),
  status: () => call<WhatsAppStatusBody>('/api/whatsapp/status'),
  startPairing: (method: 'qr' | 'phone_code', phoneNumber?: string) =>
    call<WhatsAppStatusBody>('/api/whatsapp/pairing', { method: 'POST', body: { method, ...(phoneNumber ? { phoneNumber } : {}) } }),
  setSending: (enabled: boolean) => call<{ sendEnabled: boolean }>('/api/whatsapp/sending', { method: 'POST', body: { enabled } }),
  logout: () => call<{ status: ConnectionStatus }>('/api/whatsapp/logout', { method: 'POST', body: { confirm: true } }),
  clients: () => call<{ clients: ConnectedClient[] }>('/api/clients'),
  revokeClient: (consentId: string) => call<{ revoked: true }>(`/api/clients/${encodeURIComponent(consentId)}`, { method: 'DELETE' }),
};
