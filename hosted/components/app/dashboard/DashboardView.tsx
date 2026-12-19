'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ConnectedClient, MeBody, WhatsAppStatusBody } from '../../../lib/api';
import type { PublicConfig } from '../../../lib/auth-client';
import { Dialog } from '../Dialog';
import {
  BrandMark,
  ChevronDownIcon,
  CodeIcon,
  DocsIcon,
  GitHubIcon,
  GridIcon,
  LockIcon,
  LogoutIcon,
  MenuIcon,
  PhoneIcon,
  SettingsIcon,
  ShieldIcon,
  UserIcon,
  WarningIcon,
  WrenchIcon,
} from '../icons';
import { ThemeScript, ThemeToggle } from '../theme';
import { useDocumentTitle } from '../useDocumentTitle';
import { ClientsPanel } from './ClientsPanel';
import { ConnectionPanel } from './ConnectionPanel';
import { DangerPanel } from './DangerPanel';
import { EndpointPanel } from './EndpointPanel';
import { PermissionsPanel } from './PermissionsPanel';
import { StatsPanel } from './StatsPanel';

export interface DashboardViewProps {
  me: MeBody;
  config: PublicConfig | null;
  wa: WhatsAppStatusBody;
  clients: ConnectedClient[];
  busy: string | null;
  actionError: string | null;
  notice: string;
  onDismissError: () => void;
  onStartPairing: (method: 'qr' | 'phone_code', phoneNumber?: string) => Promise<void>;
  onRefreshStatus: () => Promise<void>;
  onSetSending: (enabled: boolean) => Promise<boolean>;
  onLogout: () => Promise<string | null>;
  onRevoke: (consentId: string) => Promise<string | null>;
  onDeleteAccount: () => Promise<string | null>;
  onSignOut: () => Promise<void>;
}

const TOP_STATUS: Record<string, { className: string; label: string }> = {
  connected: { className: 'pill is-ok', label: 'WhatsApp connected' },
  connecting: { className: 'pill is-warn', label: 'Linking…' },
  awaiting_pairing: { className: 'pill is-warn', label: 'Waiting for scan' },
  disconnected: { className: 'pill', label: 'WhatsApp not linked' },
  logged_out: { className: 'pill', label: 'WhatsApp not linked' },
};

function clientLabel(client: ConnectedClient): string {
  return client.name?.trim() || 'this client';
}

