'use client';

import type { WhatsAppStatusBody } from '../../../lib/api';

interface DangerPanelProps {
  wa: WhatsAppStatusBody;
  busy: string | null;
  onRequestUnlink: () => void;
  onRequestDelete: () => void;
  onSignOut: () => Promise<void>;
}

export function DangerPanel({ wa, busy, onRequestUnlink, onRequestDelete, onSignOut }: DangerPanelProps) {
  const linked = wa.paired || wa.status.state === 'connected';
  return (
    <section className="panel span-12" id="settings" aria-labelledby="danger-h">
      <div className="panel-head">
        <h3 id="danger-h">Account &amp; danger zone</h3>
      </div>
      <div className="danger-list">
        <div className="danger-row">
          <div>
            <h4>Sign out</h4>
            <p>Sign out of this browser. Your WhatsApp link stays active for your authorized MCP clients.</p>
          </div>
          <button className="btn btn-secondary btn-sm" type="button" disabled={busy === 'signout'} onClick={() => void onSignOut()}>
            {busy === 'signout' ? 'Signing out…' : 'Sign out'}
          </button>
        </div>
        <div className="danger-row">
          <div>
            <h4>Unlink WhatsApp</h4>
            <p>
              Ends the linked-device session and deletes synced chats, messages, media, and saved credentials from this server. Sending is
              turned off.
            </p>
          </div>
          <button className="btn btn-danger btn-sm" type="button" disabled={busy === 'logout' || !linked} onClick={onRequestUnlink}>
            Unlink WhatsApp
          </button>
        </div>
        <div className="danger-row">
          <div>
            <h4>Delete account</h4>
            <p>Unlinks WhatsApp, revokes every authorized client, and erases your account and all data we hold for you. This cannot be undone.</p>
          </div>
          <button className="btn btn-danger btn-sm" type="button" disabled={busy === 'delete'} onClick={onRequestDelete}>
            Delete account
          </button>
        </div>
      </div>
    </section>
  );
}
