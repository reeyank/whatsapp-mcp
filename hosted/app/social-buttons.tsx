'use client';

import { useEffect, useState } from 'react';
import { authClient, errorMessage, fetchPublicConfig, followRedirect } from '../lib/auth-client';

const LABELS = { github: 'Continue with GitHub', google: 'Continue with Google' } as const;

export function SocialButtons({ onError }: { onError: (message: string) => void }) {
  const [providers, setProviders] = useState<Array<'github' | 'google'>>([]);
  useEffect(() => {
    fetchPublicConfig().then((c) => setProviders(c.socialProviders), () => {});
  }, []);
  if (providers.length === 0) return null;
  return (
    <>
      <div className="divider">or</div>
      <div className="stack">
        {providers.map((provider) => (
          <button
            key={provider}
            type="button"
            className="secondary"
            onClick={async () => {
              const { data, error } = await authClient.signIn.social({ provider, callbackURL: '/dashboard' });
              if (error) onError(errorMessage(error));
              else followRedirect(data);
            }}
          >
            {LABELS[provider]}
          </button>
        ))}
      </div>
    </>
  );
}
