/** Password requirements shared by sign-up and reset-password forms. Must match the server (10–128 chars). */
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

/** 0 (empty) to 4 (strong) score used by the decorative strength meter. */
export function passwordScore(value: string): number {
  if (!value) return 0;
  let score = 0;
  if (value.length >= PASSWORD_MIN_LENGTH) score += 1;
  if (value.length >= 14) score += 1;
  if (/[A-Z]/.test(value) && /[a-z]/.test(value)) score += 1;
  if (/[\d\W]/.test(value)) score += 1;
  return Math.max(1, score);
}
