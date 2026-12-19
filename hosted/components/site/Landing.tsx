'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { copyText } from '../app/clipboard';
import { useSiteConfig } from './SiteConfigProvider';
import { DitheredSky } from './DitheredSky';
import { ThemeToggle } from './ThemeToggle';
import { buildClaudeConnectorUrl, CLAUDE_CONNECTOR_NAME } from '../../lib/claude-connector';
import { BrandMark, CheckIcon, CopyIcon, InfoIcon, MenuIcon, Ticks } from './Icons';
import s from './Landing.module.css';

function LinkIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M8.2 11.8a3.5 3.5 0 0 0 5 0l2.1-2.1a3.5 3.5 0 0 0-5-5l-1 1" strokeLinecap="round" />
      <path d="M11.8 8.2a3.5 3.5 0 0 0-5 0l-2.1 2.1a3.5 3.5 0 0 0 5 5l1-1" strokeLinecap="round" />
    </svg>
  );
}

function ExternalIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M5 11l6-6M6.5 5H11v4.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CopyButton({ text, label, compact = false }: { text: string; label: string; compact?: boolean }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  async function copy() {
    const ok = await copyText(text);
    setState(ok ? 'copied' : 'failed');
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 1800);
  }

  const visible = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy';
  const ariaLabel =
    state === 'copied' ? `${label} copied to clipboard` : state === 'failed' ? `Could not copy ${label}` : `Copy ${label} to clipboard`;
  const announcement = state === 'copied' ? 'Copied to clipboard' : state === 'failed' ? 'Copy failed' : '';

  return (
    <>
      <button
        type="button"
        className={compact ? s.copyIcon : s.copyBtn}
        onClick={() => void copy()}
        aria-label={ariaLabel}
        data-copied={state === 'copied' ? 'true' : 'false'}
        data-state={state}
      >
        {state === 'copied' ? <CheckIcon /> : <CopyIcon />}
        {!compact ? <span>{visible}</span> : null}
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {announcement}
      </span>
    </>
  );
}

function CommandBar({ title, code, prompt = true }: { title: string; code: string; prompt?: boolean }) {
  return (
    <div className={s.command}>
      {prompt ? (
        <span className={s.prompt} aria-hidden="true">
          $
        </span>
      ) : null}
      <div className={s.cmdScroll} tabIndex={0} role="region" aria-label={`Code: ${title}`}>
        <pre className={s.cmdPre}>
          <code>{code}</code>
        </pre>
      </div>
      <CopyButton text={code} label={title} />
    </div>
  );
}

