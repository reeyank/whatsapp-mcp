'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { authClient, followRedirect, inOAuthFlow } from '../../lib/auth-client';
import { AuthShell } from '../../components/app/AuthShell';
import { SocialButtons } from '../../components/app/SocialButtons';
import { authErrorMessage } from '../../components/app/errors';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordScore } from '../../components/app/password';
import '../../components/app/app.css';
import '../auth.css';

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
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const { data, error: signUpError } = await authClient.signUp.email({
        name: String(form.get('name')),
        email: String(form.get('email')),
        password: String(form.get('password')),
      });
      if (signUpError) {
        setError(authErrorMessage(signUpError));
        setBusy(false);
        return;
      }
      if (followRedirect(data)) return;
      if (inOAuthFlow()) {
        const resumed = await authClient.oauth2.continue({ created: true });
        if (resumed.error) {
          setError(authErrorMessage(resumed.error));
          setBusy(false);
          return;
        }
        if (followRedirect(resumed.data)) return;
      }
      window.location.assign('/dashboard');
    } catch (e) {
      setError(authErrorMessage(e));
      setBusy(false);
    }
  }

  const signInHref = search ? `/sign-in?${search}` : '/sign-in';
  const score = passwordScore(password);
  return (
    <AuthShell
      pageTitle="Create account"
      topLinks={
        <>
          <span className="hide-xs">Have an account?</span>
          <Link href={signInHref}>Sign in</Link>
        </>
      }
    >
      <section className="form-card" aria-labelledby="su-h">
        <h1 id="su-h">Create your account</h1>
        <p className="sub">Then link WhatsApp and connect your first client. About two minutes.</p>
        <SocialButtons onError={(message) => setError(message || null)} disabled={busy} />
        <form onSubmit={onSubmit} aria-busy={busy}>
          {error ? (
            <p className="form-msg is-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="field">
            <label htmlFor="su-name">Name</label>
            <input
              className="input"
              id="su-name"
              name="name"
              type="text"
              autoComplete="name"
              placeholder="Maya Rodriguez"
              required
              maxLength={100}
              disabled={busy}
            />
          </div>
          <div className="field">
            <label htmlFor="su-email">Email</label>
            <input
              className="input"
              id="su-email"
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
            <label htmlFor="su-pw">Password</label>
            <div className="pw">
              <input
                className="input"
                id="su-pw"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                aria-describedby="su-pw-hint"
                required
                disabled={busy}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button
                type="button"
                aria-controls="su-pw"
                aria-pressed={showPassword}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((value) => !value)}
              >
                {showPassword ? 'Hide' : 'Show'}
              </button>
            </div>
            <div className="meter" data-score={score} aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
            </div>
            <span className="hint" id="su-pw-hint">
              At least 10 characters. A passphrase works well.
            </span>
          </div>
          <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={busy}>
            {busy ? (
              <>
                <span className="spinner" aria-hidden="true" /> Creating account…
              </>
            ) : (
              'Create account'
            )}
          </button>
        </form>
        <p className="legal">
          By continuing you agree to the <Link prefetch={false} href="/docs#acceptable-use">terms and acceptable use</Link> and the{' '}
          <Link prefetch={false} href="/docs#security-data">privacy notice</Link>.
        </p>
        <p className="switch-line">
          Already have an account? <Link href={signInHref}>Sign in</Link>
        </p>
      </section>
    </AuthShell>
  );
}