export function DashboardView(props: DashboardViewProps) {
  const {
    me,
    config,
    wa,
    clients,
    busy,
    actionError,
    notice,
    onDismissError,
    onStartPairing,
    onRefreshStatus,
    onSetSending,
    onLogout,
    onRevoke,
    onDeleteAccount,
    onSignOut,
  } = props;
  const appName = config?.appName || 'WhatsApp MCP';
  useDocumentTitle(`Dashboard — ${appName}`);
  const state = wa.status.state;
  const topStatus = TOP_STATUS[state] ?? { className: 'pill', label: state };

  const name = me.user.name?.trim() || me.user.email.split('@')[0] || 'there';
  const firstName = name.split(/\s+/)[0] || name;
  const initials = (
    (name
      .split(/[\s._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0] ?? '')
      .join('') || '?') as string
  ).toUpperCase();
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  const origin = typeof window === 'undefined' ? config?.appUrl ?? '' : window.location.origin;
  const mcpUrl = config?.mcpUrl || (origin ? `${origin}/mcp` : me.mcp.url);

  let welcomeSub: string;
  if (state === 'connected') {
    welcomeSub =
      clients.length === 0
        ? 'Your WhatsApp is linked. Add an MCP client to start using it.'
        : `Your WhatsApp is linked and ${clients.length} ${clients.length === 1 ? 'client is' : 'clients are'} authorized.`;
  } else if (state === 'awaiting_pairing') {
    welcomeSub =
      wa.status.pairing?.method === 'phone_code'
        ? 'Enter the pairing code in WhatsApp to finish linking.'
        : 'Scan the QR code with your phone to finish linking.';
  } else if (state === 'connecting') {
    welcomeSub = 'Connecting to WhatsApp…';
  } else {
    welcomeSub = 'Link WhatsApp to start using it from your AI clients.';
  }

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeSection, setActiveSection] = useState('overview');
  const [unlinkOpen, setUnlinkOpen] = useState(false);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteAck, setDeleteAck] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ConnectedClient | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  const sideRef = useRef<HTMLElement>(null);
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  const acctRef = useRef<HTMLDivElement>(null);
  const acctBtnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!drawerOpen) return;
    const first = sideRef.current?.querySelector<HTMLElement>('a, button');
    first?.focus();
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
        menuToggleRef.current?.focus();
      }
    }
    function onResize() {
      if (window.innerWidth > 880) setDrawerOpen(false);
    }
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [drawerOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
    function onDocMouseDown(event: MouseEvent) {
      if (acctRef.current && !acctRef.current.contains(event.target as Node)) setMenuOpen(false);
    }
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [menuOpen]);

  useEffect(() => {
    const ids = ['overview', 'connection', 'clients', 'permissions', 'settings'];
    function onScroll() {
      let bestId = 'overview';
      let bestTop = -Infinity;
      for (const id of ids) {
        const el = document.getElementById(id);
        if (!el) continue;
        const top = el.getBoundingClientRect().top;
        if (top <= 130 && top > bestTop) {
          bestTop = top;
          bestId = id;
        }
      }
      setActiveSection(bestId);
    }
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  function closeDrawer(returnFocus = false) {
    setDrawerOpen(false);
    if (returnFocus) menuToggleRef.current?.focus();
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []).filter(
      (el) => !el.hasAttribute('disabled'),
    );
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(current + 1) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(current - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setMenuOpen(false);
      acctBtnRef.current?.focus();
    } else if (event.key === 'Tab') {
      setMenuOpen(false);
    }
  }

  function openUnlink() {
    setUnlinkError(null);
    setUnlinkOpen(true);
  }

  function openDelete() {
    setDeleteAck(false);
    setDeleteError(null);
    setDeleteOpen(true);
  }

  function openRevoke(client: ConnectedClient) {
    setRevokeError(null);
    setRevokeTarget(client);
  }

  async function confirmUnlink() {
    if (busy === 'logout') return;
    setUnlinkError(null);
    const err = await onLogout();
    if (err) setUnlinkError(err);
    else setUnlinkOpen(false);
  }

  async function confirmDelete() {
    if (!deleteAck || busy === 'delete') return;
    setDeleteError(null);
    const err = await onDeleteAccount();
    if (err) setDeleteError(err);
  }

  async function confirmRevoke() {
    if (!revokeTarget) return;
    if (busy === `revoke:${revokeTarget.consentId}`) return;
    setRevokeError(null);
    const err = await onRevoke(revokeTarget.consentId);
    if (err) setRevokeError(err);
    else setRevokeTarget(null);
  }

  const revokeBusy = revokeTarget ? busy === `revoke:${revokeTarget.consentId}` : false;

  return (
    <div className="wa-root wa-dash">
      <ThemeScript />
      <a className="skip-link" href="#dash-main">
        Skip to content
      </a>
      <div className="sr-only" role="status" aria-live="polite">
        {notice}
      </div>
      <div className="app">
        <aside
          className={`side${drawerOpen ? ' is-open' : ''}`}
          id="dash-side"
          ref={sideRef}
          aria-label="App navigation"
        >
          <Link className="brand" href="/" aria-label={`${appName} home`}>
            <BrandMark className="brand-mark" />
            <span className="brand-name">{appName}</span>
          </Link>
          <nav aria-label="Dashboard sections">
            <ul className="side-nav">
              <li>
                <a
                  href="#overview"
                  aria-current={activeSection === 'overview' ? 'page' : undefined}
                  onClick={() => {
                    setActiveSection('overview');
                    closeDrawer();
                  }}
                >
                  <GridIcon /> Overview
                </a>
              </li>
              <li>
                <a
                  href="#connection"
                  aria-current={activeSection === 'connection' ? 'page' : undefined}
                  onClick={() => {
                    setActiveSection('connection');
                    closeDrawer();
                  }}
                >
                  <PhoneIcon /> Connection
                </a>
              </li>
              <li>
                <a
                  href="#clients"
                  aria-current={activeSection === 'clients' ? 'page' : undefined}
                  onClick={() => {
                    setActiveSection('clients');
                    closeDrawer();
                  }}
                >
                  <CodeIcon /> Clients<span className="count">{clients.length}</span>
                </a>
              </li>
              <li>
                <a
                  href="#permissions"
                  aria-current={activeSection === 'permissions' ? 'page' : undefined}
                  onClick={() => {
                    setActiveSection('permissions');
                    closeDrawer();
                  }}
                >
                  <ShieldIcon /> Permissions
                </a>
              </li>
              <li>
                <a
                  href="#settings"
                  aria-current={activeSection === 'settings' ? 'page' : undefined}
                  onClick={() => {
                    setActiveSection('settings');
                    closeDrawer();
                  }}
                >
                  <SettingsIcon /> Settings
                </a>
              </li>
            </ul>
            <p className="side-label">Resources</p>
            <ul className="side-nav">
              <li>
                <Link prefetch={false} href="/docs" onClick={() => closeDrawer()}>
                  <DocsIcon /> Documentation
                </Link>
              </li>
              <li>
                <Link prefetch={false} href="/docs#tools" onClick={() => closeDrawer()}>
                  <WrenchIcon /> Tools reference
                </Link>
              </li>
              <li>
                <a href="https://github.com/reeyank/whatsapp-mcp" target="_blank" rel="noreferrer noopener" onClick={() => closeDrawer()}>
                  <GitHubIcon /> GitHub
                </a>
              </li>
            </ul>
          </nav>
          <div className="side-bottom">
            <div className="help-card">
              <b>Self-host instead?</b>Same tools on your own hardware. <Link prefetch={false} href="/docs#self-hosting">Read the guide</Link>
            </div>
          </div>
        </aside>
        {drawerOpen ? <div className="scrim" aria-hidden="true" onClick={() => closeDrawer(true)} /> : null}

        <div>
          <header className="topbar">
            <button
              ref={menuToggleRef}
              className="icon-btn menu-toggle"
              type="button"
              aria-label={drawerOpen ? 'Close navigation' : 'Open navigation'}
              aria-expanded={drawerOpen}
              aria-controls="dash-side"
              onClick={() => setDrawerOpen((value) => !value)}
            >
              <MenuIcon />
            </button>
            <span className="crumbs">{firstName}&apos;s workspace /</span>
            <h1>Overview</h1>
            <div className="right">
              <span className={topStatus.className} id="top-status">
                <span className={`dot${state === 'connected' ? ' dot-live' : ''}`} />
                <span>{topStatus.label}</span>
              </span>
              <ThemeToggle />
              <div className="acct" ref={acctRef}>
                <button
                  ref={acctBtnRef}
                  className="acct-btn"
                  id="acct-btn"
                  type="button"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-controls="acct-menu"
                  onClick={() => setMenuOpen((value) => !value)}
                >
                  <span className="avatar" aria-hidden="true">
                    {initials}
                  </span>
                  <span className="nm">{firstName}</span>
                  <span className="sr-only"> account menu</span>
                  <ChevronDownIcon />
                </button>
                <div
                  ref={menuRef}
                  className="menu"
                  id="acct-menu"
                  role="menu"
                  aria-labelledby="acct-btn"
                  hidden={!menuOpen}
                  onKeyDown={onMenuKeyDown}
                >
                  <div className="who" role="none">
                    <b>{name}</b>
                    <span>{me.user.email}</span>
                  </div>
                  <a
                    role="menuitem"
                    tabIndex={-1}
                    href="#settings"
                    onClick={() => {
                      setActiveSection('settings');
                      setMenuOpen(false);
                    }}
                  >
                    <UserIcon /> Account settings
                  </a>
                  <a
                    role="menuitem"
                    tabIndex={-1}
                    href="#clients"
                    onClick={() => {
                      setActiveSection('clients');
                      setMenuOpen(false);
                    }}
                  >
                    <LockIcon /> Authorized clients
                  </a>
                  <Link prefetch={false} role="menuitem" tabIndex={-1} href="/docs" onClick={() => setMenuOpen(false)}>
                    <DocsIcon /> Documentation
                  </Link>
                  <hr role="none" />
                  <button
                    role="menuitem"
                    tabIndex={-1}
                    type="button"
                    className="danger"
                    disabled={busy === 'signout'}
                    onClick={() => {
                      setMenuOpen(false);
                      void onSignOut();
                    }}
                  >
                    <LogoutIcon /> {busy === 'signout' ? 'Signing out…' : 'Sign out'}
                  </button>
                </div>
              </div>
            </div>
          </header>

          <main className="main" id="dash-main">
            <div className="welcome" id="overview">
              <div>
                <h2>
                  {greeting}, {firstName}
                </h2>
                <p id="welcome-sub">{welcomeSub}</p>
              </div>
            </div>

            {actionError ? (
              <div className="notice" role="alert">
                <WarningIcon />
                <span className="notice-text">{actionError}</span>
                <div className="notice-actions">
                  <button className="btn btn-secondary btn-sm" type="button" onClick={onDismissError}>
                    Dismiss
                  </button>
                </div>
              </div>
            ) : null}

            <div className="grid">
              <ConnectionPanel
                wa={wa}
                clientsCount={clients.length}
                busy={busy}
                onStartPairing={onStartPairing}
                onRefreshStatus={onRefreshStatus}
                onRequestUnlink={openUnlink}
              />
              <EndpointPanel mcpUrl={mcpUrl} appUrl={config?.appUrl || origin} />
              <StatsPanel wa={wa} clientsCount={clients.length} scopes={me.mcp.scopes} email={me.user.email} createdAt={me.user.createdAt} />
              <PermissionsPanel wa={wa} busy={busy} onSetSending={onSetSending} />
              <ClientsPanel clients={clients} busy={busy} onRequestRevoke={openRevoke} />
              <DangerPanel
                wa={wa}
                busy={busy}
                onRequestUnlink={openUnlink}
                onRequestDelete={openDelete}
                onSignOut={onSignOut}
              />
            </div>
          </main>
        </div>
      </div>

      <Dialog
        open={unlinkOpen}
        title="Unlink WhatsApp?"
        description="This ends the linked-device session and deletes all synced chats, messages, media, and saved credentials from this server. Sending is turned off. You can link again later."
        onClose={() => {
          if (busy !== 'logout') setUnlinkOpen(false);
        }}
        actions={
          <>
            <button className="btn btn-secondary" type="button" disabled={busy === 'logout'} onClick={() => setUnlinkOpen(false)}>
              Cancel
            </button>
            <button className="btn btn-danger" type="button" disabled={busy === 'logout'} onClick={() => void confirmUnlink()}>
              {busy === 'logout' ? 'Unlinking…' : 'Unlink and delete data'}
            </button>
          </>
        }
      >
        {unlinkError ? (
          <div className="dlg-error" role="alert">
            {unlinkError}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={deleteOpen}
        title="Delete your account?"
        description="This permanently unlinks WhatsApp, revokes every authorized client, and erases your account, synced messages, media, and settings. It cannot be undone."
        onClose={() => {
          if (busy !== 'delete') setDeleteOpen(false);
        }}
        actions={
          <>
            <button className="btn btn-secondary" type="button" disabled={busy === 'delete'} onClick={() => setDeleteOpen(false)}>
              Cancel
            </button>
            <button
              className="btn btn-danger"
              type="button"
              disabled={!deleteAck || busy === 'delete'}
              onClick={() => void confirmDelete()}
            >
              {busy === 'delete' ? 'Deleting…' : 'Delete account'}
            </button>
          </>
        }
      >
        <label className="check" htmlFor="delete-ack">
          <input
            id="delete-ack"
            type="checkbox"
            checked={deleteAck}
            disabled={busy === 'delete'}
            onChange={(event) => setDeleteAck(event.target.checked)}
          />
          <span>I understand this permanently deletes my account and all data.</span>
        </label>
        {deleteError ? (
          <div className="dlg-error" role="alert">
            {deleteError}
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={revokeTarget !== null}
        title={`Revoke ${revokeTarget ? clientLabel(revokeTarget) : 'client'}?`}
        description="This removes the client's grant immediately and stops its refresh access. Outstanding access tokens stop working within 15 minutes. You can authorize the client again later."
        onClose={() => {
          if (!revokeBusy) setRevokeTarget(null);
        }}
        actions={
          <>
            <button className="btn btn-secondary" type="button" disabled={revokeBusy} onClick={() => setRevokeTarget(null)}>
              Cancel
            </button>
            <button className="btn btn-danger" type="button" disabled={revokeBusy} onClick={() => void confirmRevoke()}>
              {revokeBusy ? 'Revoking…' : 'Revoke access'}
            </button>
          </>
        }
      >
        {revokeError ? (
          <div className="dlg-error" role="alert">
            {revokeError}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
