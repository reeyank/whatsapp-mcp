import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { SiteConfigProvider } from '../components/site/SiteConfigProvider';
import { buildSiteConfig, normalizeOrigin } from '../lib/site-config';
import './globals.css';

export const dynamic = 'force-dynamic';

async function runtimeSite() {
  const requestHeaders = await headers();
  let appUrl = normalizeOrigin(process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL);
  if (!appUrl) {
    const host = requestHeaders.get('x-forwarded-host') || requestHeaders.get('host') || '';
    const proto =
      requestHeaders.get('x-forwarded-proto') ||
      (host.startsWith('localhost') || host.startsWith('127.') || host.startsWith('[::1]') ? 'http' : 'https');
    if (host) appUrl = normalizeOrigin(`${proto}://${host}`);
  }
  const appName = process.env.APP_NAME || process.env.NEXT_PUBLIC_APP_NAME || 'WhatsApp MCP';
  return buildSiteConfig({ appName, appUrl });
}

export async function generateMetadata(): Promise<Metadata> {
  const site = await runtimeSite();
  const title = `${site.appName} — Connect your WhatsApp to any AI`;
  const description =
    'A hosted MCP server for your WhatsApp. Sign in, link your account by QR, and use it from Claude, Codex, OpenCode, Capy, and any MCP client.';
  return {
    metadataBase: new URL(site.appUrl || 'http://127.0.0.1:3000'),
    title: {
      default: title,
      template: `%s — ${site.appName}`,
    },
    description,
    applicationName: site.appName,
    icons: {
      icon: [{ url: '/favicon.svg', type: 'image/svg+xml' }],
      shortcut: ['/favicon.svg'],
    },
    openGraph: {
      type: 'website',
      siteName: site.appName,
      title,
      description,
      images: [{ url: '/og.png', width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: ['/og.png'],
    },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#0c1014' },
    { media: '(prefers-color-scheme: light)', color: '#f4f6f7' },
  ],
};

const themeScript = `(function(){try{var t=localStorage.getItem("wamcp-theme");if(t!=="light"&&t!=="dark")t="dark";document.documentElement.setAttribute("data-theme",t);}catch(e){document.documentElement.setAttribute("data-theme","dark");}})();`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const initial = await runtimeSite();
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <SiteConfigProvider initial={initial}>{children}</SiteConfigProvider>
      </body>
    </html>
  );
}