const TABS = [
  { key: 'cx', label: 'Codex' },
  { key: 'cc', label: 'Claude Code' },
  { key: 'cl', label: 'Claude' },
  { key: 'oc', label: 'OpenCode' },
  { key: 'any', label: 'Other' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

const TAB_GLYPHS: Record<TabKey, string> = {
  cx: 'Cx',
  cc: 'CC',
  cl: 'Cl',
  oc: 'OC',
  any: '{}',
};

const FAQs: Array<{ q: string; open?: boolean; a: ReactNode }> = [
  {
    q: 'Does my phone need to stay online?',
    open: true,
    a: (
      <p>
        No. Like WhatsApp Web, a linked device keeps working while your phone is off. WhatsApp does unlink devices whose primary
        phone has been offline for about 14 days, so open WhatsApp on your phone now and then.
      </p>
    ),
  },
  {
    q: 'Can you read my messages?',
    a: (
      <>
        <p>
          The server has to decrypt and index your messages to search them, so technically yes. Data is isolated per account and used
          only to answer your tool calls; treat the host as able to read what it stores.
        </p>
        <p>
          If you need nobody else to have that ability, <Link href="/docs#self-hosting">self-host it</Link>.
        </p>
      </>
    ),
  },
  {
    q: 'Will my number get banned?',
    a: (
      <p>
        It can happen. This uses an unofficial protocol implementation, and WhatsApp acts against accounts that look automated.
        Reading is far lower risk than sending; bulk or unsolicited sending is the main trigger and is not allowed here. Don&apos;t
        link a number you can&apos;t afford to lose.
      </p>
    ),
  },
  {
    q: 'How much history can my assistant see?',
    a: (
      <p>
        Whatever WhatsApp syncs to a newly linked device (typically recent months of chats) plus everything that arrives while
        you&apos;re linked. Older media can expire on WhatsApp&apos;s servers and then can&apos;t be downloaded.
      </p>
    ),
  },
  {
    q: 'Which clients work?',
    a: (
      <p>
        Any client that supports remote MCP servers with OAuth: Claude Code, Claude (web, desktop, mobile), Codex, OpenCode, and
        others. <Link href="/docs#clients">Setup steps for each client</Link>
      </p>
    ),
  },
  {
    q: 'Can I use a WhatsApp Business account?',
    a: (
      <p>
        The WhatsApp Business app links the same way, but this is for personal-scale use. If you message customers, use Meta&apos;s
        official WhatsApp Business Platform instead.
      </p>
    ),
  },
  {
    q: 'Can I reset my password or verify my email?',
    a: (
      <p>
        Yes. Use Forgot password on the sign-in page to email a single-use reset link (valid for an hour) when the deployment has
        email configured; resetting signs out every session and connected client, so you&apos;ll re-authorize them. Email
        verification is optional for the operator: if it&apos;s required, click the emailed link before signing in. Without a mail
        server configured, those requests return a clean service-unavailable message.
      </p>
    ),
  },
  {
    q: 'How do I stop everything?',
    a: (
      <p>
        Dashboard → Unlink removes your linked-device session, message index, credentials, and stored media from the server, and turns
        sending off. Dashboard → Delete account erases your account, sign-in records, sessions, connected clients, and all stored
        WhatsApp data; it cannot be undone. You can also remove the device from your phone under Linked devices.
      </p>
    ),
  },
];

export function Landing() {
  const config = useSiteConfig();
  const { appName, mcpUrl, repoUrl, appUrl } = config;
  const discoveryBase = appUrl || mcpUrl.replace(/\/mcp$/, '');
  const claudeConnectorUrl = buildClaudeConnectorUrl(mcpUrl, { appUrl: config.appUrl });
  const [tab, setTab] = useState<TabKey>('cx');
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const tablistRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    const onResize = () => {
      if (window.innerWidth > 860) setMenuOpen(false);
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [menuOpen]);

  useEffect(() => {
    const list = tablistRef.current;
    const button = document.getElementById(`t-${tab}`);
    if (!list || !button) return;
    if (list.scrollWidth <= list.clientWidth) return;
    const target = button.offsetLeft - (list.clientWidth - button.offsetWidth) / 2;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    list.scrollTo({ left: Math.max(0, target), behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [tab]);

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = TABS[nextIndex]!;
    setTab(next.key);
    document.getElementById(`t-${next.key}`)?.focus();
  }

  const closeMenu = () => setMenuOpen(false);
  const year = new Date().getFullYear();

  return (
    <div className={s.page}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div id="live-region" className="sr-only" aria-live="polite" />

      <header className={s.header}>
        <div className={`container ${s.headerInner}`}>
          <Link className={s.brand} href="/" aria-label={`${appName} home`}>
            <BrandMark className={s.brandMark} />
            <span className={s.brandName}>{appName}</span>
          </Link>
          <nav className={s.headerNav} aria-label="Primary">
            <Link href="/docs">Docs</Link>
            <a href={repoUrl} target="_blank" rel="noreferrer noopener">
              GitHub
            </a>
          </nav>
          <div className={s.headerActions}>
            <button
              ref={menuButtonRef}
              className={s.menuBtn}
              type="button"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              aria-controls="mobile-menu"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MenuIcon />
            </button>
            <ThemeToggle className={s.themeBtn} />
            <Link className={`${s.headerLink} ${s.hideMobile}`} href="/sign-in">
              Sign in
            </Link>
            <Link className={s.headerCta} href="/sign-up">
              Get started
            </Link>
          </div>
        </div>
      </header>

      {menuOpen ? (
        <nav id="mobile-menu" className={s.mobileMenu} aria-label="Mobile navigation">
          <ul>
            <li>
              <Link href="/docs" onClick={closeMenu}>
                Docs
              </Link>
            </li>
            <li>
              <a href="#how" onClick={closeMenu}>
                How it works
              </a>
            </li>
            <li>
              <a href="#clients" onClick={closeMenu}>
                Clients &amp; tools
              </a>
            </li>
            <li>
              <a href="#security" onClick={closeMenu}>
                Security
              </a>
            </li>
            <li>
              <a href="#faq" onClick={closeMenu}>
                FAQ
              </a>
            </li>
            <li>
              <a href={repoUrl} target="_blank" rel="noreferrer noopener" onClick={closeMenu}>
                GitHub
              </a>
            </li>
          </ul>
          <div className={s.mobileButtons}>
            <Link className={`${s.btn} ${s.btnGhostLight}`} href="/sign-in" onClick={closeMenu}>
              Sign in
            </Link>
            <Link className={`${s.btn} ${s.btnWhite}`} href="/sign-up" onClick={closeMenu}>
              Get started
            </Link>
          </div>
        </nav>
      ) : null}

      <main id="main" tabIndex={-1}>
        <section className={s.hero} aria-labelledby="hero-title">
          <div className={s.backdrop} aria-hidden="true">
            <DitheredSky />
          </div>
          <div className={`container ${s.heroInner}`}>
            <div className={s.heroTop}>
              <div className={s.heroBrand}>
                <BrandMark className={s.heroMark} />
                <h1 id="hero-title">{appName}</h1>
              </div>
              <p className={s.tagline}>Connect your WhatsApp to Claude, Codex, and any MCP client.</p>
              <div className={s.urlPill}>
                <LinkIcon className={s.pillIcon} />
                <code className={s.pillUrl} title={mcpUrl}>
                  {mcpUrl}
                </code>
                <CopyButton text={mcpUrl} label="MCP URL" compact />
              </div>
            </div>

            <div className={s.card} data-theme="light">
              <div className={s.cardHead}>
                <h2>Connect your client</h2>
                <Link className={s.cardHeadLink} href="/docs#clients">
                  All clients
                </Link>
              </div>

              <div className={s.tabs} role="tablist" aria-label="MCP clients" ref={tablistRef}>
                {TABS.map((item, index) => (
                  <button
                    key={item.key}
                    id={`t-${item.key}`}
                    className={s.tab}
                    role="tab"
                    type="button"
                    aria-controls={`p-${item.key}`}
                    aria-selected={tab === item.key}
                    tabIndex={tab === item.key ? 0 : -1}
                    onClick={() => setTab(item.key)}
                    onKeyDown={(event) => onTabKeyDown(event, index)}
                  >
                    <span className={s.tabGlyph} aria-hidden="true">
                      {TAB_GLYPHS[item.key]}
                    </span>
                    {item.label}
                  </button>
                ))}
              </div>

              <div className={s.tabPanel} role="tabpanel" id="p-cx" aria-labelledby="t-cx" tabIndex={0} hidden={tab !== 'cx'}>
                <p className={s.panelLead}>Run these commands in your terminal, then sign in when prompted.</p>
                <CommandBar
                  title="Codex command"
                  code={`codex mcp add whatsapp --url ${mcpUrl}\ncodex mcp login whatsapp`}
                />
                <p className={s.hint}>
                  The CLI, IDE extension, and desktop app share <code>~/.codex/config.toml</code>. The login command depends on your
                  Codex version; if it isn&apos;t available, start a session and follow the sign-in prompt.
                </p>
              </div>

              <div className={s.tabPanel} role="tabpanel" id="p-cc" aria-labelledby="t-cc" tabIndex={0} hidden={tab !== 'cc'}>
                <p className={s.panelLead}>Run this command in your terminal, then verify it inside Claude Code.</p>
                <CommandBar
                  title="Claude Code command"
                  code={`claude mcp add --transport http --scope user whatsapp ${mcpUrl}`}
                />
                <p className={s.hint}>
                  Inside Claude Code, run <code>/mcp</code>, choose <b>whatsapp</b>, and select <b>Authenticate</b>. Your browser opens
                  the consent screen; approve, and the tools appear in the next prompt.
                </p>
              </div>

              <div className={s.tabPanel} role="tabpanel" id="p-cl" aria-labelledby="t-cl" tabIndex={0} hidden={tab !== 'cl'}>
                <p className={s.panelLead}>
                  Add {CLAUDE_CONNECTOR_NAME} to Claude with the connector name and URL prefilled, or set it up by hand.
                </p>
                {claudeConnectorUrl ? (
                  <div className={s.claudeAction}>
                    <a
                      className={`${s.btn} ${s.btnPrimary} ${s.btnAction}`}
                      href={claudeConnectorUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Add ${CLAUDE_CONNECTOR_NAME} to Claude (opens in a new tab)`}
                    >
                      Add to Claude
                      <ExternalIcon className={s.actionIcon} />
                    </a>
                    <span className={s.actionNote}>Opens Claude. Confirm Add/Connect, then sign in and authorize access.</span>
                  </div>
                ) : null}
                <p className={s.hint}>
                  To add it by hand, open <b>Settings → Connectors → Add custom connector</b>, name it <b>{CLAUDE_CONNECTOR_NAME}</b>,
                  and paste <code>{mcpUrl}</code>. Then connect, approve the scopes, and enable it per chat from the <b>+</b> menu.
                </p>
                <p className={s.hint}>
                  Cloud connectors run from Anthropic&apos;s servers, so the URL must be public HTTPS. Menu labels and plan limits vary
                  by Claude release.
                </p>
              </div>

              <div className={s.tabPanel} role="tabpanel" id="p-oc" aria-labelledby="t-oc" tabIndex={0} hidden={tab !== 'oc'}>
                <p className={s.panelLead}>Add this server to your OpenCode config.</p>
                <CommandBar
                  title="opencode.json config"
                  prompt={false}
                  code={`{\n  "$schema": "https://opencode.ai/config.json",\n  "mcp": {\n    "servers": { "whatsapp": { "type": "remote", "url": "${mcpUrl}" } }\n  }\n}`}
                />
                <p className={s.hint}>
                  Run <code>opencode mcp auth whatsapp</code> if your version provides it, or let OpenCode trigger OAuth on first
                  connect. Older releases nest servers directly under <code>mcp</code>.
                </p>
              </div>

              <div className={s.tabPanel} role="tabpanel" id="p-any" aria-labelledby="t-any" tabIndex={0} hidden={tab !== 'any'}>
                <p className={s.panelLead}>Any client that supports remote MCP servers with OAuth can use the endpoint directly.</p>
                <CommandBar
                  title="MCP endpoint and discovery URLs"
                  prompt={false}
                  code={`# Streamable HTTP endpoint\n${mcpUrl}\n# OAuth discovery (RFC 9728)\n${discoveryBase}/.well-known/oauth-protected-resource`}
                />
                <p className={s.hint}>
                  Supports Client ID Metadata Documents and dynamic client registration as a fallback. Stdio-only clients can use any
                  HTTP-to-stdio bridge.
                </p>
              </div>
            </div>

            <p className={s.heroCta}>
              New here? <Link href="/sign-up">Get started</Link> in about two minutes, or{' '}
              <Link href="/docs#quickstart">read the quickstart</Link>.
            </p>
          </div>
        </section>

        <section className={s.section} id="how" aria-labelledby="how-title">
          <div className={`container ${s.narrow}`}>
            <div className={s.sectionHead}>
              <h2 id="how-title">Linked in about two minutes.</h2>
              <p>We run the server and keep your WhatsApp session connected. You do three things, once.</p>
            </div>
            <ol className={s.howList}>
              <li className={s.howItem}>
                <span className={s.howNum} aria-hidden="true">
                  1
                </span>
                <h3>Create an account</h3>
                <p>
                  Sign up with email and password, or continue with GitHub or Google when the deployment enables them. If email
                  verification is required, click the link in your inbox before signing in.
                </p>
              </li>
              <li className={s.howItem}>
                <span className={s.howNum} aria-hidden="true">
                  2
                </span>
                <h3>Link WhatsApp</h3>
                <p>
                  On your phone, open Settings → Linked devices → Link a device and scan the code from the dashboard. Your phone stays
                  the primary device.
                </p>
              </li>
              <li className={s.howItem}>
                <span className={s.howNum} aria-hidden="true">
                  3
                </span>
                <h3>Connect your client and ask</h3>
                <p>
                  Paste the URL into Claude, Codex, OpenCode, or another MCP client and approve the consent screen. New messages are
                  indexed as they arrive, so answers stay current.
                </p>
              </li>
            </ol>
            <p className={s.selfHostNote}>
              Rather run it yourself? The server is public on GitHub and ships with Docker Compose.{' '}
              <a href={repoUrl} target="_blank" rel="noreferrer noopener">
                View the repository
              </a>{' '}
              or <Link href="/docs#self-hosting">read the self-hosting guide</Link>.
            </p>
          </div>
        </section>

        <hr className={s.rule} />

        <section className={s.section} id="clients" aria-label="Clients and tools">
          <div className={`container ${s.narrow}`}>
            <div className={s.split}>
              <div>
                <h2 id="clients-title">One URL. Every assistant you use.</h2>
                <p className={s.sectionLead}>
                  It&apos;s a standard remote MCP server over Streamable HTTP with OAuth. If your client supports MCP authorization,
                  it works.
                </p>
                <ul className={s.tickList}>
                  <li>
                    <Ticks />
                    <span>Claude Code, Claude, Codex, and OpenCode are ready out of the box.</span>
                  </li>
                  <li>
                    <Ticks />
                    <span>
                      <b>No secrets in config files.</b> Clients register themselves through Client ID Metadata Documents or dynamic
                      registration and get their own scoped OAuth tokens.
                    </span>
                  </li>
                  <li>
                    <Ticks />
                    <span>
                      <b>Per-client control.</b> Untick <code>whatsapp:send</code> at consent to keep a client read-only, and revoke
                      any client from the dashboard.
                    </span>
                  </li>
                </ul>
                <Link className={s.textLink} href="/docs#clients">
                  Setup steps for each client
                </Link>
              </div>
              <div id="tools">
                <h2 id="tools-title">Eleven tools, ready when you are.</h2>
                <p className={s.sectionLead}>
                  Read tools are always available. Send tools appear only after you turn sending on and grant{' '}
                  <code>whatsapp:send</code>.
                </p>
                <dl className={s.toolGroups}>
                  <div className={s.toolGroup}>
                    <dt>Find &amp; read</dt>
                    <dd>
                      <ul className={s.toolChips}>
                        <li>
                          <code>whatsapp_list_chats</code>
                        </li>
                        <li>
                          <code>whatsapp_search_contacts</code>
                        </li>
                        <li>
                          <code>whatsapp_search_messages</code>
                        </li>
                        <li>
                          <code>whatsapp_list_messages</code>
                        </li>
                        <li>
                          <code>whatsapp_get_message</code>
                        </li>
                        <li>
                          <code>whatsapp_download_media</code>
                        </li>
                      </ul>
                      <p>Search every chat, open a thread with context, and pull attachments inline.</p>
                    </dd>
                  </div>
                  <div className={s.toolGroup}>
                    <dt>Connection</dt>
                    <dd>
                      <ul className={s.toolChips}>
                        <li>
                          <code>whatsapp_get_status</code>
                        </li>
                        <li>
                          <code>whatsapp_start_pairing</code>
                        </li>
                        <li>
                          <code>whatsapp_logout</code>
                        </li>
                      </ul>
                      <p>Check the link, re-pair with a QR code or phone code, or unlink from your client.</p>
                    </dd>
                  </div>
                  <div className={s.toolGroup}>
                    <dt>
                      Send <span className={s.optIn}>off by default</span>
                    </dt>
                    <dd>
                      <ul className={s.toolChips}>
                        <li>
                          <code>whatsapp_send_text</code>
                        </li>
                        <li>
                          <code>whatsapp_send_media</code>
                        </li>
                      </ul>
                      <p>Send a message, reply to a specific message, or share photos and files. Clients still confirm each send.</p>
                    </dd>
                  </div>
                </dl>
                <Link className={s.textLink} href="/docs#tools">
                  Full tools reference
                </Link>
              </div>
            </div>
          </div>
        </section>

        <hr className={s.rule} />

        <section className={s.section} id="security" aria-labelledby="security-title">
          <div className={`container ${s.narrow}`}>
            <div className={s.sectionHead}>
              <h2 id="security-title">You decide what each AI can do. Then you can take it back.</h2>
              <p>
                Sign-in and client authorization run on{' '}
                <a href="https://www.better-auth.com" target="_blank" rel="noreferrer noopener">
                  Better Auth
                </a>{' '}
                with OAuth 2.1 and PKCE. Every client sees a consent screen listing exactly what it gets, and every grant shows up in
                your dashboard.
              </p>
            </div>
            <div className={s.callout}>
              <InfoIcon className={s.calloutIcon} />
              <p>
                <strong>The honest part.</strong> WhatsApp encrypts messages end to end to each linked device. On the hosted service,
                the linked device is our server, so it can read what it indexes for you. Data is isolated per account and used only for
                your tool calls. If that is not acceptable, <Link href="/docs#self-hosting">self-host it</Link>.
              </p>
            </div>
            <div className={s.securityList}>
              <article className={s.securityItem}>
                <h3>Read-only by default</h3>
                <p>
                  Sending is off for new accounts. Turn it on in the dashboard, then grant <code>whatsapp:send</code> per client.
                  Clients still confirm each send with you.
                </p>
              </article>
              <article className={s.securityItem}>
                <h3>Standard OAuth, not shared secrets</h3>
                <p>
                  Clients register themselves and receive short-lived access tokens with refresh tokens. Revoke any client from the
                  dashboard.
                </p>
              </article>
              <article className={s.securityItem}>
                <h3>One account, one sandbox</h3>
                <p>
                  Each account gets its own WhatsApp session, credential directory, SQLite message index, and socket. Every query is
                  scoped to the token&apos;s user; nothing is pooled.
                </p>
              </article>
              <article className={s.securityItem}>
                <h3>Unlink wipes your session</h3>
                <p>
                  Unlink removes your WhatsApp session, message index, credentials, and stored media from the server, and turns sending
                  back off. Delete account in the dashboard danger zone also erases your account and connected clients.
                </p>
              </article>
            </div>
          </div>
        </section>

        <hr className={s.rule} />

        <section className={s.section} id="faq" aria-labelledby="faq-title">
          <div className={`container ${s.narrow} ${s.faqGrid}`}>
            <div>
              <h2 id="faq-title">Questions people ask first.</h2>
              <p className={s.sectionLead}>
                More in the <Link href="/docs#faq">docs FAQ</Link>, or open an issue on{' '}
                <a href={`${repoUrl}/issues`} target="_blank" rel="noreferrer noopener">
                  GitHub
                </a>
                .
              </p>
            </div>
            <div className={s.faq}>
              {FAQs.map((item) => (
                <details key={item.q} open={item.open || undefined}>
                  <summary>
                    {item.q}
                    <span className={s.pm} aria-hidden="true" />
                  </summary>
                  <div className={s.ans}>{item.a}</div>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className={s.finalSection} aria-labelledby="final-title">
          <div className={`container ${s.narrow}`}>
            <div className={s.final}>
              <h2 id="final-title">Give your AI the context it&apos;s missing.</h2>
              <p>Two minutes to link. Read-only until you decide otherwise. Unlink whenever you want.</p>
              <div className={s.finalActions}>
                <Link className={`${s.btn} ${s.btnPrimary}`} href="/sign-up">
                  Get started
                </Link>
                <Link className={`${s.btn} ${s.btnSecondary}`} href="/docs">
                  Read the docs
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className={s.siteFooter}>
        <div className="container">
          <div className={s.footGrid}>
            <div>
              <Link className={s.brand} href="/">
                <BrandMark className={s.brandMark} />
                <span>{appName}</span>
              </Link>
              <p>A hosted MCP server that connects your WhatsApp to the AI tools you already use.</p>
            </div>
            <nav aria-labelledby="f-product">
              <h3 id="f-product">Product</h3>
              <ul>
                <li>
                  <a href="#clients">Clients</a>
                </li>
                <li>
                  <a href="#security">Security</a>
                </li>
                <li>
                  <Link href="/dashboard">Dashboard</Link>
                </li>
                <li>
                  <Link href="/sign-up">Get started</Link>
                </li>
              </ul>
            </nav>
            <nav aria-labelledby="f-dev">
              <h3 id="f-dev">Developers</h3>
              <ul>
                <li>
                  <Link href="/docs#quickstart">Quickstart</Link>
                </li>
                <li>
                  <Link href="/docs#tools">Tools reference</Link>
                </li>
                <li>
                  <Link href="/docs#self-hosting">Self-hosting</Link>
                </li>
                <li>
                  <a href={repoUrl} target="_blank" rel="noreferrer noopener">
                    GitHub
                  </a>
                </li>
              </ul>
            </nav>
            <nav aria-labelledby="f-legal">
              <h3 id="f-legal">Project</h3>
              <ul>
                <li>
                  <Link href="/docs#security-data">Privacy</Link>
                </li>
                <li>
                  <Link href="/docs#acceptable-use">Terms &amp; use</Link>
                </li>
                <li>
                  <Link href="/docs#limitations">Limits &amp; risks</Link>
                </li>
                <li>
                  <a href={`${repoUrl}/issues`} target="_blank" rel="noreferrer noopener">
                    Issues
                  </a>
                </li>
              </ul>
            </nav>
          </div>
          <div className={s.footBase}>
            <span>
              © {year} {appName}. Not affiliated with WhatsApp LLC or Meta Platforms. WhatsApp is a trademark of WhatsApp LLC.
            </span>
            <span className={s.statusNote}>Open source · Self-hostable</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
