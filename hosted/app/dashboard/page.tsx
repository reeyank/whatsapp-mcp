'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, dashboardApi, type ConnectedClient, type MeBody, type WhatsAppStatusBody } from '../../lib/api';
import { authClient } from '../../lib/auth-client';

const STATE_LABEL: Record<string, string> = {
  connected: 'Connected',
  connecting: 'Connecting…',
  awaiting_pairing: 'Waiting for you to scan',
  disconnected: 'Not linked',
  logged_out: 'Unlinked',
};

export default function DashboardPage() {
  const [me, setMe] = useState<MeBody | null>(null);
  const [wa, setWa] = useState<WhatsAppStatusBody | null>(null);
  const [clients, setClients] = useState<ConnectedClient[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState('');

  const guard = useCallback(async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    setError(null);
    try {
      return await work();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        window.location.assign('/sign-in');
        return undefined;
      }
      setError(e instanceof Error ? e.message : String(e));
      return undefined;
    }
  }, []);

  const refresh = useCallback(async () => {
    await guard(async () => {
      const [meBody, status, list] = await Promise.all([dashboardApi.me(), dashboardApi.status(), dashboardApi.clients()]);
      setMe(meBody);
      setWa(status);
      setClients(list.clients);
    });
  }, [guard]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const state = wa?.status.state;
  useEffect(() => {
    if (state !== 'awaiting_pairing' && state !== 'connecting') return;
    const timer = setInterval(() => {
      void dashboardApi.status().then(setWa, () => {});
    }, 3000);
    return () => clearInterval(timer);
  }, [state]);

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    await guard(work);
    setBusy(false);
  }

  if (!me || !wa) {
    return (
      <main className="shell">
        <div className="card">{error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>}</div>
      </main>
    );
  }

  const pairing = wa.status.pairing;
  return (
    <main className="shell">
      <div className="card wide">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="brand" style={{ margin: 0 }}>
            <span className="brand-dot" /> WhatsApp MCP
          </div>
          <div className="row small">
            <span className="muted">{me.user.email}</span>
            <button
              type="button"
              className="secondary"
              onClick={async () => {
                await authClient.signOut();
                window.location.assign('/sign-in');
              }}
            >
              Sign out
            </button>
          </div>
        </div>
        {error ? <div className="error" style={{ marginTop: 16 }}>{error}</div> : null}

        <section className="section stack">
          <h2>Your MCP server URL</h2>
          <div className="copy">
            <code>{me.mcp.url}</code>
            <button type="button" className="secondary" onClick={() => void navigator.clipboard.writeText(me.mcp.url)}>
              Copy
            </button>
          </div>
          <p className="small muted">
            Add this URL as a remote (HTTP) MCP server in Claude, Codex, OpenCode, Capy, or any MCP client. The client opens this site to
            sign you in and asks for your consent; no tokens to copy.
          </p>
        </section>

        <section className="section stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0 }}>WhatsApp</h2>
            <span className={`badge ${state === 'connected' ? 'ok' : 'warn'}`}>{STATE_LABEL[state ?? ''] ?? state}</span>
          </div>
          {wa.status.account ? (
            <p className="small">
              Linked as <strong>{wa.status.account.name ?? wa.status.account.id}</strong>
            </p>
          ) : null}
          {wa.qrPngDataUrl ? (
            <div className="stack">
              <div className="qr">
                <img src={wa.qrPngDataUrl} alt="WhatsApp pairing QR code" />
              </div>
              <p className="small muted">On your phone: WhatsApp → Settings → Linked devices → Link a device, then scan this code.</p>
            </div>
          ) : null}
          {pairing?.method === 'phone_code' ? (
            <div className="note">
              Enter this code in WhatsApp → Linked devices → Link with phone number: <strong style={{ fontSize: 20 }}>{pairing.code}</strong>
            </div>
          ) : null}
          {state !== 'connected' ? (
            <div className="row">
              <button type="button" disabled={busy} onClick={() => run(async () => setWa(await dashboardApi.startPairing('qr')))}>
                {pairing ? 'New QR code' : 'Link WhatsApp'}
              </button>
              <input
                type="tel"
                placeholder="Phone with country code, digits only"
                value={phone}
                onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))}
                style={{ maxWidth: 280 }}
              />
              <button
                type="button"
                className="secondary"
                disabled={busy || phone.length < 6}
                onClick={() => run(async () => setWa(await dashboardApi.startPairing('phone_code', phone)))}
              >
                Use a phone code
              </button>
            </div>
          ) : null}
          {wa.paired || state === 'connected' ? (
            <div className="row">
              <button
                type="button"
                className="danger"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm('Unlink WhatsApp and delete all synced chats and messages from this server?')) return;
                  void run(async () => {
                    await dashboardApi.logout();
                    await refresh();
                  });
                }}
              >
                Unlink and delete data
              </button>
            </div>
          ) : null}
        </section>

        <section className="section stack">
          <h2>Sending</h2>
          <label className="switch">
            <input
              type="checkbox"
              checked={wa.sendEnabled}
              disabled={busy}
              onChange={(e) => {
                const enabled = e.target.checked;
                if (enabled && !window.confirm('Allow connected AI clients to send WhatsApp messages as you?')) return;
                void run(async () => {
                  const result = await dashboardApi.setSending(enabled);
                  setWa({ ...wa, sendEnabled: result.sendEnabled });
                });
              }}
            />
            Let MCP clients send messages and media as me
          </label>
          <p className="small muted">
            Off by default. When off, send tools are hidden from every client. Limits: {wa.limits.sendPerMinute}/minute,{' '}
            {wa.limits.sendPerDay}/day.
          </p>
        </section>

        <section className="section stack">
          <h2>Connected clients</h2>
          {clients.length === 0 ? (
            <p className="small muted">No clients yet. Add your MCP URL to a client to connect it.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Client</th>
                  <th>Access</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {clients.map((client) => (
                  <tr key={client.consentId}>
                    <td>
                      {client.name ?? 'Unnamed client'}
                      <br />
                      <span className="small muted">{client.clientId}</span>
                    </td>
                    <td className="small">{client.scopes.filter((s) => s.startsWith('whatsapp:')).join(', ')}</td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            await dashboardApi.revokeClient(client.consentId);
                            setClients(clients.filter((c) => c.consentId !== client.consentId));
                          })
                        }
                      >
                        Revoke
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </main>
  );
}
