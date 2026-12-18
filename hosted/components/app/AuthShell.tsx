'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { ConfigProvider, usePublicConfig } from './config';
import { BrandMark, Ticks } from './icons';
import { ThemeScript, ThemeToggle } from './theme';
import { useDocumentTitle } from './useDocumentTitle';

interface AuthShellProps {
  pageTitle: string;
  variant?: 'form' | 'consent';
  topLinks?: ReactNode;
  children: ReactNode;
}

export function AuthShell(props: AuthShellProps) {
  return (
    <ConfigProvider>
      <AuthShellInner {...props} />
    </ConfigProvider>
  );
}

function AuthShellInner({ pageTitle, variant = 'form', topLinks, children }: AuthShellProps) {
  const config = usePublicConfig();
  const appName = config?.appName || 'WhatsApp MCP';

  useDocumentTitle(`${pageTitle} — ${appName}`);

  return (
    <div className="wa-root wa-auth">
      <ThemeScript />
      <a className="skip-link" href="#wa-main">
        Skip to content
      </a>
      <div className={`auth${variant === 'consent' ? ' consent-mode' : ''}`}>
        {variant === 'form' ? (
          <aside className="aside" aria-label="About">
            <Link className="brand" href="/" aria-label={`${appName} home`}>
              <BrandMark className="brand-mark" />
              <span className="brand-name">{appName}</span>
            </Link>
            <div>
              <h2>
                Connect your WhatsApp to <span>any AI.</span>
              </h2>
              <ul className="points">
                <li>
                  <Ticks aria-hidden="true" />
                  <span>Link once by QR. Your phone stays the primary device.</span>
                </li>
                <li>
                  <Ticks aria-hidden="true" />
                  <span>Works in Claude, Codex, OpenCode, Capy, and any MCP client.</span>
                </li>
                <li>
                  <Ticks aria-hidden="true" />
                  <span>Read-only until you turn sending on.</span>
                </li>
              </ul>
            </div>
            <div className="thread" aria-hidden="true">
              <span className="msg me">Find the wifi password from the Airbnb host.</span>
              <span className="msg">
                It&apos;s <code>Lisbon-2026!</code>, from Ana on Mar 3.
                <span className="t">
                  21:04 <Ticks />
                </span>
              </span>
            </div>
            <p className="fine">
              Unofficial; not affiliated with WhatsApp or Meta. <Link prefetch={false} href="/docs#limitations">Read the limitations</Link>.
            </p>
          </aside>
        ) : null}
        <div className="panel-wrap">
          <header className="auth-top">
            <Link className="brand" href="/" aria-label={`${appName} home`}>
              <BrandMark className="brand-mark" />
              <span className="brand-name">{appName}</span>
            </Link>
            <div className="right">
              {topLinks}
              <ThemeToggle />
            </div>
          </header>
          <main className="center" id="wa-main">
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
