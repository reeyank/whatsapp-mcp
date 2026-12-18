'use client';

import { useEffect, useLayoutEffect, useState } from 'react';
import { MoonIcon, SunIcon } from './icons';

const STORAGE_KEY = 'wamcp-theme';

const INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("wamcp-theme");if(t!=="light"&&t!=="dark"){t=window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"}document.documentElement.setAttribute("data-theme",t)}catch(e){document.documentElement.setAttribute("data-theme","dark")}})();`;

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

function resolveTheme(): 'dark' | 'light' {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORAGE_KEY);
  } catch {
    saved = null;
  }
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyTheme(theme: 'dark' | 'light') {
  document.documentElement.setAttribute('data-theme', theme);
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // localStorage may be unavailable (private mode); the attribute still applies.
  }
}

/** Applies the saved (or system) theme before first paint, including on client-rendered pages. */
export function ThemeScript() {
  useIsoLayoutEffect(() => {
    const current = document.documentElement.getAttribute('data-theme');
    if (current !== 'light' && current !== 'dark') {
      const theme = resolveTheme();
      document.documentElement.setAttribute('data-theme', theme);
    }
  }, []);
  return <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: INIT_SCRIPT }} />;
}

/** Dark/light theme toggle that persists to localStorage under the same key as the prototypes. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  useEffect(() => {
    setTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
  }, []);

  function toggle() {
    const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    applyTheme(next);
    setTheme(next);
  }

  return (
    <button
      type="button"
      className="icon-btn theme-toggle"
      aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      aria-pressed={theme === 'light'}
      onClick={toggle}
    >
      <MoonIcon />
      <SunIcon />
    </button>
  );
}
