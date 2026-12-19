'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { useSiteConfig } from './SiteConfigProvider';
import { CodeBlock } from './CodeBlock';
import { ThemeToggle } from './ThemeToggle';
import { buildClaudeConnectorUrl, CLAUDE_CONNECTOR_NAME } from '../../lib/claude-connector';
import {
  BrandMark,
  CheckCircleIcon,
  EyeIcon,
  GitHubIcon,
  GridIcon,
  InfoIcon,
  KeyIcon,
  LockIcon,
  MenuIcon,
  PhoneIcon,
  Ticks,
  TrashIcon,
  WarningIcon,
} from './Icons';
import chrome from './SiteChrome.module.css';
import ui from './SiteUi.module.css';
import s from './Landing.module.css';

const delay = (ms: number) => ({ '--d': ms }) as CSSProperties;

function MailGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <rect x="1.5" y="3.5" width="13" height="9" rx="1.5" />
      <path d="M2 4.5l6 4.5 6-4.5" />
    </svg>
  );
}

function FakeQr({ seed = 7 }: { seed?: number }) {
  const n = 29;
  let s = seed;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  const cells: ReactNode[] = [];
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x < n; x += 1) {
      const inFinder = (x < 8 && y < 8) || (x > n - 9 && y < 8) || (x < 8 && y > n - 9);
      if (inFinder) continue;
      if (rnd() > 0.52) cells.push(<rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />);
    }
  }
  const finder = (key: string, x: number, y: number) => (
    <g key={key}>
      <rect x={x + 0.5} y={y + 0.5} width="6" height="6" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1" />
      <rect x={x + 2} y={y + 2} width="3" height="3" rx="0.7" fill="currentColor" />
    </g>
  );
  return (
    <svg viewBox="-2 -2 33 33" aria-hidden="true" fill="currentColor">
      {cells}
      {finder('tl', 0, 0)}
      {finder('tr', n - 7, 0)}
      {finder('bl', 0, n - 7)}
    </svg>
  );
}

