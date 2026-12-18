'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { authClient } from '../../lib/auth-client';
import { AuthShell } from '../../components/app/AuthShell';
import { resetRequestMessage } from '../../components/app/errors';
import '../../components/app/app.css';
import '../auth.css';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const trimmed = email.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      const { error: resetError } = await authClient.requestPasswordReset({
        email: trimmed,
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (resetError) {
        setError(resetRequestMessage(resetError));
      } else {
        setSent(true);
      }
    } catch (e) {
      setError(resetRequestMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      pageTitle="Reset password"
      topLinks={<Link href="/sign-in">Back to sign in</Link>}
    >
      <section className="form-card" aria-labelledby="fp-h">
        <h1 id="fp-h">Reset your password</h1>
        <p className="sub">Enter the email you signed up with and we&apos;ll send you a link to choose a new one.</p>
        <form className="reset-form" onSubmit={onSubmit} aria-busy={busy}>
          {sent ? (
            <p className="form-msg is-ok" role="status">
              If an account exists for <strong>{email.trim()}</strong>, we&apos;ve sent a password reset link. Check your inbox and spam
              folder.
            </p>
          ) : null}
          {error ? (
            <p className="form-msg is-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="field">
            <label htmlFor="fp-email">Email</label>
            <input
              className="input"
              id="fp-email"
              name="email"
              type="email"
              autoComplete="email"
              inputMode="email"
              placeholder="you@example.com"
              required
              disabled={busy}
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                if (sent) setSent(false);
                if (error) setError(null);
              }}
            />
          </div>
          <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={busy}>
            {busy ? (
              <>
                <span className="spinner" aria-hidden="true" /> Sending…
              </>
            ) : (
              'Send reset link'
            )}
          </button>
        </form>
        <p className="switch-line">
          Remembered your password? <Link href="/sign-in">Sign in</Link>
        </p>
      </section>
    </AuthShell>
  );
}
