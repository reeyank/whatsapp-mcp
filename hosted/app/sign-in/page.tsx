'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { authClient, followRedirect } from '../../lib/auth-client';
import { AuthShell } from '../../components/app/AuthShell';
import { SocialButtons } from '../../components/app/SocialButtons';
import { authErrorMessage } from '../../components/app/errors';
import '../../components/app/app.css';
import '../auth.css';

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
  const [showPassword, setShowPassword] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const { data, error: signInError } = await authClient.signIn.email({
        email: String(form.get('email')),
        password: String(form.get('password')),
      });
      if (signInError) {
        setError(authErrorMessage(signInError));
        setBusy(false);
        return;
      }
      if (!followRedirect(data, '/dashboard')) {
        setError('Sign-in succeeded, but no redirect was returned. Reload the page and try again.');
        setBusy(false);
      }
    } catch (e) {
      setError(authErrorMessage(e));
      setBusy(false);
    }
  }

  const signUpHref = search ? `/sign-up?${search}` : '/sign-up';
  return (
    <AuthShell
      pageTitle="Sign in"
      topLinks={
        <>
          <span className="hide-xs">New here?</span>
          <Link href={signUpHref}>Create account</Link>
        </>
      }
    >
      <section className="form-card" aria-labelledby="si-h">
        <h1 id="si-h">Welcome back</h1>
        <p className="sub">Sign in to manage your WhatsApp link and connected clients.</p>
        <SocialButtons onError={(message) => setError(message || null)} disabled={busy} />
        <form onSubmit={onSubmit} aria-busy={busy}>
          {error ? (
            <p className="form-msg is-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="field">
            <label htmlFor="si-email">Email</label>
            <input
              className="input"
              id="si-email"
              name="email"
              type="email"
              autoComplete="email"
              inputMode="email"
              placeholder="you@example.com"
              required
              disabled={busy}
            />
          </div>
          <div className="field">
            <div className="row-between">
              <label htmlFor="si-pw">Password</label>
              <Link href="/forgot-password">Forgot password?</Link>
            </div>
            <div className="pw">
              <input
                className="input"
                id="si-pw"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                minLength={10}
                disabled={busy}
              />
              <button
                type="button"
                aria-controls="si-pw"
                aria-pressed={showPassword}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((value) => !value)}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>
          <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={busy}>
            {busy ? (
              <>
                <span className="spinner" aria-hidden="true" /> Signing in…
              </>
            ) : (
              'Sign in'
            )}
          </button>
        </form>
        <p className="switch-line">
          Don&apos;t have an account? <Link href={signUpHref}>Create one</Link>
        </p>
      </section>
    </AuthShell>
  );
}
