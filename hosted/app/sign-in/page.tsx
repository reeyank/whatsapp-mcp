'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { authClient, errorMessage, followRedirect } from '../../lib/auth-client';
import { AuthShell } from '../auth-shell';
import { SocialButtons } from '../social-buttons';

export default function SignInPage() {
  return (
    <Suspense>
      <SignInPageForm />
    </Suspense>
  );
}

function SignInPageForm() {
  const search = useSearchParams().toString();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const { data, error } = await authClient.signIn.email({
      email: String(form.get('email')),
      password: String(form.get('password')),
    });
    if (error) {
      setError(errorMessage(error));
      setBusy(false);
      return;
    }
    followRedirect(data, '/dashboard');
  }

  const signUpHref = search ? `/sign-up?${search}` : '/sign-up';
  return (
    <AuthShell title="Sign in" lead="Welcome back. Sign in to manage your WhatsApp link and connected AI clients.">
      <form onSubmit={onSubmit}>
        {error ? <div className="error">{error}</div> : null}
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" required minLength={10} />
        </label>
        <button type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <SocialButtons onError={setError} />
      <p className="small muted" style={{ marginTop: 18 }}>
        New here? <Link href={signUpHref}>Create an account</Link>
      </p>
    </AuthShell>
  );
}
