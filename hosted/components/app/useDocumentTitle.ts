'use client';

import { useEffect } from 'react';

/** Sets the tab title after mount, reapplying once after Next's metadata boundary settles. */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = title;
    const timer = window.setTimeout(() => {
      if (document.title !== title) document.title = title;
    }, 200);
    return () => window.clearTimeout(timer);
  }, [title]);
}
