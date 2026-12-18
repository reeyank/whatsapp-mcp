'use client';

import { useState } from 'react';
import { authClient, followRedirect } from '../../lib/auth-client';
import { authErrorMessage } from './errors';
import { usePublicConfig } from './config';
import { GitHubIcon, GoogleIcon } from './icons';

const LABELS = { github: 'GitHub', google: 'Google' } as const;

export function SocialButtons({ onError, disabled }: { onError: (message: string) => void; disabled?: boolean }) {
  const config = usePublicConfig();
  const [busy, setBusy] = useState<'github' | 'google' | null>(null);
  const providers = config?.socialProviders ?? [];
  if (providers.length === 0) return null;

  async function signIn(provider: 'github' | 'google') {
    if (busy || disabled) return;
    setBusy(provider);
    onError('');
    try {
      const { data, error } = await authClient.signIn.social({ provider, callbackURL: '/dashboard' });
      if (error) {
        onError(authErrorMessage(error));
        setBusy(null);
        return;
      }
      if (!followRedirect(data)) {
        onError('Could not start social sign-in. Try again.');
        setBusy(null);
      }
    } catch (e) {
      onError(authErrorMessage(e));
      setBusy(null);
    }
  }

  return (
    <>
      <div className="social" data-count={providers.length}>
        {providers.map((provider) => (
          <button
            key={provider}
            type="button"
            className="btn btn-secondary"
            aria-label={`Continue with ${LABELS[provider]}`}
            disabled={disabled || busy !== null}
            onClick={() => void signIn(provider)}
          >
            {provider === 'github' ? <GitHubIcon /> : <GoogleIcon />}
            <span>{busy === provider ? 'Redirecting…' : LABELS[provider]}</span>
          </button>
        ))}
      </div>
      <div className="divider">or with email</div>
    </>
  );
}
