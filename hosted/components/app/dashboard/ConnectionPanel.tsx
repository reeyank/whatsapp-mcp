'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { WhatsAppStatusBody } from '../../../lib/api';
import { formatCountdown, formatDate, formatDateTime } from '../format';
import { PhoneIcon, QrIcon, Ticks, WarningIcon } from '../icons';

interface ConnectionPanelProps {
  wa: WhatsAppStatusBody;
  clientsCount: number;
  busy: string | null;
  onStartPairing: (method: 'qr' | 'phone_code', phoneNumber?: string) => Promise<void>;
  onRefreshStatus: () => Promise<void>;
  onRequestUnlink: () => void;
}

const STATE_PILL: Record<string, { label: string; className: string }> = {
  connected: { label: 'Connected', className: 'pill is-ok' },
  connecting: { label: 'Connecting…', className: 'pill is-warn' },
  awaiting_pairing: { label: 'Waiting for scan', className: 'pill is-warn' },
  disconnected: { label: 'Not linked', className: 'pill' },
  logged_out: { label: 'Unlinked', className: 'pill' },
};

const RING_CIRCUMFERENCE = 44;
const QR_RING_REFERENCE_SECONDS = 60;

export function ConnectionPanel({ wa, clientsCount, busy, onStartPairing, onRefreshStatus, onRequestUnlink }: ConnectionPanelProps) {
  const state = wa.status.state;
  const pairing = wa.status.pairing;
  const isLinked = state === 'connected';
  const pairingBusy = busy === 'pairing';
  const statusBusy = busy === 'status';
  const pill = STATE_PILL[state] ?? { label: state, className: 'pill' };

  const [phoneMode, setPhoneMode] = useState(false);
  const [phone, setPhone] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const phoneInputRef = useRef<HTMLInputElement>(null);

  const pairingKey = pairing?.expiresAt ?? null;
  useEffect(() => {
    if (!pairingKey) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [pairingKey]);

  useEffect(() => {
    if (phoneMode) phoneInputRef.current?.focus();
  }, [phoneMode]);

  const expiresMs = pairing ? new Date(pairing.expiresAt).getTime() : NaN;
  const secondsLeft = Number.isFinite(expiresMs) ? Math.max(0, Math.ceil((expiresMs - now) / 1000)) : 0;
  const expired = pairing ? !Number.isFinite(expiresMs) || secondsLeft <= 0 : false;
  const ringRatio = Math.min(1, Math.max(0, secondsLeft / QR_RING_REFERENCE_SECONDS));
  const ringOffset = RING_CIRCUMFERENCE - RING_CIRCUMFERENCE * ringRatio;

  async function submitPhone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pairingBusy || phone.length < 6) return;
    const value = phone;
    setPhoneMode(false);
    await onStartPairing('phone_code', value);
  }

  const phoneForm = phoneMode ? (
    <form className="phone-form" onSubmit={submitPhone} aria-label="Link with phone number">
      <div className="field">
        <label htmlFor="pair-phone">Phone number</label>
        <input
          ref={phoneInputRef}
          className="input"
          id="pair-phone"
          name="phone"
          type="tel"
          inputMode="numeric"
          autoComplete="tel"
          placeholder="15551234567"
          value={phone}
          onChange={(event) => setPhone(event.target.value.replace(/\D/g, '').slice(0, 15))}
          disabled={pairingBusy}
          aria-describedby="pair-phone-hint"
        />
        <span className="hint" id="pair-phone-hint">
          Digits only, with country code (6–15 digits).
        </span>
      </div>
      <button className="btn btn-primary btn-sm" type="submit" disabled={pairingBusy || phone.length < 6 || phone.length > 15}>
        {pairingBusy ? 'Requesting…' : 'Use phone code'}
      </button>
      <button className="btn btn-ghost btn-sm" type="button" onClick={() => setPhoneMode(false)} disabled={pairingBusy}>
        Cancel
      </button>
    </form>
  ) : null;

  const accountName = wa.status.account?.name?.trim();
  const accountId = wa.status.account?.id;

  return (
    <section className="panel span-7" id="connection" aria-labelledby="conn-h">
      <div className="panel-head">
        <h3 id="conn-h">WhatsApp connection</h3>
        <div className="end">
          <span className={pill.className} id="conn-pill">
            <span className="dot" />
            <span>{pill.label}</span>
          </span>
        </div>
      </div>
      <div className="panel-body">
        {isLinked ? (
          <div>
            <div className="conn">
              <div className="conn-ico" aria-hidden="true">
                <PhoneIcon />
              </div>
              <div>
                <h4>{accountName || accountId || 'WhatsApp linked'}</h4>
                <div className="meta">
                  {accountName && accountId ? (
                    <span>
                      <code>{accountId.split('@')[0]}</code>
                    </span>
                  ) : null}
                  <span>
                    <Ticks className="ticks is-read" aria-hidden="true" /> Linked {formatDateTime(wa.status.since)}
                  </span>
                </div>
                <dl>
                  <div>
                    <dt>Transport</dt>
                    <dd>{wa.status.transport}</dd>
                  </div>
                  <div>
                    <dt>Session</dt>
                    <dd>{wa.sessionActive ? 'Active' : 'Idle'}</dd>
                  </div>
                  <div>
                    <dt>Sending</dt>
                    <dd>{wa.sendEnabled ? 'On' : 'Off'}</dd>
                  </div>
                  <div>
                    <dt>Clients</dt>
                    <dd>{clientsCount}</dd>
                  </div>
                </dl>
                <div className="conn-actions">
                  <button
                    className="btn btn-secondary btn-sm"
                    type="button"
                    disabled={statusBusy}
                    onClick={() => void onRefreshStatus()}
                  >
                    {statusBusy ? 'Refreshing…' : 'Refresh status'}
                  </button>
                  <button className="btn btn-danger btn-sm" type="button" disabled={busy === 'logout'} onClick={onRequestUnlink}>
                    Unlink WhatsApp
                  </button>
                </div>
              </div>
            </div>
            {wa.status.lastError ? (
              <div className="callout is-warn conn-note" role="status">
                <WarningIcon />
                <span>
                  <strong>Last connection issue:</strong> {wa.status.lastError}
                </span>
              </div>
            ) : null}
          </div>
        ) : null}

        {state === 'awaiting_pairing' && pairing?.method === 'qr' ? (
          <div className="linking">
            <div className="qr-col">
              <div className={`qr-wrap${expired ? ' is-expired' : ''}`}>
                {wa.qrPngDataUrl ? (
                  <img src={wa.qrPngDataUrl} alt="WhatsApp pairing QR code" width={400} height={400} />
                ) : (
                  <p className="panel-note">QR image is not available yet.</p>
                )}
                {expired && wa.qrPngDataUrl ? <span className="qr-expired-badge">Code expired</span> : null}
              </div>
              <p className={`qr-cap${expired ? ' is-expired' : ''}`}>
                <svg className="ring" viewBox="0 0 18 18" aria-hidden="true">
                  <circle className="bg" cx="9" cy="9" r="7" />
                  <circle className="fg" cx="9" cy="9" r="7" style={{ strokeDashoffset: ringOffset }} />
                </svg>
                <span>{expired ? 'Code expired' : `New code in ${formatCountdown(secondsLeft)}`}</span>
              </p>
            </div>
            <div>
              <h4>Scan with WhatsApp on your phone</h4>
              <ol className="link-steps">
                <li>
                  <span>
                    Open <b>WhatsApp</b> on your phone.
                  </span>
                </li>
                <li>
                  <span>
                    Go to <b>Settings → Linked devices</b> (Android: <b>⋮ → Linked devices</b>).
                  </span>
                </li>
                <li>
                  <span>
                    Tap <b>Link a device</b> and point the camera at this code.
                  </span>
                </li>
              </ol>
              {expired ? (
                <div className="callout is-warn conn-note" role="status">
                  <WarningIcon />
                  <span>
                    <strong>This QR code has expired.</strong> Request a new code to keep linking.
                  </span>
                </div>
              ) : null}
              <div className="conn-actions">
                <button
                  className={`btn ${expired ? 'btn-primary' : 'btn-secondary'} btn-sm`}
                  type="button"
                  disabled={pairingBusy}
                  onClick={() => void onStartPairing('qr')}
                >
                  {pairingBusy ? 'Requesting QR…' : 'Refresh QR code'}
                </button>
                <button className="btn btn-ghost btn-sm" type="button" disabled={pairingBusy} onClick={() => setPhoneMode((value) => !value)}>
                  {phoneMode ? 'Hide phone option' : 'Link with phone number instead'}
                </button>
              </div>
              {phoneForm}
              <p className="panel-note">
                This is a real pairing code generated for your session. It is shown only here; the page polls status while you link and stops
                as soon as WhatsApp connects.
              </p>
            </div>
          </div>
        ) : null}

        {state === 'awaiting_pairing' && pairing?.method === 'phone_code' ? (
          <div className="linking">
            <div className="qr-col">
              <div className="phone-code-box">
                <span className="label">Pairing code</span>
                <strong>{pairing.code}</strong>
              </div>
              <p className={`qr-cap${expired ? ' is-expired' : ''}`}>
                <svg className="ring" viewBox="0 0 18 18" aria-hidden="true">
                  <circle className="bg" cx="9" cy="9" r="7" />
                  <circle className="fg" cx="9" cy="9" r="7" style={{ strokeDashoffset: ringOffset }} />
                </svg>
                <span>{expired ? 'Code expired' : `Code expires in ${formatCountdown(secondsLeft)}`}</span>
              </p>
            </div>
            <div>
              <h4>Enter this code in WhatsApp</h4>
              <ol className="link-steps">
                <li>
                  <span>
                    Open <b>WhatsApp</b> on your phone.
                  </span>
                </li>
                <li>
                  <span>
                    Go to <b>Settings → Linked devices</b> and tap <b>Link with phone number</b>.
                  </span>
                </li>
                <li>
                  <span>Type the code shown here.</span>
                </li>
              </ol>
              {expired ? (
                <div className="callout is-warn conn-note" role="status">
                  <WarningIcon />
                  <span>
                    <strong>This code has expired.</strong> Request a new phone code to continue.
                  </span>
                </div>
              ) : null}
              <div className="conn-actions">
                <button className="btn btn-secondary btn-sm" type="button" disabled={pairingBusy} onClick={() => setPhoneMode((value) => !value)}>
                  {phoneMode ? 'Hide phone option' : 'Request a new code'}
                </button>
              </div>
              {phoneForm}
            </div>
          </div>
        ) : null}

        {state === 'awaiting_pairing' && !pairing ? (
          <div className="connecting-box" role="status">
            <span className="spinner" aria-hidden="true" /> Waiting for WhatsApp to prepare a pairing code…
          </div>
        ) : null}

        {state === 'connecting' ? (
          <div className="stack-gap">
            <div className="connecting-box" role="status">
              <span className="spinner" aria-hidden="true" /> Connecting to WhatsApp…
            </div>
            <p className="panel-note">This page checks status every few seconds. If it stalls, refresh the status or unlink and link again.</p>
            <div className="conn-actions">
              <button className="btn btn-secondary btn-sm" type="button" disabled={statusBusy} onClick={() => void onRefreshStatus()}>
                {statusBusy ? 'Refreshing…' : 'Refresh status'}
              </button>
            </div>
          </div>
        ) : null}

        {!isLinked && state !== 'awaiting_pairing' && state !== 'connecting' ? (
          <div className="empty">
            <div className="conn-ico" aria-hidden="true">
              <PhoneIcon />
            </div>
            <h4>Link your WhatsApp to get started</h4>
            <p>Scan one QR code from your phone. Your phone stays the primary device, and you can unlink at any time.</p>
            <div className="empty-actions">
              <button className="btn btn-primary" type="button" disabled={pairingBusy} onClick={() => void onStartPairing('qr')}>
                {pairingBusy ? (
                  <>
                    <span className="spinner" aria-hidden="true" /> Starting…
                  </>
                ) : (
                  <>
                    <QrIcon /> Link WhatsApp
                  </>
                )}
              </button>
              <button className="btn btn-ghost btn-sm" type="button" disabled={pairingBusy} onClick={() => setPhoneMode((value) => !value)}>
                {phoneMode ? 'Hide phone option' : 'Link with phone number instead'}
              </button>
            </div>
            {phoneForm}
            {wa.status.lastError ? (
              <div className="callout is-warn conn-note" role="status">
                <WarningIcon />
                <span>
                  <strong>Last connection issue:</strong> {wa.status.lastError}
                </span>
              </div>
            ) : null}
            {wa.status.since && state === 'logged_out' ? (
              <p className="panel-note">Last unlinked {formatDate(wa.status.since)}. Previous chats and credentials were deleted.</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
