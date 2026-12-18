/** Friendly messages for auth errors (Better Auth client errors carry `message`, sometimes `code`). */

export function rawErrorMessage(error: unknown): string {
  if (!error) return '';
  if (typeof error === 'string') return error;
  const e = error as { message?: string; statusText?: string; code?: string };
  if (e.message) return e.message;
  if (e.statusText) return e.statusText;
  if (e.code) return e.code;
  return '';
}

function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : '';
  }
  return '';
}

function errorStatus(error: unknown): number | null {
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === 'number' ? status : null;
  }
  return null;
}

function emailUnavailable(error: unknown, raw: string): boolean {
  const code = errorCode(error);
  return (
    code === 'EMAIL_UNAVAILABLE' ||
    /email_unavailable|email.*unavailable|not configured/i.test(raw) ||
    errorStatus(error) === 503
  );
}

/** Friendly messages for sign-in, sign-up, and social button errors. */
export function authErrorMessage(error: unknown): string {
  const raw = rawErrorMessage(error);
  const code = errorCode(error);
  if (code === 'EMAIL_NOT_VERIFIED' || /email.*not verified|not verified/i.test(raw)) {
    return 'Verify your email before signing in. Check your inbox for the verification link.';
  }
  if (emailUnavailable(error, raw)) return 'Email delivery is temporarily unavailable. Try again in a moment.';
  return raw || 'Something went wrong';
}

export function resetRequestMessage(error: unknown): string {
  const raw = rawErrorMessage(error);
  const code = errorCode(error);
  if (
    /reset password isn't enabled|reset password isn.t enabled/i.test(raw) ||
    code === 'RESET_PASSWORD_DISABLED' ||
    /not enabled/i.test(raw)
  ) {
    return "Password reset isn't available right now. Ask the site administrator to enable password reset emails.";
  }
  if (emailUnavailable(error, raw)) return 'Email delivery is temporarily unavailable. Try again in a moment.';
  if (/too many|rate/i.test(raw) || code === 'TOO_MANY_REQUESTS') {
    return 'Too many reset requests. Wait a minute and try again.';
  }
  return raw || 'Could not send a reset email. Check your connection and try again.';
}

export function resetPasswordMessage(error: unknown): string {
  const raw = rawErrorMessage(error);
  const code = errorCode(error);
  if (/invalid.?token|expired/i.test(raw) || /invalid.?token/i.test(code) || /token/i.test(raw)) {
    return 'This reset link is invalid or has expired. Request a new link and try again.';
  }
  if (/reset password isn't enabled|not enabled/i.test(raw)) {
    return "Password reset isn't available right now. Ask the site administrator to enable password reset emails.";
  }
  if (emailUnavailable(error, raw)) return 'Email delivery is temporarily unavailable. Try again in a moment.';
  if (/password/i.test(raw)) return raw;
  return raw || 'Could not reset your password. Check your connection and try again.';
}
