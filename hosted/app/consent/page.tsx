'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { authClient, errorMessage, followRedirect } from '../../lib/auth-client';
import { AuthShell } from '../../components/app/AuthShell';
import { BrandMark, Ticks } from '../../components/app/icons';
import '../../components/app/app.css';
import '../auth.css';

const SCOPE_INFO: Record<string, { title: string; description: string; tag: string; tagClass?: string; required?: boolean }> = {
  'whatsapp:read': {
    title: 'Read your chats, contacts & messages',
    description: 'Search, list, and open messages and attachments in your linked WhatsApp account.',
    tag: 'required',
    tagClass: 'read',
    required: true,
  },
  'whatsapp:send': {
    title: 'Send messages & media as you',
    description: 'Send text and media from your number. Uncheck to keep this client read-only.',
    tag: 'sends',
    tagClass: 'send',
  },
  offline_access: {
    title: 'Stay connected',
    description: 'Refresh access without asking you to sign in again.',
    tag: 'standard',
  },
  openid: { title: 'Confirm your identity', description: 'Verify who you are when connecting.', tag: 'standard' },
  profile: { title: 'See your name', description: 'Share your profile name with this client.', tag: 'standard' },
  email: { title: 'See your email address', description: 'Share your account email with this client.', tag: 'standard' },
};

interface ClientInfo {
  client_id: string;
  client_name?: string;
  client_uri?: string;
}

interface CurrentUser {
  name: string;
  email: string;
}

function clientHost(clientId: string): string | null {
  try {
    const url = new URL(clientId);
    return url.protocol === 'https:' ? url.host : null;
  } catch {
    return null;
  }
}

function initialsFor(value: string): string {
  const parts = value.trim().split(/[\s@._-]+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = parts[0]![0] ?? '';
  const second = parts.length > 1 ? (parts[1]![0] ?? '') : '';
  return `${first}${second}`.toUpperCase();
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
  const search = params.toString();
  const clientId = params.get('client_id') ?? '';
  const scopeParam = params.get('scope') ?? '';
  const requested = useMemo(() => scopeParam.split(/\s+/).filter(Boolean), [scopeParam]);
  const [client, setClient] = useState<ClientInfo | null>(null);
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [allowSend, setAllowSend] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [decision, setDecision] = useState<'allow' | 'deny' | null>(null);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    if (!clientId) return;
    let cancelled = false;
    authClient.oauth2
      .publicClient({ query: { client_id: clientId } })
      .then(
        ({ data }) => {
          if (!cancelled) setClient((data as ClientInfo | null) ?? null);
        },
        () => {},
      );
    return () => {
      cancelled = true;
    };
  }, [clientId]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => (response.ok ? (response.json() as Promise<{ user?: CurrentUser }>) : null))
      .then((body) => {
        if (!cancelled && body?.user) setUser({ name: body.user.name, email: body.user.email });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const busy = decision !== null || switching;

  async function decide(accept: boolean) {
    if (busy) return;
    setDecision(accept ? 'allow' : 'deny');
    setError(null);
    const scope = requested.filter((s) => allowSend || s !== 'whatsapp:send').join(' ');
    try {
      const { data, error: consentError } = await authClient.oauth2.consent({ accept, ...(accept ? { scope } : {}) });
      if (consentError) {
        setError(errorMessage(consentError));
        setDecision(null);
        return;
      }
      if (!followRedirect(data)) {
        setError('Consent was recorded, but no redirect was returned. Close this tab and try connecting again.');
        setDecision(null);
      }
    } catch (e) {
      setError(errorMessage(e));
      setDecision(null);
    }
  }

  async function switchAccount() {
    if (busy) return;
    setSwitching(true);
    try {
      await authClient.signOut();
    } catch {
      // Redirect to sign-in regardless; the page will show the signed-out state.
    }
    window.location.assign(`/sign-in${search ? `?${search}` : ''}`);
  }

  const name = client?.client_name || 'An application';
  const host = clientHost(clientId);
  const appInitial = (name.trim()[0] || 'A').toUpperCase();
  return (
    <AuthShell pageTitle={client?.client_name ? `Authorize ${client.client_name}` : 'Authorize access'} variant="consent">
      <section className="consent" aria-labelledby="cs-h">
        <div className="consent-logos" aria-hidden="true">
          <span className="app-chip">{appInitial}</span>
          <span className="dots">
            <i />
            <i />
            <i />
          </span>
          <BrandMark className="brand-mark" />
        </div>
        <h1 id="cs-h">
          <b>{name}</b> wants to access your WhatsApp MCP account
        </h1>
        {user ? (
          <p className="acct-line">
            <span className="mini-av" aria-hidden="true">
              {initialsFor(user.name || user.email)}
            </span>
            {user.email} ·{' '}
            <button type="button" className="linklike" disabled={busy} onClick={() => void switchAccount()}>
              {switching ? 'Signing out…' : 'Not you?'}
            </button>
          </p>
        ) : null}

        <form
          onSubmit={(event) => {
            event.preventDefault();
            void decide(true);
          }}
          aria-busy={busy}
        >
          <fieldset className="scope-fieldset">
            <legend className="sr-only">Permissions requested</legend>
            {requested.length === 0 ? (
              <p className="form-msg is-error" role="alert" style={{ marginTop: 22 }}>
                This authorization request did not ask for any permissions, so it cannot be approved.
              </p>
            ) : (
              <ul className="scope-list">
                {requested.map((scope) => {
                  const info = SCOPE_INFO[scope];
                  const title = info?.title ?? scope;
                  const description = info?.description ?? 'Additional access requested by this client.';
                  const tag = info?.tag ?? 'other';
                  const tagClass = info?.tagClass ? ` ${info.tagClass}` : '';
                  if (scope === 'whatsapp:send') {
                    return (
                      <li key={scope}>
                        <label>
                          <input
                            type="checkbox"
                            checked={allowSend}
                            onChange={(event) => setAllowSend(event.target.checked)}
                            disabled={busy}
                            aria-describedby="scope-send-desc"
                          />
                          <span>
                            <b>{title}</b>
                            <small id="scope-send-desc">
                              {description} <code>{scope}</code>
                            </small>
                          </span>
                          <span className={`tag${tagClass}`}>{tag}</span>
                        </label>
                      </li>
                    );
                  }
                  return (
                    <li key={scope}>
                      <label className="is-disabled">
                        <input type="checkbox" checked readOnly disabled />
                        <span>
                          <b>{title}</b>
                          <small>
                            {description} <code>{scope}</code>
                          </small>
                        </span>
                        <span className={`tag${tagClass}`}>{tag}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </fieldset>

          <dl className="client-info">
            <div>
              <dt>Client</dt>
              <dd>
                {host ? (
                  <span className="verified">
                    <Ticks aria-hidden="true" /> Published by {host}
                  </span>
                ) : clientId ? (
                  'Dynamically registered client'
                ) : (
                  'Unknown client'
                )}
              </dd>
            </div>
            <div>
              <dt>Client ID</dt>
              <dd>{clientId || 'Not provided'}</dd>
            </div>
          </dl>

          {error ? (
            <p className="form-msg is-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="acts">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void decide(false)}>
              {decision === 'deny' ? 'Denying…' : 'Deny'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || requested.length === 0}>
              {decision === 'allow' ? 'Allowing…' : 'Allow access'}
            </button>
          </div>
        </form>
        <p className="fine">
          Only allow apps you trust. Revoke anytime in <Link href="/dashboard#clients">Dashboard → Clients</Link>.
        </p>
      </section>
    </AuthShell>
  );
}
