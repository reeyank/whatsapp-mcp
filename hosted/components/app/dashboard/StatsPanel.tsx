'use client';

import type { WhatsAppStatusBody } from '../../../lib/api';
import { formatDate } from '../format';
import { LockIcon, ShieldIcon } from '../icons';

interface StatsPanelProps {
  wa: WhatsAppStatusBody;
  clientsCount: number;
  scopes: string[];
  email: string;
  createdAt: string;
}

export function StatsPanel({ wa, clientsCount, scopes, email, createdAt }: StatsPanelProps) {
  const state = wa.status.state;
  const connectionShort =
    state === 'connected'
      ? 'Connected'
      : state === 'connecting'
        ? 'Connecting'
        : state === 'awaiting_pairing'
          ? 'Linking'
          : state === 'logged_out'
            ? 'Unlinked'
            : 'Not linked';

  return (
    <section className="panel span-8" aria-labelledby="stats-h">
      <div className="panel-head">
        <h3 id="stats-h">At a glance</h3>
        <p className="hide-xs">Live values from your account</p>
      </div>
      <div className="stats">
        <div className="stat">
          <div className="k">Authorized clients</div>
          <div className="v">{clientsCount}</div>
          <div className="d">{clientsCount === 0 ? 'None connected yet' : 'Each holds its own grant'}</div>
        </div>
        <div className="stat">
          <div className="k">Sending</div>
          <div className="v">{wa.sendEnabled ? 'On' : 'Off'}</div>
          <div className="d">{wa.sendEnabled ? 'Send tools exposed' : 'Read-only default'}</div>
        </div>
        <div className="stat">
          <div className="k">Isolation</div>
          <div className="v">Per-user</div>
          <div className="d">Separate store &amp; session</div>
        </div>
        <div className="stat">
          <div className="k">Connection</div>
          <div className="v">{connectionShort}</div>
          <div className="d">Transport: {wa.status.transport}</div>
        </div>
      </div>
      <div className="isolation-note">
        <div className="callout is-ok">
          <ShieldIcon />
          <span>
            <strong>Private by construction.</strong> Each account gets its own WhatsApp session, message database, and media directory on
            this server. Your chats are never shared with other users.
          </span>
        </div>
        <div className="callout">
          <LockIcon />
          <span>
            <strong>Read-only until you opt in.</strong> Send tools stay hidden from every client until you turn sending on and a client holds
            the <code>whatsapp:send</code> scope.
          </span>
        </div>
        <dl className="stat-facts" aria-label="Access facts">
          <div>
            <dt>OAuth scopes</dt>
            <dd>{scopes.join(', ') || '—'}</dd>
          </div>
          <div>
            <dt>Account</dt>
            <dd>{email}</dd>
          </div>
          <div>
            <dt>Created</dt>
            <dd>{formatDate(createdAt)}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
