'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { authClient, errorMessage, followRedirect, inOAuthFlow } from '../../lib/auth-client';
import { AuthShell } from '../auth-shell';
import { SocialButtons } from '../social-buttons';

export default function SignUpPage() {
  return (
    <Suspense>
      <SignUpPageForm />
    </Suspense>
  );
}

function SignUpPageForm() {
  const search = useSearchParams().toString();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const { data, error } = await authClient.signUp.email({
      name: String(form.get('name')),
      email: String(form.get('email')),
      password: String(form.get('password')),
    });
    if (error) {
      setError(errorMessage(error));
      setBusy(false);
      return;
    }
    if (followRedirect(data)) return;
    if (inOAuthFlow()) {
      const resumed = await authClient.oauth2.continue({ created: true });
      if (resumed.error) {
        setError(errorMessage(resumed.error));
        setBusy(false);
        return;
      }
      if (followRedirect(resumed.data)) return;
    }
    window.location.assign('/dashboard');
  }

  const signInHref = search ? `/sign-in?${search}` : '/sign-in';
  return (
    <AuthShell title="Create your account" lead="Link your WhatsApp and use it from any MCP client. Sending stays off until you turn it on.">
      <form onSubmit={onSubmit}>
        {error ? <div className="error">{error}</div> : null}
        <label>
          Name
          <input name="name" type="text" autoComplete="name" required maxLength={100} />
        </label>
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Password (10+ characters)
          <input name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={128} />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? 'Creating account…' : 'Create account'}
        </button>
      </form>
      <SocialButtons onError={setError} />
      <p className="small muted" style={{ marginTop: 18 }}>
        Already have an account? <Link href={signInHref}>Sign in</Link>
      </p>
    </AuthShell>
  );
}
