'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import type { WhatsAppStatusBody } from '../../../lib/api';
import { formatBytes } from '../format';
import { WarningIcon } from '../icons';

interface PermissionsPanelProps {
  wa: WhatsAppStatusBody;
  busy: string | null;
  onSetSending: (enabled: boolean) => Promise<boolean>;
}

export function PermissionsPanel({ wa, busy, onSetSending }: PermissionsPanelProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [ack, setAck] = useState(false);
  const sendingBusy = busy === 'sending';
  const ackRef = useRef<HTMLInputElement>(null);
  const toggleRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (confirmOpen) ackRef.current?.focus();
  }, [confirmOpen]);

  function cancelConfirm() {
    setConfirmOpen(false);
    setAck(false);
    toggleRef.current?.focus();
  }

  async function enableSending() {
    if (!ack || sendingBusy) return;
    const ok = await onSetSending(true);
    if (ok) {
      setConfirmOpen(false);
      setAck(false);
      toggleRef.current?.focus();
    }
  }

  async function disableSending() {
    if (sendingBusy) return;
    await onSetSending(false);
  }

  function onToggleChange(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.checked) {
      setAck(false);
      setConfirmOpen(true);
    } else {
      void disableSending();
    }
  }

  function onConfirmKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      cancelConfirm();
    }
  }

  return (
    <section className="panel span-4" id="permissions" aria-labelledby="perm-h">
      <div className="panel-head">
        <h3 id="perm-h">Permissions</h3>
        <div className="end">
          <span className={`pill${wa.sendEnabled ? ' is-warn' : ''}`} id="mode-pill">
            <span className="dot" />
            <span>{wa.sendEnabled ? 'Sending on' : 'Read-only'}</span>
          </span>
        </div>
      </div>
      <div className="panel-body perm">
        <div className="perm-row">
          <div>
            <h4>Read chats &amp; messages</h4>
            <p>Clients granted whatsapp:read can search, list, open messages, and download media.</p>
          </div>
          <span className="tag read">scope</span>
        </div>
        <div className={`perm-row${wa.sendEnabled ? ' is-on' : ''}`} id="send-row">
          <div>
            <h4 id="send-label">Allow sending</h4>
            <p id="send-desc">
              Lets authorized clients send text and media as you. Off: send tools are hidden from every client.
            </p>
          </div>
          <label className="switch">
            <input
              ref={toggleRef}
              type="checkbox"
              role="switch"
              aria-labelledby="send-label"
              aria-describedby="send-desc"
              checked={wa.sendEnabled}
              disabled={sendingBusy}
              onChange={onToggleChange}
            />
            <span className="track" />
            <span className="thumb" />
          </label>
        </div>
        <div
          ref={confirmRef}
          className="confirm"
          role="group"
          aria-labelledby="confirm-h"
          hidden={!confirmOpen}
          onKeyDown={onConfirmKeyDown}
        >
          <h4 id="confirm-h">
            <WarningIcon /> Before you turn on sending
          </h4>
          <ul>
            <li>Messages go out from your number, as you.</li>
            <li>WhatsApp may ban numbers that send automated, bulk, or unsolicited messages.</li>
            <li>Keep per-call approval on in your clients.</li>
          </ul>
          <label className="check">
            <input ref={ackRef} type="checkbox" checked={ack} onChange={(event) => setAck(event.target.checked)} disabled={sendingBusy} />
            <span>
              I&apos;ve read the <Link prefetch={false} href="/docs#acceptable-use">acceptable use</Link> rules.
            </span>
          </label>
          <div className="row">
            <button
              className="btn btn-primary btn-sm"
              type="button"
              id="send-enable"
              disabled={!ack || sendingBusy}
              onClick={() => void enableSending()}
            >
              {sendingBusy ? 'Enabling…' : 'Enable sending'}
            </button>
            <button className="btn btn-ghost btn-sm" type="button" id="send-cancel" disabled={sendingBusy} onClick={cancelConfirm}>
              Cancel
            </button>
          </div>
        </div>
        <dl className="perm-meta" aria-label="Server limits">
          <div>
            <dt>Send rate limit</dt>
            <dd>
              {wa.limits.sendPerMinute}/min · {wa.limits.sendPerDay}/day
            </dd>
          </div>
          <div>
            <dt>MCP requests</dt>
            <dd>{wa.limits.mcpPerMinute}/min</dd>
          </div>
          <div>
            <dt>Pairing attempts</dt>
            <dd>{wa.limits.pairingPerHour}/hour</dd>
          </div>
          <div>
            <dt>Media size cap</dt>
            <dd>{formatBytes(wa.limits.mediaMaxBytes)}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
