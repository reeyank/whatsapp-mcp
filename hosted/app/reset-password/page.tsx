'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useRef, useState, type FormEvent } from 'react';
import { authClient } from '../../lib/auth-client';
import { AuthShell } from '../../components/app/AuthShell';
import { resetPasswordMessage } from '../../components/app/errors';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordScore } from '../../components/app/password';
import '../../components/app/app.css';
import '../auth.css';

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetPasswordForm />
    </Suspense>
  );
}

function ResetPasswordForm() {
  const params = useSearchParams();
  const token = params.get('token')?.trim() ?? '';
  const tokenError = params.get('error');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; confirm?: string }>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const errors: { password?: string; confirm?: string } = {};
    if (password.length < PASSWORD_MIN_LENGTH) {
      errors.password = `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
    } else if (password.length > PASSWORD_MAX_LENGTH) {
      errors.password = `Password must be at most ${PASSWORD_MAX_LENGTH} characters.`;
    }
    if (!confirm) {
      errors.confirm = 'Confirm your new password.';
    } else if (confirm !== password) {
      errors.confirm = 'Passwords do not match.';
    }
    setFieldErrors(errors);
    if (errors.password || errors.confirm) {
      (errors.password ? passwordRef : confirmRef).current?.focus();
      return;
    }
    setBusy(true);
    setApiError(null);
    try {
      const { data, error } = await authClient.resetPassword({ newPassword: password, token });
      if (error) {
        setApiError(resetPasswordMessage(error));
      } else if (data && (data as { status?: boolean }).status === false) {
        setApiError('Could not reset your password. Request a new link and try again.');
      } else {
        setDone(true);
        try {
          window.history.replaceState(null, '', '/reset-password');
        } catch {
          // Ignore history failures; the token has already been consumed server-side.
        }
      }
    } catch (e) {
      setApiError(resetPasswordMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <AuthShell pageTitle="Password updated" topLinks={<Link href="/sign-in">Back to sign in</Link>}>
        <section className="form-card" aria-labelledby="rp-done-h">
          <h1 id="rp-done-h">Password updated</h1>
          <p className="sub">Your password has been changed. Sign in with your new password.</p>
          <p className="form-msg is-ok" role="status" style={{ marginTop: 22 }}>
            You can now sign in using your new password.
          </p>
          <div className="form-actions">
            <Link className="btn btn-primary btn-lg btn-block" href="/sign-in">
              Sign in
            </Link>
          </div>
        </section>
      </AuthShell>
    );
  }

  if (!token || tokenError) {
    return (
      <AuthShell pageTitle="Reset password" topLinks={<Link href="/sign-in">Back to sign in</Link>}>
        <section className="form-card" aria-labelledby="rp-invalid-h">
          <h1 id="rp-invalid-h">Reset your password</h1>
          <p className="sub">This link can&apos;t be used to choose a new password.</p>
          <p className="form-msg is-error" role="alert" style={{ marginTop: 22 }}>
            This reset link is invalid or has expired. Request a new link to continue.
          </p>
          <div className="form-actions">
            <Link className="btn btn-primary btn-lg btn-block" href="/forgot-password">
              Request a new reset link
            </Link>
            <Link className="btn btn-secondary btn-lg btn-block" href="/sign-in">
              Back to sign in
            </Link>
          </div>
        </section>
      </AuthShell>
    );
  }

  const score = passwordScore(password);
  return (
    <AuthShell pageTitle="Choose a new password" topLinks={<Link href="/sign-in">Back to sign in</Link>}>
      <section className="form-card" aria-labelledby="rp-h">
        <h1 id="rp-h">Choose a new password</h1>
        <p className="sub">Enter and confirm a new password for your account.</p>
        <form className="reset-form" onSubmit={onSubmit} aria-busy={busy} noValidate>
          {apiError ? (
            <p className="form-msg is-error" role="alert">
              {apiError}
            </p>
          ) : null}
          <div className="field">
            <label htmlFor="rp-pw">New password</label>
            <div className="pw">
              <input
                ref={passwordRef}
                className="input"
                id="rp-pw"
                name="new-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                aria-describedby={fieldErrors.password ? 'rp-pw-hint rp-pw-error' : 'rp-pw-hint'}
                aria-invalid={fieldErrors.password ? true : undefined}
                required
                disabled={busy}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (fieldErrors.password) setFieldErrors((prev) => ({ ...prev, password: undefined }));
                  if (apiError) setApiError(null);
                }}
              />
              <button
                type="button"
                aria-controls="rp-pw"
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
            <span className="hint" id="rp-pw-hint">
              At least 10 characters. A passphrase works well.
            </span>
            {fieldErrors.password ? (
              <span className="field-error" id="rp-pw-error" role="alert">
                {fieldErrors.password}
              </span>
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="rp-pw2">Confirm new password</label>
            <div className="pw">
              <input
                ref={confirmRef}
                className="input"
                id="rp-pw2"
                name="confirm-password"
                type={showConfirm ? 'text' : 'password'}
                autoComplete="new-password"
                minLength={PASSWORD_MIN_LENGTH}
                maxLength={PASSWORD_MAX_LENGTH}
                aria-describedby={fieldErrors.confirm ? 'rp-pw2-error' : undefined}
                aria-invalid={fieldErrors.confirm ? true : undefined}
                required
                disabled={busy}
                value={confirm}
                onChange={(event) => {
                  setConfirm(event.target.value);
                  if (fieldErrors.confirm) setFieldErrors((prev) => ({ ...prev, confirm: undefined }));
                  if (apiError) setApiError(null);
                }}
              />
              <button
                type="button"
                aria-controls="rp-pw2"
                aria-pressed={showConfirm}
                aria-label={showConfirm ? 'Hide password confirmation' : 'Show password confirmation'}
                onClick={() => setShowConfirm((value) => !value)}
              >
                {showConfirm ? 'Hide' : 'Show'}
              </button>
            </div>
            {fieldErrors.confirm ? (
              <span className="field-error" id="rp-pw2-error" role="alert">
                {fieldErrors.confirm}
              </span>
            ) : null}
          </div>
          <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={busy}>
            {busy ? (
              <>
                <span className="spinner" aria-hidden="true" /> Updating password…
              </>
            ) : (
              'Update password'
            )}
          </button>
        </form>
        <p className="legal-note">
          Link expired or invalid? <Link href="/forgot-password">Request a new reset link</Link>.
        </p>
        <p className="switch-line">
          Remembered your password? <Link href="/sign-in">Sign in</Link>
        </p>
      </section>
    </AuthShell>
  );
}
