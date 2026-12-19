import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const signIn = readFileSync(new URL('../app/sign-in/page.tsx', import.meta.url), 'utf8');
const signUp = readFileSync(new URL('../app/sign-up/page.tsx', import.meta.url), 'utf8');

describe('auth pages', () => {
  it('renders email/password auth only with no social sign-in buttons', () => {
    for (const source of [signIn, signUp]) {
      expect(source).not.toMatch(/SocialButtons|signIn\.social|GitHub|Google/);
      expect(source).toContain('name="email"');
      expect(source).toContain('name="password"');
    }
    expect(signIn).toContain('authClient.signIn.email');
    expect(signUp).toContain('authClient.signUp.email');
    expect(existsSync(new URL('../components/app/SocialButtons.tsx', import.meta.url))).toBe(false);
    expect(existsSync(new URL('../app/social-buttons.tsx', import.meta.url))).toBe(false);
  });
});