const TABS = [
  { key: 'cc', label: 'Claude Code' },
  { key: 'cl', label: 'Claude' },
  { key: 'cx', label: 'Codex' },
  { key: 'oc', label: 'OpenCode' },
  { key: 'cy', label: 'Capy' },
  { key: 'any', label: 'Other' },
] as const;
type TabKey = (typeof TABS)[number]['key'];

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
          only to answer your tool calls. Stored message data is not encrypted at rest by the app, so treat the host as able to read
          what it stores.
        </p>
        <p>If you need nobody else to have that ability, self-host it.</p>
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
        Any client that supports remote MCP servers with OAuth: Claude Code, Claude (web, desktop, mobile), Codex, OpenCode, Capy,
        and others. <Link href="/docs#clients">Setup steps for each client</Link>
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
        Yes. Use Forgot password on the sign-in page to email a single-use reset link (valid for an hour) when the deployment has SMTP
        configured; resetting signs out every session and connected client, so you&apos;ll re-authorize them. Email verification is
        optional for the operator: if it&apos;s required, click the emailed link before signing in. Without a mail server configured,
        those requests return a clean service-unavailable message.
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
  const { appName, mcpUrl, repoUrl, repoLabel } = config;
  const discoveryBase = config.appUrl || mcpUrl.replace(/\/mcp$/, '');
  const claudeConnectorUrl = buildClaudeConnectorUrl(mcpUrl, { appUrl: config.appUrl });
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [isRead, setIsRead] = useState(false);
  const [tab, setTab] = useState<TabKey>('cc');
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setIsRead(true);
      return;
    }
    const timer = window.setTimeout(() => setIsRead(true), 6400);
    return () => window.clearTimeout(timer);
  }, []);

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

      <header className={`${chrome.nav} ${scrolled ? chrome.navScrolled : ''}`}>
        <div className={`container ${chrome.navInner}`}>
          <Link className={chrome.brand} href="/" aria-label={`${appName} home`}>
            <BrandMark className={chrome.brandMark} />
            <span>{appName}</span>
          </Link>
          <nav aria-label="Primary" className={chrome.navNav}>
            <ul className={chrome.navLinks}>
              <li>
                <Link href="/docs">Docs</Link>
              </li>
              <li>
                <a href="#tools">Tools</a>
              </li>
              <li>
                <a href="#security">Security</a>
              </li>
              <li>
                <a href="#faq">FAQ</a>
              </li>
              <li>
                <a href={repoUrl} target="_blank" rel="noreferrer noopener">
                  GitHub
                </a>
              </li>
            </ul>
          </nav>
          <div className={chrome.navActions}>
            <ThemeToggle className={chrome.iconBtn} />
            <Link className={`${chrome.btn} ${chrome.btnGhost} ${chrome.hideSm}`} href="/sign-in">
              Sign in
            </Link>
            <Link className={`${chrome.btn} ${chrome.btnPrimary} ${chrome.btnSm} ${chrome.hideSm}`} href="/sign-up">
              Get started
            </Link>
            <button
              ref={menuButtonRef}
              className={`${chrome.iconBtn} ${chrome.navMenuBtn}`}
              type="button"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              aria-controls="mobile-menu"
              onClick={() => setMenuOpen((open) => !open)}
            >
              <MenuIcon />
            </button>
          </div>
        </div>
      </header>

      <div id="mobile-menu" className={`${chrome.mobileMenu} ${menuOpen ? chrome.mobileMenuOpen : ''}`}>
        <ul>
          <li>
            <Link href="/docs" onClick={closeMenu}>
              Docs
            </Link>
          </li>
          <li>
            <a href="#tools" onClick={closeMenu}>
              Tools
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
              GitHub <span aria-hidden="true">↗</span>
            </a>
          </li>
        </ul>
        <div className={chrome.mobileButtons}>
          <Link className={`${chrome.btn} ${chrome.btnSecondary}`} href="/sign-in" onClick={closeMenu}>
            Sign in
          </Link>
          <Link className={`${chrome.btn} ${chrome.btnPrimary}`} href="/sign-up" onClick={closeMenu}>
            Get started
          </Link>
        </div>
      </div>

      <main id="main" tabIndex={-1}>
        {/* Hero */}
        <section className={s.hero} aria-labelledby="hero-title">
          <div className={`container ${s.heroGrid}`}>
            <div className={s.heroCopy}>
              <a className={s.announce} href="#open-source">
                <span className={s.announceTag}>Open source</span>
                <span>Self-host it with Docker Compose</span>
              </a>
              <p className={ui.eyebrow}>
                <Ticks /> Hosted MCP server for WhatsApp
              </p>
              <h1 id="hero-title" className={s.heroTitle}>
                Connect your WhatsApp to{' '}
                <span className={s.hl}>
                  any&nbsp;AI.
                  <Ticks className={s.hlTicks} />
                </span>
              </h1>
              <p className={s.lede}>
                Sign in, scan one QR code, paste one URL. Claude, Codex, OpenCode, Capy, and any other MCP client can then search
                your chats, pull up the context you need, and reply for you — but only if you turn sending on.
              </p>
              <div className={s.ctaRow}>
                <Link className={`${chrome.btn} ${chrome.btnPrimary} ${chrome.btnLg}`} href="/sign-up">
                  Get started
                </Link>
                <Link className={`${chrome.btn} ${chrome.btnSecondary} ${chrome.btnLg}`} href="/docs#quickstart">
                  Read the quickstart
                </Link>
                {claudeConnectorUrl ? (
                  <a
                    className={`${chrome.btn} ${chrome.btnSecondary} ${chrome.btnLg}`}
                    href={claudeConnectorUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Add ${CLAUDE_CONNECTOR_NAME} to Claude (opens in a new tab)`}
                  >
                    Add to Claude
                  </a>
                ) : null}
              </div>
              {claudeConnectorUrl ? (
                <p className={s.ctaNote}>
                  Add to Claude opens Claude with the connector name and URL prefilled. You still confirm and authorize access.
                </p>
              ) : null}
              <ul className={s.trust} aria-label="Highlights">
                <li>
                  <Ticks /> OAuth sign-in, no tokens to paste
                </li>
                <li>
                  <Ticks /> Read-only until you say so
                </li>
                <li>
                  <Ticks /> Unlink in one click
                </li>
              </ul>
            </div>

            <div
              className={s.heroVisual}
              role="img"
              aria-label="Example: an AI assistant searches WhatsApp messages, reads a conversation, asks for approval, and sends a short reply"
            >
              <div className={`${s.console} ${isRead ? s.isRead : ''}`} aria-hidden="true">
                <div className={s.consoleHead}>
                  <span className={s.lights}>
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className={s.consoleTitle}>claude — ~/weekend</span>
                  <span className={s.headPill}>
                    <i className={s.headDot} />
                    whatsapp
                  </span>
                </div>
                <div className={s.consoleBody}>
                  <div className={`${s.ln} ${s.cUser}`} style={delay(150)}>
                    <b>›</b>What did the climbing crew decide for Saturday?
                  </div>
                  <div className={`${s.ln} ${s.cCall} ${s.gap}`} style={delay(700)}>
                    <span className={s.b}>⏺</span>
                    <span className={s.fn}>whatsapp_search_messages</span>
                    <span className={s.arg}>
                      (query: <span className={s.str}>&quot;saturday&quot;</span>, chat:{' '}
                      <span className={s.str}>&quot;Climbing crew&quot;</span>)
                    </span>
                  </div>
                  <div className={`${s.ln} ${s.cRes}`} style={delay(1100)}>
                    ⎿ 6 results · newest 2h ago
                  </div>
                  <div className={`${s.ln} ${s.cCall}`} style={delay(1500)}>
                    <span className={s.b}>⏺</span>
                    <span className={s.fn}>whatsapp_get_message</span>
                    <span className={s.arg}>(context: 5 before, 5 after)</span>
                  </div>
                  <div className={`${s.ln} ${s.cRes}`} style={delay(1850)}>
                    ⎿ 11 messages
                  </div>
                  <div className={`${s.ln} ${s.cAns} ${s.gap}`} style={delay(2400)}>
                    Meet <strong>7:30 at the Bishop lot</strong>. Priya is driving and Sam brings the stove. Jonas still hasn&apos;t
                    confirmed the 70&nbsp;m rope.
                  </div>
                  <div className={`${s.ln} ${s.cUser} ${s.gap}`} style={delay(3300)}>
                    <b>›</b>Ask Jonas. Keep it short.
                  </div>
                  <div className={`${s.ln} ${s.cCall} ${s.gap}`} style={delay(3900)}>
                    <span className={s.b}>⏺</span>
                    <span className={s.fn}>whatsapp_send_text</span>
                    <span className={s.arg}>
                      (to: <span className={s.str}>&quot;Jonas&quot;</span>, text:{' '}
                      <span className={s.str}>&quot;Still good to bring the 70m rope Saturday?&quot;</span>)
                    </span>
                  </div>
                  <div className={s.ln} style={delay(4400)}>
                    <span className={s.cApprove}>
                      Allow this tool call? <kbd>Y</kbd> approved by you
                    </span>
                  </div>
                  <div className={`${s.ln} ${s.cRes}`} style={delay(4900)}>
                    ⎿{' '}
                    <span className={s.sent}>
                      Sent <Ticks className={s.sentTicks} /> <span className={s.readLabel}>Read</span>
                    </span>
                  </div>
                  <div className={`${s.ln} ${s.cUser} ${s.gap}`} style={delay(5400)}>
                    <b>›</b>
                    <span className={s.caret} />
                  </div>
                </div>
              </div>

              <div className={`${s.float} ${s.scopeCard}`} aria-hidden="true">
                <span className={s.k}>
                  <KeyIcon />
                </span>
                <span>
                  <b>Claude Code authorized</b>
                  <span>whatsapp:read · whatsapp:send</span>
                </span>
              </div>

              <div className={`${s.float} ${s.deviceCard}`} aria-hidden="true">
                <div className={s.row}>
                  <span className={s.phone}>
                    <PhoneIcon />
                  </span>
                  <div>
                    <h3>Linked device</h3>
                    <p>Pixel 9 · linked 3 days ago</p>
                  </div>
                  <span className={`${ui.pill} ${ui.pillOk}`} style={{ marginLeft: 'auto' }}>
                    <span className={`${ui.dot} ${ui.dotLive}`} />
                    Live
                  </span>
                </div>
                <dl>
                  <div>
                    <dt>Chats</dt>
                    <dd>212</dd>
                  </div>
                  <div>
                    <dt>Messages</dt>
                    <dd>18,430</dd>
                  </div>
                  <div>
                    <dt>Tools</dt>
                    <dd>11</dd>
                  </div>
                  <div>
                    <dt>Mode</dt>
                    <dd className={s.ro}>Read + send</dd>
                  </div>
                </dl>
              </div>
            </div>
          </div>

          <div className={`container ${s.clientsStrip}`}>
            <p className={ui.label}>Works with MCP clients that support remote OAuth</p>
            <ul className={s.clientRow}>
              <li>
                <span className={s.glyph}>CC</span>Claude Code
              </li>
              <li>
                <span className={s.glyph}>Cl</span>Claude
              </li>
              <li>
                <span className={s.glyph}>Cx</span>Codex
              </li>
              <li>
                <span className={s.glyph}>OC</span>OpenCode
              </li>
              <li>
                <span className={s.glyph}>Cy</span>Capy
              </li>
              <li className={s.any}>
                <span className={s.glyph}>{'{ }'}</span>Any MCP client
              </li>
            </ul>
          </div>
        </section>

        <hr className={s.rule} />

        {/* Problem / solution */}
        <section className={s.section} aria-labelledby="gap-title">
          <div className="container">
            <div className={s.sectionHead}>
              <p className={ui.eyebrow}>The gap</p>
              <h2 id="gap-title">Your life runs on WhatsApp. Your AI has never seen it.</h2>
              <p className={s.sub}>
                Plans, addresses, promises, and files land in WhatsApp and stay there. Assistants that can read your code, mail, and
                calendar still go blind at your most-used app.
              </p>
            </div>
            <div className={s.gapGrid}>
              <article className={s.gapCard}>
                <p className={s.before}>Scrolling 600 unread group messages to find the one address.</p>
                <p className={s.after}>
                  <Ticks />
                  <span>Ask for it. Full-text search across every chat, with the surrounding messages for context.</span>
                </p>
                <p className={s.eg}>What&apos;s the address Sam sent for Friday dinner?</p>
              </article>
              <article className={s.gapCard}>
                <p className={s.before}>Copy-pasting screenshots of a thread into a chatbot.</p>
                <p className={s.after}>
                  <Ticks />
                  <span>Your assistant reads the thread itself, including photos and documents you point it at.</span>
                </p>
                <p className={s.eg}>Summarize what the landlord agreed to about the lease.</p>
              </article>
              <article className={s.gapCard}>
                <p className={s.before}>Remembering to reply three days later.</p>
                <p className={s.after}>
                  <Ticks />
                  <span>Draft and send from the tool you are already in, with your client asking before each send.</span>
                </p>
                <p className={s.eg}>Tell Mom I land at 6:40 and send her the boarding pass.</p>
              </article>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section className={`${s.section} ${s.padTop0}`} id="how" aria-labelledby="how-title">
          <div className="container">
            <div className={s.sectionHead}>
              <p className={ui.eyebrow}>How it works</p>
              <h2 id="how-title">Linked in about two minutes.</h2>
              <p className={s.sub}>
                We run the server, keep your session alive, and index your history. You do four things, once.
              </p>
            </div>
            <ol className={s.steps}>
              <li className={s.step}>
                <div className={s.stepN}>
                  <b>1</b>
                  <span>~20 s</span>
                </div>
                <div className={s.stepVis} aria-hidden="true">
                  <div className={s.miniStack}>
                    <span className={s.miniBtn}>
                      <MailGlyph />
                      Email &amp; password
                    </span>
                    <span className={s.miniBtn}>
                      <GitHubIcon />
                      GitHub or Google (if enabled)
                    </span>
                  </div>
                </div>
                <div>
                  <h3>Create an account</h3>
                  <p>
                    Sign up with email and password, or continue with GitHub or Google when the deployment enables them. If the operator
                    requires email verification, click the link in your inbox before signing in. Better Auth handles sessions; we
                    never see a password you reuse elsewhere.
                  </p>
                </div>
              </li>
              <li className={s.step}>
                <div className={s.stepN}>
                  <b>2</b>
                  <span>~30 s</span>
                </div>
                <div className={s.stepVis} aria-hidden="true">
                  <span className={s.qrWrap}>
                    <FakeQr seed={11} />
                  </span>
                </div>
                <div>
                  <h3>Link WhatsApp</h3>
                  <p>
                    On your phone: Settings → Linked devices → Link a device, then scan. Your phone stays the primary device.
                  </p>
                </div>
              </li>
              <li className={s.step}>
                <div className={s.stepN}>
                  <b>3</b>
                  <span>~40 s</span>
                </div>
                <div className={s.stepVis} aria-hidden="true">
                  <div className={s.miniUrl}>
                    <span>{mcpUrl}</span>
                    <i>Copy</i>
                  </div>
                </div>
                <div>
                  <h3>Add it to your client</h3>
                  <p>
                    Paste one URL into Claude, Codex, OpenCode, or Capy. Your browser opens, you approve the scopes, done.
                  </p>
                </div>
              </li>
              <li className={s.step}>
                <div className={s.stepN}>
                  <b>4</b>
                  <span>forever</span>
                </div>
                <div className={s.stepVis} aria-hidden="true">
                  <div className={s.miniChat}>
                    <span className={`${s.bubble} ${s.me}`}>Who hasn&apos;t RSVP&apos;d?</span>
                    <span className={s.bubble}>
                      Ana and Theo. Nudge them?
                      <span className={s.meta}>
                        09:41 <Ticks />
                      </span>
                    </span>
                  </div>
                </div>
                <div>
                  <h3>Just ask</h3>
                  <p>
                    Your assistant picks the right tool. New messages are indexed as they arrive, so answers stay current.
                  </p>
                </div>
              </li>
            </ol>
          </div>
        </section>

        <hr className={s.rule} />

        {/* Tools */}
        <section className={s.section} id="tools" aria-labelledby="tools-title">
          <div className="container">
            <div className={s.sectionHead}>
              <p className={ui.eyebrow}>Tools</p>
              <h2 id="tools-title">Eleven tools, each one something you would actually ask for.</h2>
              <p className={s.sub}>
                Read tools are always available. Send tools only exist for a client after you turn sending on and grant the{' '}
                <code>whatsapp:send</code> scope. <Link href="/docs#tools">Full tools reference</Link>
              </p>
            </div>

            <div className={s.toolGroups}>
              <div>
                <div className={s.toolGroupHead}>
                  <h3>Find &amp; read</h3>
                  <p>Search everything, open anything, with context.</p>
                </div>
                <div className={s.toolGrid}>
                  {[
                    {
                      fn: 'whatsapp_list_chats',
                      title: "See what's active",
                      body: 'Chats ordered by recent activity (pinned first), filterable by name, kind, unread, or archived.',
                      quote: 'Which groups have unread messages since this morning?',
                    },
                    {
                      fn: 'whatsapp_search_contacts',
                      title: 'Find the right person',
                      body: 'Resolve someone by saved name, profile name, or any part of their number.',
                      quote: 'Text the Priya from work, not my cousin.',
                    },
                    {
                      fn: 'whatsapp_search_messages',
                      title: 'Search every chat at once',
                      body: 'Full-text search with phrases and prefixes, filtered by chat, sender, date, or media.',
                      quote: 'Find the wifi password someone sent in March.',
                    },
                    {
                      fn: 'whatsapp_list_messages',
                      title: 'Catch up on a thread',
                      body: 'Page through one chat newest-first, between any two dates.',
                      quote: 'Summarize the family group from this week.',
                    },
                    {
                      fn: 'whatsapp_get_message',
                      title: 'Get the full story',
                      body: 'One message with what came before and after, plus the message it quoted.',
                      quote: 'What was Dan replying to when he said "fine"?',
                    },
                    {
                      fn: 'whatsapp_download_media',
                      title: 'Open photos & files',
                      body: 'Fetch an attachment inline so your assistant can look at the image or read the document.',
                      quote: 'Pull the totals out of the receipt photo Alex sent.',
                    },
                  ].map((tool) => (
                    <article key={tool.fn} className={s.tool}>
                      <div className={s.toolTop}>
                        <code className={s.toolFn}>{tool.fn}</code>
                        <span className={`${ui.tag} ${ui.tagRead}`}>read</span>
                      </div>
                      <h4>{tool.title}</h4>
                      <p>{tool.body}</p>
                      <q>{tool.quote}</q>
                    </article>
                  ))}
                </div>
              </div>

              <div>
                <div className={s.toolGroupHead}>
                  <h3>Send</h3>
                  <p>Off until you enable it. Your client still asks before each call.</p>
                </div>
                <div className={s.toolGrid}>
                  <article className={s.tool}>
                    <div className={s.toolTop}>
                      <code className={s.toolFn}>whatsapp_send_text</code>
                      <span className={`${ui.tag} ${ui.tagSend}`}>send</span>
                    </div>
                    <h4>Reply without switching apps</h4>
                    <p>Send a message, or quote a specific one as a reply.</p>
                    <q>Reply to Sam&apos;s last message: &quot;Booked, see you at 8.&quot;</q>
                  </article>
                  <article className={s.tool}>
                    <div className={s.toolTop}>
                      <code className={s.toolFn}>whatsapp_send_media</code>
                      <span className={`${ui.tag} ${ui.tagSend}`}>send</span>
                    </div>
                    <h4>Share files &amp; photos</h4>
                    <p>Images, video, voice notes, documents, or stickers, with an optional caption.</p>
                    <q>Send the itinerary PDF to the trip group.</q>
                  </article>
                  <article className={`${s.tool} ${s.note}`}>
                    <div className={s.toolTop}>
                      <code className={s.toolFn}>dashboard → permissions</code>
                      <span className={ui.tag}>off by default</span>
                    </div>
                    <h4>Sending is opt-in</h4>
                    <p>Until you flip this, send tools are not even listed to your clients.</p>
                    <div className={s.noteRow} aria-hidden="true">
                      <span>Allow sending</span>
                      <span className={s.switchVisual}>
                        <span className={s.switchTrack} />
                        <span className={s.switchThumb} />
                      </span>
                    </div>
                  </article>
                </div>
              </div>

              <div>
                <div className={s.toolGroupHead}>
                  <h3>Connection</h3>
                  <p>
                    Check and control the link itself. Pairing and unlink are available to any client you authorize with{' '}
                    <code>whatsapp:read</code>; there is no separate admin scope.
                  </p>
                </div>
                <div className={s.toolGrid}>
                  <article className={s.tool}>
                    <div className={s.toolTop}>
                      <code className={s.toolFn}>whatsapp_get_status</code>
                      <span className={`${ui.tag} ${ui.tagRead}`}>read</span>
                    </div>
                    <h4>Know it&apos;s working</h4>
                    <p>Connected, linking, or signed out, and which account is linked.</p>
                    <q>Is my WhatsApp still connected?</q>
                  </article>
                  <article className={s.tool}>
                    <div className={s.toolTop}>
                      <code className={s.toolFn}>whatsapp_start_pairing</code>
                      <span className={ui.tag}>whatsapp:read</span>
                    </div>
                    <h4>Re-link from your client</h4>
                    <p>Get a fresh QR code or an 8-character phone code without opening the dashboard.</p>
                    <q>Give me a code to re-link WhatsApp.</q>
                  </article>
                  <article className={s.tool}>
                    <div className={s.toolTop}>
                      <code className={s.toolFn}>whatsapp_logout</code>
                      <span className={ui.tag}>whatsapp:read</span>
                    </div>
                    <h4>Pull the plug</h4>
                    <p>Unlink the device and delete your stored session data. Requires explicit confirmation.</p>
                    <q>Unlink WhatsApp from this server.</q>
                  </article>
                </div>
              </div>
            </div>
          </div>
        </section>

        <hr className={s.rule} />

        {/* Clients */}
        <section className={s.section} id="clients" aria-labelledby="clients-title">
          <div className={`container ${s.clientsGrid}`}>
            <div>
              <p className={ui.eyebrow}>Clients</p>
              <h2 id="clients-title" className={s.h2}>
                One URL. Every assistant you use.
              </h2>
              <p className={s.mutedP}>
                It&apos;s a standard remote MCP server over Streamable HTTP with OAuth. If your client supports MCP authorization,
                it works.
              </p>
              <ul className={s.clientPoints}>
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
                    <b>Per-client control.</b> Untick <code>whatsapp:send</code> at consent to keep a client read-only, and revoke any
                    client from the dashboard.
                  </span>
                </li>
                <li>
                  <Ticks />
                  <span>
                    <b>Same tools everywhere.</b> All eleven tools share one schema across clients; send tools appear only when you
                    enable sending and grant <code>whatsapp:send</code>.
                  </span>
                </li>
              </ul>
            </div>
            <div className={s.clientPanel}>
              <div className={s.tabs} role="tablist" aria-label="MCP clients">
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
                    {item.label}
                  </button>
                ))}
              </div>

              <div
                className={s.tabPanel}
                role="tabpanel"
                id="p-cc"
                aria-labelledby="t-cc"
                tabIndex={0}
                hidden={tab !== 'cc'}
              >
                <CodeBlock
                  title="terminal"
                  code={`claude mcp add --transport http --scope user whatsapp ${mcpUrl}\n# then, inside Claude Code: /mcp → whatsapp → Authenticate`}
                />
                <p className={s.stepsNote}>
                  Your browser opens the consent screen. Approve, and the tools appear in the next prompt.
                </p>
              </div>

              <div
                className={s.tabPanel}
                role="tabpanel"
                id="p-cl"
                aria-labelledby="t-cl"
                tabIndex={0}
                hidden={tab !== 'cl'}
              >
                {claudeConnectorUrl ? (
                  <div className={s.claudeCta}>
                    <a
                      className={`${chrome.btn} ${chrome.btnPrimary}`}
                      href={claudeConnectorUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Add ${CLAUDE_CONNECTOR_NAME} to Claude (opens in a new tab)`}
                    >
                      Add to Claude
                    </a>
                    <p className={s.stepsNote}>
                      Opens Claude with <b>{CLAUDE_CONNECTOR_NAME}</b> and the URL prefilled. Confirm <b>Add</b>/<b>Connect</b>, then
                      sign in and authorize access.
                    </p>
                  </div>
                ) : null}
                <ol className={`${s.uiSteps} ${s.codePanel}`}>
                  <li>
                    <span>1</span>
                    <span>
                      Settings → <b>Connectors</b> → <b>Add custom connector</b>
                    </span>
                  </li>
                  <li>
                    <span>2</span>
                    <span>
                      Name <b>{CLAUDE_CONNECTOR_NAME}</b>, URL <b>{mcpUrl}</b>
                    </span>
                  </li>
                  <li>
                    <span>3</span>
                    <span>
                      <b>Connect</b>, sign in, approve scopes
                    </span>
                  </li>
                  <li>
                    <span>4</span>
                    <span>
                      Enable it per chat from the <b>+</b> menu
                    </span>
                  </li>
                </ol>
                <p className={s.stepsNote}>
                  Cloud connectors run from Anthropic&apos;s servers, so the URL must be public HTTPS. Menu labels and plan limits
                  vary by Claude release.
                </p>
              </div>

              <div
                className={s.tabPanel}
                role="tabpanel"
                id="p-cx"
                aria-labelledby="t-cx"
                tabIndex={0}
                hidden={tab !== 'cx'}
              >
                <CodeBlock title="terminal" code={`codex mcp add whatsapp --url ${mcpUrl}\ncodex mcp login whatsapp`} />
                <p className={s.stepsNote}>
                  The CLI, IDE extension, and desktop app share <code>~/.codex/config.toml</code>. The login command depends on your
                  Codex version; if it isn&apos;t available, start a session and follow the sign-in prompt.
                </p>
              </div>

              <div
                className={s.tabPanel}
                role="tabpanel"
                id="p-oc"
                aria-labelledby="t-oc"
                tabIndex={0}
                hidden={tab !== 'oc'}
              >
                <CodeBlock
                  title="opencode.json"
                  code={`{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "whatsapp": {
        "type": "remote",
        "url": "${mcpUrl}"
      }
    }
  }
}`}
                />
                <p className={s.stepsNote}>
                  Run <code>opencode mcp auth whatsapp</code> if your version provides it, or let OpenCode trigger OAuth on first
                  connect. Older releases nest servers directly under <code>mcp</code>.
                </p>
              </div>

              <div
                className={s.tabPanel}
                role="tabpanel"
                id="p-cy"
                aria-labelledby="t-cy"
                tabIndex={0}
                hidden={tab !== 'cy'}
              >
                <ol className={`${s.uiSteps} ${s.codePanel}`}>
                  <li>
                    <span>1</span>
                    <span>
                      <b>Add MCP server</b> → Streamable HTTP
                    </span>
                  </li>
                  <li>
                    <span>2</span>
                    <span>
                      Key <b>whatsapp</b>, URL <b>{mcpUrl}</b>
                    </span>
                  </li>
                  <li>
                    <span>3</span>
                    <span>
                      Authentication <b>OAuth</b>, owner <b>Only you</b>
                    </span>
                  </li>
                  <li>
                    <span>4</span>
                    <span>
                      <b>Connect</b>, approve, then <b>Test</b>
                    </span>
                  </li>
                </ol>
                <p className={s.stepsNote}>
                  Works on cloud and device threads, because the server is public. Keep the owner personal: an organization server
                  would share your WhatsApp access.
                </p>
              </div>

              <div
                className={s.tabPanel}
                role="tabpanel"
                id="p-any"
                aria-labelledby="t-any"
                tabIndex={0}
                hidden={tab !== 'any'}
              >
                <CodeBlock
                  title="any MCP client"
                  code={`# Streamable HTTP endpoint\n${mcpUrl}\n# OAuth discovery (RFC 9728)\n${discoveryBase}/.well-known/oauth-protected-resource`}
                />
                <p className={s.stepsNote}>
                  Supports Client ID Metadata Documents and dynamic client registration as a fallback. Stdio-only clients can use any
                  HTTP-to-stdio bridge.
                </p>
              </div>
            </div>
          </div>
        </section>

        <hr className={s.rule} />

        {/* Security */}
        <section className={s.section} id="security" aria-labelledby="sec-title">
          <div className="container">
            <div className={s.secGrid}>
              <div>
                <p className={ui.eyebrow}>Security</p>
                <h2 id="sec-title" className={s.h2}>
                  You decide what each AI can do. Then you can take it back.
                </h2>
                <p className={s.mutedP}>
                  Sign-in and client authorization run on{' '}
                  <a className={s.linkText} href="https://www.better-auth.com" target="_blank" rel="noreferrer noopener">
                    Better Auth
                  </a>{' '}
                  with OAuth 2.1 and PKCE. Every client sees a consent screen listing exactly what it gets, and every grant shows up
                  in your dashboard.
                </p>
                <div className={`${ui.callout} ${s.e2e}`}>
                  <InfoIcon />
                  <p>
                    <strong>The honest part about encryption.</strong> WhatsApp encrypts messages end to end up to each linked
                    device. On the hosted service, the linked device is our server, so it can read what it indexes for you. Data is
                    isolated per account and used only for your tool calls. If that is not acceptable,{' '}
                    <a href="#open-source">self-host it</a>.
                  </p>
                </div>
              </div>
              <div>
                <div className={s.consent} role="group" aria-label="Example consent screen">
                  <div className={s.consentHead} aria-hidden="true">
                    <span className={s.appChip}>C</span>
                    <span className={s.linkDots}>
                      <i />
                      <i />
                      <i />
                    </span>
                    <BrandMark className={s.consentBrand} />
                  </div>
                  <h3>
                    <b>Claude Code</b> wants access to your WhatsApp
                  </h3>
                  <p className={s.who}>Signed in as you · redirect to localhost</p>
                  <ul className={s.scopes}>
                    <li>
                      <span>
                        Read chats, contacts &amp; messages
                        <small>whatsapp:read</small>
                      </span>
                      <span className={`${ui.pill} ${ui.pillOk}`}>
                        <span className={ui.dot} />
                        Granted
                      </span>
                    </li>
                    <li>
                      <span>
                        Send messages &amp; media
                        <small>whatsapp:send · sending is on</small>
                      </span>
                      <span className={s.mockSwitch} aria-hidden="true">
                        <span className={s.switchTrack} />
                        <span className={s.switchThumb} />
                      </span>
                    </li>
                  </ul>
                  <div className={s.acts} aria-hidden="true">
                    <span className={`${chrome.btn} ${chrome.btnSecondary}`}>Deny</span>
                    <span className={`${chrome.btn} ${chrome.btnPrimary}`}>Allow</span>
                  </div>
                  <p className={s.fine}>You can revoke this any time from Dashboard → Clients.</p>
                </div>
              </div>
            </div>

            <div className={s.bento}>
              <article className={s.card}>
                <div className={s.ico}>
                  <LockIcon />
                </div>
                <h3>Standard OAuth, not shared secrets</h3>
                <p>
                  Clients register themselves through Client ID Metadata Documents or dynamic registration and receive short-lived
                  access tokens with refresh tokens. Revoke any client from the dashboard.
                </p>
              </article>
              <article className={s.card}>
                <div className={s.ico}>
                  <GridIcon />
                </div>
                <h3>One account, one sandbox</h3>
                <p>
                  Each account gets its own WhatsApp session, credential directory, SQLite message index, and socket. Every query is
                  scoped to the token&apos;s user; nothing is pooled.
                </p>
              </article>
              <article className={s.card}>
                <div className={s.ico}>
                  <EyeIcon />
                </div>
                <h3>Read-only by default</h3>
                <p>
                  Sending is off for new accounts. Turn it on in the dashboard, then grant <code>whatsapp:send</code> per client.
                  Clients still confirm each send with you.
                </p>
              </article>
              <article className={s.card}>
                <div className={s.ico}>
                  <TrashIcon />
                </div>
                <h3>Unlink wipes your session</h3>
                <p>
                  Unlink removes your WhatsApp session, message index, credentials, and stored media from the server, and turns
                  sending back off. Delete account in the dashboard danger zone also erases your account and connected clients.
                </p>
              </article>
            </div>
          </div>
        </section>

        <hr className={s.rule} />

        {/* Open source */}
        <section className={s.section} id="open-source" aria-labelledby="oss-title">
          <div className={`container ${s.oss}`}>
            <div>
              <p className={ui.eyebrow}>Open source</p>
              <h2 id="oss-title" className={s.h2}>
                Rather run it yourself? Go ahead.
              </h2>
              <p className={s.mutedP}>
                The server is public on GitHub. Run it on a Mac mini, a home server, or a VPS, and your messages never leave hardware
                you control.
              </p>
              <ul className={s.ossList}>
                <li>
                  <Ticks />
                  <span>Single container with Docker Compose, health check included</span>
                </li>
                <li>
                  <Ticks />
                  <span>Same 11 tools, plus a stdio bridge for local-only clients</span>
                </li>
                <li>
                  <Ticks />
                  <span>SQLite full-text search, media kept on your volume</span>
                </li>
              </ul>
              <div className={`${s.ctaRow} ${s.ctaRowTight}`}>
                <a className={`${chrome.btn} ${chrome.btnSecondary}`} href={repoUrl} target="_blank" rel="noreferrer noopener">
                  <GitHubIcon />
                  <span>{repoLabel}</span>
                </a>
                <Link className={`${chrome.btn} ${chrome.btnGhost}`} href="/docs#self-hosting">
                  Read the self-hosting guide
                </Link>
              </div>
            </div>
            <CodeBlock
              title="terminal"
              code={`git clone ${repoUrl}\ncd whatsapp-mcp && cp .env.example .env\n# set WHATSAPP_MCP_TOKEN in .env: openssl rand -hex 32\ndocker compose up -d --build\npnpm install --frozen-lockfile && pnpm pair\n# scan the QR, then point your client at\n# http://127.0.0.1:8787/mcp`}
            />
          </div>
        </section>

        {/* Honest warning */}
        <section className={s.honestSection} aria-labelledby="honest-title">
          <div className="container">
            <div className={s.honest}>
              <div>
                <p className={`${ui.eyebrow} ${s.honestEyebrow}`}>
                  <WarningIcon /> Read before you link
                </p>
                <h2 id="honest-title">This is unofficial. Use it like a person, not a bot.</h2>
                <p>
                  <span>{appName}</span> connects as a linked device using{' '}
                  <a href="https://github.com/WhiskeySockets/Baileys" target="_blank" rel="noreferrer noopener">
                    Baileys
                  </a>
                  , an open-source implementation of the WhatsApp Web protocol. It is not the WhatsApp Business API and is not
                  affiliated with or endorsed by WhatsApp or Meta.
                </p>
                <p>
                  WhatsApp can restrict or ban numbers that automate their account, especially for bulk or unsolicited messages.
                  Personal, conversational use is the lowest risk, but it is never zero. We can&apos;t promise delivery, uptime on
                  WhatsApp&apos;s side, or that your number won&apos;t be flagged.
                </p>
              </div>
              <div className={s.useCols}>
                <div className={`${s.useCol} ${s.ok}`}>
                  <h3>Fine</h3>
                  <ul>
                    <li>Searching and summarizing your own chats</li>
                    <li>Replying to people who messaged you</li>
                    <li>Sending a file to a friend or your own group</li>
                    <li>Reminders and drafts you approve</li>
                  </ul>
                </div>
                <div className={`${s.useCol} ${s.no}`}>
                  <h3>Not allowed</h3>
                  <ul>
                    <li>Bulk, marketing, or cold messages</li>
                    <li>Messaging people who didn&apos;t opt in</li>
                    <li>Scraping groups or other people&apos;s data</li>
                    <li>Running a business line or bot on it</li>
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section className={s.section} id="faq" aria-labelledby="faq-title">
          <div className={`container ${s.faqGrid}`}>
            <div>
              <p className={ui.eyebrow}>FAQ</p>
              <h2 id="faq-title" className={s.h2}>
                Questions people ask first.
              </h2>
              <p className={s.mutedP}>
                More in the <Link className={s.linkText} href="/docs#faq">docs FAQ</Link>, or open an issue on{' '}
                <a className={s.linkText} href={`${repoUrl}/issues`} target="_blank" rel="noreferrer noopener">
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

        {/* Final CTA */}
        <section aria-labelledby="final-title">
          <div className="container">
            <div className={s.final}>
              <div className={s.tickRail} aria-hidden="true">
                <Ticks tone="sent" />
                <Ticks />
                <Ticks tone="read" />
              </div>
              <h2 id="final-title">Give your AI the context it&apos;s missing.</h2>
              <p>Two minutes to link. Read-only until you decide otherwise. Unlink whenever you want.</p>
              <div className={s.ctaRow}>
                <Link className={`${chrome.btn} ${chrome.btnPrimary} ${chrome.btnLg}`} href="/sign-up">
                  Get started
                </Link>
                <Link className={`${chrome.btn} ${chrome.btnSecondary} ${chrome.btnLg}`} href="/docs">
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
              <Link className={chrome.brand} href="/">
                <BrandMark className={chrome.brandMark} />
                <span>{appName}</span>
              </Link>
              <p>A hosted MCP server that connects your WhatsApp to the AI tools you already use.</p>
            </div>
            <nav aria-labelledby="f-product">
              <h3 id="f-product">Product</h3>
              <ul>
                <li>
                  <a href="#tools">Tools</a>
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
                    GitHub ↗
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
                    Issues ↗
                  </a>
                </li>
              </ul>
            </nav>
          </div>
          <div className={s.footBase}>
            <span>
              © {year} {appName}. Not affiliated with WhatsApp LLC or Meta Platforms. WhatsApp is a trademark of WhatsApp LLC.
            </span>
            <span className={s.statusDot}>
              <i aria-hidden="true" />
              Open source · Self-hostable
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
