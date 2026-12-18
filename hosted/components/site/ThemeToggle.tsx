'use client';

import { useEffect, useState } from 'react';
import { MoonIcon, SunIcon } from './Icons';

export function ThemeToggle({ className }: { className?: string }) {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  useEffect(() => {
    const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    setTheme(current);
  }, []);

  function toggle() {
    const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('wamcp-theme', next);
    } catch {
      /* storage can be unavailable in private modes */
    }
    setTheme(next);
    const live = document.getElementById('live-region');
    if (live) live.textContent = `Switched to ${next} theme`;
  }

  const label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  return (
    <button
      type="button"
      className={['theme-toggle', className].filter(Boolean).join(' ')}
      onClick={toggle}
      aria-label={label}
      aria-pressed={theme === 'light'}
      title={label}
    >
      <MoonIcon className="i-moon" />
      <SunIcon className="i-sun" />
    </button>
  );
}
