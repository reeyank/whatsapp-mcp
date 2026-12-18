'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, dashboardApi, type ConnectedClient, type MeBody, type WhatsAppStatusBody } from '../../../lib/api';
import { authClient, errorMessage, fetchPublicConfig, type PublicConfig } from '../../../lib/auth-client';
import { BrandMark } from '../icons';
import { ThemeScript } from '../theme';
import { DashboardView } from './DashboardView';

function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message || error.code || 'Something went wrong';
  if (error instanceof Error) return error.message || 'Something went wrong';
  return String(error) || 'Something went wrong';
}

async function deleteAccountRequest(): Promise<void> {
  const response = await fetch('/api/account', {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ confirm: true }),
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  throw new ApiError(response.status, body.error ?? 'error', body.message || response.statusText || 'Could not delete account');
}

function deleteAccountMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404 || error.status === 405 || error.status === 501) {
      return 'Account deletion is not available on this server yet.';
    }
    return error.message || error.code || 'Could not delete your account.';
  }
  return errorText(error);
}

function LoadingScreen() {
  return (
    <div className="wa-root wa-dash">
      <ThemeScript />
      <main className="loading-screen" id="dash-main">
        <div className="loading-card">
          <div className="brand">
            <BrandMark className="brand-mark" />
            <span className="brand-name">WhatsApp MCP</span>
          </div>
          <p className="loading-row" role="status">
            <span className="spinner" aria-hidden="true" /> Loading your dashboard…
          </p>
        </div>
      </main>
    </div>
  );
}

