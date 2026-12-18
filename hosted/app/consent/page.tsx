'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { authClient, errorMessage, followRedirect } from '../../lib/auth-client';
import { AuthShell } from '../auth-shell';

const SCOPE_TEXT: Record<string, string> = {
  'whatsapp:read': 'Read your chats, contacts, and messages, and see your WhatsApp link status',
  'whatsapp:send': 'Send messages and media as you (only after you enable sending in your dashboard)',
  offline_access: 'Stay connected without asking you again (refresh tokens)',
  openid: 'Confirm your identity',
  profile: 'See your name',
  email: 'See your email address',
};

interface ClientInfo {
  client_id: string;
  client_name?: string;
  client_uri?: string;
}

function clientHost(clientId: string): string | null {
  try {
    const url = new URL(clientId);
    return url.protocol === 'https:' ? url.host : null;
  } catch {
    return null;
  }
}

export default function ConsentPage() {
  return (
    <Suspense>
      <ConsentForm />
    </Suspense>
  );
}

function ConsentForm() {
  const params = useSearchParams();
  const clientId = params.get('client_id') ?? '';
  const scopeParam = params.get('scope') ?? '';
  const requested = useMemo(() => scopeParam.split(' ').filter(Boolean), [scopeParam]);
  const [client, setClient] = useState<ClientInfo | null>(null);
  const [allowSend, setAllowSend] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!clientId) return;
    authClient.oauth2
      .publicClient({ query: { client_id: clientId } })
      .then(({ data }) => setClient((data as ClientInfo | null) ?? null), () => {});
  }, [clientId]);

  async function decide(accept: boolean) {
    setBusy(true);
    setError(null);
    const scope = requested.filter((s) => allowSend || s !== 'whatsapp:send').join(' ');
    const { data, error } = await authClient.oauth2.consent({ accept, ...(accept ? { scope } : {}) });
    if (error) {
      setError(errorMessage(error));
      setBusy(false);
      return;
    }
    if (!followRedirect(data)) setBusy(false);
  }

  const name = client?.client_name || 'An application';
  const host = clientHost(clientId);
  return (
    <AuthShell
      title={`Allow ${name} to use your WhatsApp?`}
      lead={
        host ? (
          <>
            Client identity is published by <strong>{host}</strong>.
          </>
        ) : (
          <>Only continue if you started this connection yourself.</>
        )
      }
    >
      <div className="stack">
        {error ? <div className="error">{error}</div> : null}
        <ul className="scopes">
          {requested.map((scope) => (
            <li key={scope}>
              {scope === 'whatsapp:send' ? (
                <label className="check">
                  <input type="checkbox" checked={allowSend} onChange={(e) => setAllowSend(e.target.checked)} />
                  <span>
                    <strong>{scope}</strong>
                    <br />
                    <span className="muted">{SCOPE_TEXT[scope]}</span>
                  </span>
                </label>
              ) : (
                <>
                  <strong>{scope}</strong>
                  <br />
                  <span className="muted small">{SCOPE_TEXT[scope] ?? 'Additional access'}</span>
                </>
              )}
            </li>
          ))}
        </ul>
        <p className="small muted">Client ID: <code>{clientId}</code></p>
        <div className="row end">
          <button type="button" className="secondary" disabled={busy} onClick={() => decide(false)}>
            Deny
          </button>
          <button type="button" disabled={busy} onClick={() => decide(true)}>
            Allow
          </button>
        </div>
      </div>
    </AuthShell>
  );
}
