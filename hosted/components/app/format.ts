/** Small display helpers used by the dashboard. */

export function initialsFor(value: string): string {
  const parts = value.trim().split(/[\s@._-]+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0]![0] ?? '';
  const second = parts.length > 1 ? (parts[1]![0] ?? '') : '';
  return `${first}${second}`.toUpperCase();
}

function validDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(iso: string | null | undefined): string {
  const date = validDate(iso);
  if (!date) return iso ? String(iso) : '—';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatDateTime(iso: string | null | undefined): string {
  const date = validDate(iso);
  if (!date) return iso ? String(iso) : '—';
  return date.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 * 1024) {
    const mib = bytes / (1024 * 1024);
    return `${Number.isInteger(mib) ? mib : mib.toFixed(1)} MiB`;
  }
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

export function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.ceil(seconds));
  if (safe >= 60) return `${Math.floor(safe / 60)}m ${String(safe % 60).padStart(2, '0')}s`;
  return `${safe}s`;
}

/** Best human-readable identifier for a client: its registered URI host or client id. */
export function clientSubtitle(clientId: string, uri: string | null): string {
  if (uri) {
    try {
      const url = new URL(uri);
      if (url.protocol === 'https:' || url.protocol === 'http:') return url.host;
    } catch {
      // fall through to client id
    }
  }
  try {
    const url = new URL(clientId);
    if (url.protocol === 'https:') return url.host;
  } catch {
    // opaque client id
  }
  return clientId;
}