function FatalScreen({ message, onRetry, retrying }: { message: string; onRetry: () => void; retrying: boolean }) {
  return (
    <div className="wa-root wa-dash">
      <ThemeScript />
      <a className="skip-link" href="#dash-main">
        Skip to content
      </a>
      <main className="loading-screen" id="dash-main">
        <div className="loading-card fatal-card" role="alert">
          <div className="brand">
            <BrandMark className="brand-mark" />
            <span className="brand-name">WhatsApp MCP</span>
          </div>
          <div>
            <h1>Couldn&apos;t load your dashboard</h1>
            <p className="muted" style={{ marginTop: 8 }}>
              {message}
            </p>
          </div>
          <div className="row">
            <button className="btn btn-primary" type="button" disabled={retrying} onClick={onRetry}>
              {retrying ? (
                <>
                  <span className="spinner" aria-hidden="true" /> Trying again…
                </>
              ) : (
                'Try again'
              )}
            </button>
            <Link className="btn btn-secondary" href="/sign-in">
              Sign in again
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}

export function DashboardClient() {
  const [me, setMe] = useState<MeBody | null>(null);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [wa, setWa] = useState<WhatsAppStatusBody | null>(null);
  const [clients, setClients] = useState<ConnectedClient[]>([]);
  const [loading, setLoading] = useState(true);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setFatalError(null);
    setActionError(null);
    const configPromise = fetchPublicConfig()
      .then((value) => (value && typeof value.mcpUrl === 'string' ? value : null))
      .catch(() => null);
    try {
      const [meBody, status, list] = await Promise.all([dashboardApi.me(), dashboardApi.status(), dashboardApi.clients()]);
      setMe(meBody);
      setWa(status);
      setClients(list.clients);
      const cfg = await configPromise;
      if (cfg) setConfig(cfg);
    } catch (e) {
      if (isUnauthorized(e)) {
        window.location.assign('/sign-in');
        return;
      }
      setFatalError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const statusState = wa?.status.state;
  useEffect(() => {
    if (!statusState) return;
    const active = statusState === 'awaiting_pairing' || statusState === 'connecting';
    const timer = window.setInterval(
      () => {
        if (document.visibilityState === 'hidden') return;
        dashboardApi.status().then(setWa, (e: unknown) => {
          if (isUnauthorized(e)) window.location.assign('/sign-in');
        });
      },
      active ? 3000 : 15000,
    );
    return () => window.clearInterval(timer);
  }, [statusState]);

  useEffect(() => {
    if (!me) return;
    function refreshOnReturn() {
      if (document.visibilityState === 'hidden') return;
      dashboardApi.status().then(setWa, (e: unknown) => {
        if (isUnauthorized(e)) window.location.assign('/sign-in');
      });
    }
    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [me]);

  async function startPairing(method: 'qr' | 'phone_code', phoneNumber?: string) {
    if (busy === 'pairing') return;
    setActionError(null);
    setBusy('pairing');
    try {
      const next = await dashboardApi.startPairing(method, phoneNumber);
      setWa(next);
      setNotice(method === 'qr' ? 'Pairing started. Scan the QR code with WhatsApp.' : 'Pairing code requested.');
    } catch (e) {
      if (isUnauthorized(e)) {
        window.location.assign('/sign-in');
        return;
      }
      setActionError(errorText(e) || 'Could not start pairing.');
    } finally {
      setBusy(null);
    }
  }

  async function refreshStatusNow() {
    if (busy === 'status') return;
    setActionError(null);
    setBusy('status');
    try {
      const next = await dashboardApi.status();
      setWa(next);
      setNotice('WhatsApp status refreshed.');
    } catch (e) {
      if (isUnauthorized(e)) {
        window.location.assign('/sign-in');
        return;
      }
      setActionError(errorText(e) || 'Could not refresh WhatsApp status.');
    } finally {
      setBusy(null);
    }
  }

  async function setSending(enabled: boolean): Promise<boolean> {
    setActionError(null);
    setBusy('sending');
    try {
      const result = await dashboardApi.setSending(enabled);
      setWa((prev) => (prev ? { ...prev, sendEnabled: result.sendEnabled } : prev));
      setNotice(
        result.sendEnabled
          ? 'Sending enabled. Authorized clients can now send WhatsApp messages as you.'
          : 'Sending disabled. Send tools are hidden from every client.',
      );
      return true;
    } catch (e) {
      if (isUnauthorized(e)) {
        window.location.assign('/sign-in');
        return false;
      }
      setActionError(errorText(e) || 'Could not update the sending setting.');
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function logoutWhatsApp(): Promise<string | null> {
    if (busy === 'logout') return null;
    setActionError(null);
    setBusy('logout');
    try {
      const result = await dashboardApi.logout();
      let next: WhatsAppStatusBody | null = null;
      try {
        next = await dashboardApi.status();
      } catch (e) {
        if (isUnauthorized(e)) {
          window.location.assign('/sign-in');
          return null;
        }
      }
      if (next) {
        setWa(next);
      } else {
        setWa((prev) =>
          prev
            ? {
                ...prev,
                status: { ...result.status, account: null, pairing: null },
                paired: false,
                sessionActive: false,
                sendEnabled: false,
                qrPngDataUrl: null,
              }
            : prev,
        );
      }
      setNotice('WhatsApp unlinked and local data deleted.');
      return null;
    } catch (e) {
      if (isUnauthorized(e)) {
        window.location.assign('/sign-in');
        return null;
      }
      return errorText(e) || 'Could not unlink WhatsApp.';
    } finally {
      setBusy(null);
    }
  }

  async function revokeClient(consentId: string): Promise<string | null> {
    setActionError(null);
    setBusy(`revoke:${consentId}`);
    try {
      await dashboardApi.revokeClient(consentId);
      setClients((prev) => prev.filter((client) => client.consentId !== consentId));
      setNotice('Client access revoked.');
      return null;
    } catch (e) {
      if (isUnauthorized(e)) {
        window.location.assign('/sign-in');
        return null;
      }
      return errorText(e) || 'Could not revoke this client.';
    } finally {
      setBusy(null);
    }
  }

  async function deleteAccount(): Promise<string | null> {
    if (busy === 'delete') return null;
    setActionError(null);
    setBusy('delete');
    try {
      await deleteAccountRequest();
      try {
        await authClient.signOut();
      } catch {
        // The account is already gone; continue to the landing page.
      }
      window.location.assign('/');
      return null;
    } catch (e) {
      if (isUnauthorized(e)) {
        window.location.assign('/sign-in');
        return null;
      }
      return deleteAccountMessage(e);
    } finally {
      setBusy(null);
    }
  }

  async function signOutNow(): Promise<void> {
    setActionError(null);
    setBusy('signout');
    try {
      const result = await authClient.signOut();
      if (result && 'error' in result && result.error) {
        setActionError(errorMessage(result.error));
        setBusy(null);
        return;
      }
      window.location.assign('/sign-in');
    } catch (e) {
      setActionError(errorMessage(e));
      setBusy(null);
    }
  }

  if (loading) return <LoadingScreen />;
  if (!me || !wa) {
    return <FatalScreen message={fatalError || 'Something went wrong while loading your account.'} onRetry={() => void loadAll()} retrying={loading} />;
  }
  return (
    <DashboardView
      me={me}
      config={config}
      wa={wa}
      clients={clients}
      busy={busy}
      actionError={actionError}
      notice={notice}
      onDismissError={() => setActionError(null)}
      onStartPairing={startPairing}
      onRefreshStatus={refreshStatusNow}
      onSetSending={setSending}
      onLogout={logoutWhatsApp}
      onRevoke={revokeClient}
      onDeleteAccount={deleteAccount}
      onSignOut={signOutNow}
    />
  );
}
