'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { BrandMark, MenuIcon, SearchIcon } from './Icons';
import { DocsContent } from './DocsContent';
import { ThemeToggle } from './ThemeToggle';
import { useSiteConfig } from './SiteConfigProvider';
import chrome from './SiteChrome.module.css';
import ui from './SiteUi.module.css';
import s from './Docs.module.css';

interface NavItem {
  id: string;
  label: string;
  tag?: 'send';
  children?: NavItem[];
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV: NavGroup[] = [
  {
    title: 'Get started',
    items: [
      { id: 'overview', label: 'Overview' },
      { id: 'quickstart', label: 'Quickstart' },
    ],
  },
  {
    title: 'Connect clients',
    items: [
      {
        id: 'clients',
        label: 'All clients',
        children: [
          { id: 'client-claude-code', label: 'Claude Code' },
          { id: 'client-claude', label: 'Claude & Claude Desktop' },
          { id: 'client-codex', label: 'Codex' },
          { id: 'client-opencode', label: 'OpenCode' },
          { id: 'client-capy', label: 'Capy' },
          { id: 'client-other', label: 'Other MCP clients' },
          { id: 'client-troubleshooting', label: 'Troubleshooting' },
        ],
      },
    ],
  },
  {
    title: 'Security',
    items: [
      {
        id: 'security',
        label: 'Authentication & security',
        children: [
          { id: 'security-oauth', label: 'OAuth & scopes' },
          { id: 'security-consent', label: 'Consent & revocation' },
          { id: 'security-isolation', label: 'Account isolation' },
          { id: 'security-permissions', label: 'Read-only & sending' },
          { id: 'security-data', label: 'Data & privacy' },
        ],
      },
    ],
  },
  {
    title: 'Reference',
    items: [
      {
        id: 'tools',
        label: 'Tools reference',
        children: [
          { id: 'tools-conventions', label: 'Conventions & errors' },
          { id: 'tool-get-status', label: 'get_status' },
          { id: 'tool-start-pairing', label: 'start_pairing' },
          { id: 'tool-logout', label: 'logout' },
          { id: 'tool-list-chats', label: 'list_chats' },
          { id: 'tool-search-contacts', label: 'search_contacts' },
          { id: 'tool-list-messages', label: 'list_messages' },
          { id: 'tool-search-messages', label: 'search_messages' },
          { id: 'tool-get-message', label: 'get_message' },
          { id: 'tool-send-text', label: 'send_text', tag: 'send' },
          { id: 'tool-send-media', label: 'send_media', tag: 'send' },
          { id: 'tool-download-media', label: 'download_media' },
        ],
      },
    ],
  },
  {
    title: 'Operate',
    items: [
      {
        id: 'self-hosting',
        label: 'Self-hosting',
        children: [
          { id: 'selfhost-single', label: 'Single-user server' },
          { id: 'selfhost-hosted', label: 'Multi-user stack' },
          { id: 'selfhost-https', label: 'Domain & HTTPS' },
          { id: 'selfhost-data', label: 'Volumes & backups' },
        ],
      },
      { id: 'limitations', label: 'Limitations' },
      { id: 'acceptable-use', label: 'Acceptable use' },
      { id: 'faq', label: 'FAQ' },
    ],
  },
];

const ALL_ITEMS: NavItem[] = NAV.flatMap((group) =>
  group.items.flatMap((item) => [item, ...(item.children ?? [])]),
);
const ALL_IDS = new Set(ALL_ITEMS.map((item) => item.id));

interface TocItem {
  id: string;
  text: string;
}

export function Docs() {
  const config = useSiteConfig();
  const { appName, appUrl, mcpUrl, repoUrl, repoLabel } = config;
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState<Record<string, boolean> | null>(null);
  const [noMatches, setNoMatches] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeId, setActiveId] = useState('overview');
  const [activeSectionId, setActiveSectionId] = useState('overview');
  const [toc, setToc] = useState<TocItem[]>([{ id: 'overview', text: 'Overview' }]);
  const articleRef = useRef<HTMLElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const desktopSearchRef = useRef<HTMLInputElement>(null);
  const mobileSearchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      setVisible(null);
      setNoMatches(false);
      return;
    }
    const map: Record<string, boolean> = {};
    let any = false;
    for (const item of ALL_ITEMS) {
      const target = document.getElementById(item.id);
      const hay = `${item.label} ${(target?.textContent ?? '').slice(0, 1500)}`.toLowerCase();
      const hit = hay.includes(q);
      map[item.id] = hit;
      if (hit) any = true;
    }
    for (const group of NAV) {
      for (const item of group.items) {
        if (item.children?.some((child) => map[child.id])) map[item.id] = true;
      }
    }
    setVisible(map);
    setNoMatches(!any);
  }, [query, appName, mcpUrl]);

  useEffect(() => {
    if (!drawerOpen) return;
    const frame = window.requestAnimationFrame(() => mobileSearchRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [drawerOpen]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 960px)');
    const onChange = () => {
      if (!media.matches) setDrawerOpen(false);
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const closeDrawer = useCallback((returnFocus = false) => {
    setDrawerOpen(false);
    if (returnFocus) menuButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = !!target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      const metaK = event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey);
      const slash = event.key === '/' && !typing;
      if (metaK || slash) {
        event.preventDefault();
        if (window.innerWidth <= 960) setDrawerOpen(true);
        else desktopSearchRef.current?.focus();
        return;
      }
      if (event.key === 'Escape' && drawerOpen) {
        closeDrawer(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen, closeDrawer]);

  useEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    const targets = Array.from(
      article.querySelectorAll<HTMLElement>(
        '[data-doc-section], h2[id]:not([data-section-title]), h3[id], [data-toc-card][id]',
      ),
    );
    let currentSectionId: string | null = null;
    let frame = 0;

    const buildToc = (section: HTMLElement) => {
      const heading = section.querySelector<HTMLElement>('h1, h2');
      const items: TocItem[] = [{ id: section.id, text: heading?.textContent?.replace(/^#\s*/, '').trim() || section.id }];
      section
        .querySelectorAll<HTMLElement>('h2[id]:not([data-section-title]), h3[id], [data-toc-card][id]')
        .forEach((el) => {
          if (items.some((item) => item.id === el.id)) return;
          const label = el.hasAttribute('data-toc-card')
            ? el.getAttribute('data-toc-label') || el.id
            : el.textContent?.replace(/^#\s*/, '').trim() || el.id;
          items.push({ id: el.id, text: label });
        });
      setToc(items);
    };

    const compute = () => {
      frame = 0;
      const y = window.scrollY + 120;
      let active: HTMLElement | null = targets[0] ?? null;
      for (const target of targets) {
        const top = target.getBoundingClientRect().top + window.scrollY;
        if (top <= y) active = target;
      }
      if (!active) return;
      const id = active.id;
      if (!id) return;
      const section = active.closest<HTMLElement>('[data-doc-section]');
      const sectionId = section?.id ?? id;
      setActiveId((prev) => (prev === id ? prev : id));
      setActiveSectionId((prev) => (prev === sectionId ? prev : sectionId));
      if (section && sectionId !== currentSectionId) {
        currentSectionId = sectionId;
        buildToc(section);
      }
    };

    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(compute);
    };

    compute();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, []);

  function onNavClick() {
    if (window.innerWidth <= 960) setDrawerOpen(false);
  }

  function firstVisibleId(q: string): string | null {
    const needle = q.trim().toLowerCase();
    if (!needle) return NAV[0]?.items[0]?.id ?? null;
    const candidates: NavItem[] = [];
    for (const group of NAV) {
      for (const item of group.items) {
        const selfShown = !visible || !!visible[item.id];
        const childShown = item.children?.some((child) => !visible || !!visible[child.id]) ?? false;
        if (selfShown || childShown) candidates.push(item);
        for (const child of item.children ?? []) {
          if (!visible || visible[child.id]) candidates.push(child);
        }
      }
    }
    const labelMatch =
      candidates.find((item) => item.label.toLowerCase() === needle) ??
      candidates.find((item) => item.label.toLowerCase().startsWith(needle)) ??
      candidates.find((item) => item.label.toLowerCase().includes(needle));
    return (labelMatch ?? candidates[0])?.id ?? null;
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') {
      event.preventDefault();
      const target = firstVisibleId(query);
      if (target) {
        window.location.hash = target;
        if (window.innerWidth <= 960) setDrawerOpen(false);
      }
    } else if (event.key === 'Escape') {
      setQuery('');
    }
  }

  const activeIsNavItem = ALL_IDS.has(activeId);
  const isSideActive = (id: string) => activeId === id || (!activeIsNavItem && activeSectionId === id);
  const tocHasActive = toc.some((item) => item.id === activeId);
  const activeTocId = tocHasActive ? activeId : activeSectionId;

  return (
    <div className={s.page}>
      <a className="skip-link" href="#doc-main">
        Skip to content
      </a>
      <div id="live-region" className="sr-only" aria-live="polite" />

      <header className={`${chrome.nav} ${chrome.navSolid}`}>
        <div className={`container ${chrome.docsInner}`}>
          <button
            ref={menuButtonRef}
            className={`${chrome.iconBtn} ${s.docsMenu}`}
            type="button"
            aria-label={drawerOpen ? 'Close navigation' : 'Open navigation'}
            aria-expanded={drawerOpen}
            aria-controls="sidebar"
            onClick={() => setDrawerOpen((open) => !open)}
          >
            <MenuIcon />
          </button>
          <Link className={chrome.brand} href="/" aria-label={`${appName} home`}>
            <BrandMark className={chrome.brandMark} />
            <span className={chrome.hideXs}>{appName}</span>
          </Link>
          <span className={`${s.brandSep} ${chrome.hideXs}`} aria-hidden="true">
            /
          </span>
          <span className={s.docsLabel}>Docs</span>
          <div className={s.search} role="search">
            <label className="sr-only" htmlFor="doc-search">
              Search documentation
            </label>
            <SearchIcon className={s.searchIcon} />
            <input
              ref={desktopSearchRef}
              id="doc-search"
              className={s.searchInput}
              type="search"
              placeholder="Search docs"
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onSearchKeyDown}
              aria-controls="sidebar"
            />
            <span className={s.keys} aria-hidden="true">
              <kbd>⌘</kbd>
              <kbd>K</kbd>
            </span>
          </div>
          <div className={chrome.navActions}>
            <a
              className={`${chrome.btn} ${chrome.btnGhost} ${chrome.btnSm} ${chrome.hideSm}`}
              href={repoUrl}
              target="_blank"
              rel="noreferrer noopener"
            >
              GitHub
            </a>
            <ThemeToggle className={chrome.iconBtn} />
            <Link className={`${chrome.btn} ${chrome.btnPrimary} ${chrome.btnSm}`} href="/dashboard">
              Dashboard
            </Link>
          </div>
        </div>
      </header>

      <div className={s.docsShell}>
        <nav id="sidebar" className={`${s.sidebar} ${drawerOpen ? s.sidebarOpen : ''}`} aria-label="Documentation">
          <div className={`${s.search} ${s.searchM}`} role="search">
            <label className="sr-only" htmlFor="doc-search-m">
              Search documentation
            </label>
            <SearchIcon className={s.searchIcon} />
            <input
              ref={mobileSearchRef}
              id="doc-search-m"
              className={s.searchInput}
              type="search"
              placeholder="Search docs"
              autoComplete="off"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onSearchKeyDown}
            />
          </div>
          {NAV.map((group) => {
            const groupVisible =
              !visible ||
              group.items.some(
                (item) => visible[item.id] || item.children?.some((child) => visible[child.id]) || !visible,
              );
            return (
              <div key={group.title} className={s.sideGroup} hidden={!groupVisible}>
                <h2>{group.title}</h2>
                <ul>
                  {group.items.map((item) => {
                    const selfVisible = !visible || !!visible[item.id];
                    const childVisible = item.children?.some((child) => !visible || !!visible[child.id]) ?? false;
                    return (
                      <li key={item.id} hidden={!(selfVisible || childVisible)}>
                        <a
                          href={`#${item.id}`}
                          className={isSideActive(item.id) ? s.sideActive : undefined}
                          aria-current={isSideActive(item.id) ? 'location' : undefined}
                          onClick={onNavClick}
                        >
                          {item.label}
                          {item.tag === 'send' ? (
                            <span className={`${ui.tag} ${ui.tagSend} ${s.sideTag}`}>send</span>
                          ) : null}
                        </a>
                        {item.children ? (
                          <ul>
                            {item.children.map((child) => {
                              const childShown = !visible || !!visible[child.id];
                              return (
                                <li key={child.id} hidden={!childShown}>
                                  <a
                                    href={`#${child.id}`}
                                    className={isSideActive(child.id) ? s.sideActive : undefined}
                                    aria-current={isSideActive(child.id) ? 'location' : undefined}
                                    onClick={onNavClick}
                                  >
                                    {child.label}
                                    {child.tag === 'send' ? (
                                      <span className={`${ui.tag} ${ui.tagSend} ${s.sideTag}`}>send</span>
                                    ) : null}
                                  </a>
                                </li>
                              );
                            })}
                          </ul>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          <p className={`${s.sideEmpty} ${noMatches ? s.sideEmptyShow : ''}`} role="status">
            No pages match. Try &ldquo;oauth&rdquo;, &ldquo;qr&rdquo;, or &ldquo;send&rdquo;.
          </p>
          <div className={s.sideFoot}>
            Stuck? Open an issue on{' '}
            <a href={`${repoUrl}/issues`} target="_blank" rel="noreferrer noopener">
              GitHub
            </a>
            .
          </div>
        </nav>
        <div
          className={`${s.scrim} ${drawerOpen ? s.scrimOpen : ''}`}
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
        />

        <main className={s.content} id="doc-main" tabIndex={-1}>
          <article className={s.prose} ref={articleRef} id="doc-article">
            <DocsContent
              appName={appName}
              appUrl={appUrl}
              mcpUrl={mcpUrl}
              repoUrl={repoUrl}
              repoLabel={repoLabel}
            />
          </article>
        </main>

        <aside className={s.toc} aria-label="On this page">
          <h2>On this page</h2>
          <ul className={s.tocList}>
            {toc.map((item) => {
              const active = item.id === activeTocId;
              return (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    className={active ? s.tocActive : undefined}
                    aria-current={active ? 'location' : undefined}
                    onClick={onNavClick}
                  >
                    {item.text}
                  </a>
                </li>
              );
            })}
          </ul>
          <div className={s.tocActions}>
            <a href={repoUrl} target="_blank" rel="noreferrer noopener">
              Edit on GitHub ↗
            </a>
            <Link href="/">Back to home</Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
