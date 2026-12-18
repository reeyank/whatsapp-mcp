import { describe, expect, it } from 'vitest';
import { HostedConfigError, isSignupAllowed, loadHostedConfig, normalizeAppUrl } from '../server/config.js';

const base = {
  APP_URL: 'https://wa.example.com',
  BETTER_AUTH_SECRET: 'x'.repeat(40),
  DATABASE_URL: 'postgres://u:p@db:5432/wa',
};

describe('hosted config', () => {
  it('derives the MCP resource from APP_URL and applies safe defaults', () => {
    const config = loadHostedConfig(base);
    expect(config.appUrl).toBe('https://wa.example.com');
    expect(config.resource).toBe('https://wa.example.com/mcp');
    expect(config.transport).toBe('baileys');
    expect(config.dcrEnabled).toBe(true);
    expect(config.signupEnabled).toBe(true);
    expect(config.trustProxy).toBe(false);
    expect(config.limits.mediaMaxBytes).toBe(8 * 1024 * 1024);
    expect(config.github).toBeNull();
    expect(config.nodeEnv).toBe('development');
    expect(config.requireEmailVerification).toBe(false);
    expect(config.email).toMatchObject({
      smtp: null,
      logLinks: true,
      resetTokenTtlSeconds: 3600,
      verificationTokenTtlSeconds: 3600,
    });
  });

  it('parses SMTP settings and rejects partial configs', () => {
    const smtp = loadHostedConfig({
      ...base,
      HOSTED_SMTP_HOST: 'smtp.example.com',
      HOSTED_SMTP_FROM: 'WhatsApp MCP <no-reply@example.com>',
      HOSTED_SMTP_USER: 'user',
      HOSTED_SMTP_PASS: 'pass',
    });
    expect(smtp.email.smtp).toEqual({
      host: 'smtp.example.com',
      port: 587,
      secure: false,
      user: 'user',
      pass: 'pass',
      from: 'WhatsApp MCP <no-reply@example.com>',
    });
    const implicitTls = loadHostedConfig({
      ...base,
      HOSTED_SMTP_HOST: 'smtp.example.com',
      HOSTED_SMTP_PORT: '465',
      HOSTED_SMTP_FROM: 'no-reply@example.com',
    });
    expect(implicitTls.email.smtp).toMatchObject({ port: 465, secure: true, user: null, pass: null });
    const explicitSecure = loadHostedConfig({
      ...base,
      HOSTED_SMTP_HOST: 'smtp.example.com',
      HOSTED_SMTP_PORT: '587',
      HOSTED_SMTP_SECURE: 'true',
      HOSTED_SMTP_FROM: 'no-reply@example.com',
    });
    expect(explicitSecure.email.smtp).toMatchObject({ secure: true });

    expect(() => loadHostedConfig({ ...base, HOSTED_SMTP_HOST: 'smtp.example.com' })).toThrow(/HOSTED_SMTP_FROM/);
    expect(() =>
      loadHostedConfig({ ...base, HOSTED_SMTP_HOST: 'smtp.example.com', HOSTED_SMTP_FROM: 'no-reply@example.com', HOSTED_SMTP_USER: 'u' }),
    ).toThrow(/HOSTED_SMTP_PASS/);
    expect(() => loadHostedConfig({ ...base, HOSTED_SMTP_FROM: 'no-reply@example.com' })).toThrow(/HOSTED_SMTP_HOST/);
    expect(() => loadHostedConfig({ ...base, HOSTED_SMTP_HOST: 'smtp.example.com', HOSTED_SMTP_FROM: 'nope' })).toThrow(/email address/);
    expect(loadHostedConfig({ ...base, HOSTED_SMTP_PORT: '587', HOSTED_SMTP_SECURE: 'false' }).email.smtp).toBeNull();
  });

  it('requires SMTP for email verification in production and disables link logging there', () => {
    expect(() =>
      loadHostedConfig({ ...base, NODE_ENV: 'production', HOSTED_REQUIRE_EMAIL_VERIFICATION: 'true' }),
    ).toThrow(/requires SMTP in production/);
    const prod = loadHostedConfig({ ...base, NODE_ENV: 'production' });
    expect(prod.email.logLinks).toBe(false);
    expect(prod.requireEmailVerification).toBe(false);
    const prodSmtp = loadHostedConfig({
      ...base,
      NODE_ENV: 'production',
      HOSTED_REQUIRE_EMAIL_VERIFICATION: 'true',
      HOSTED_SMTP_HOST: 'smtp.example.com',
      HOSTED_SMTP_FROM: 'no-reply@example.com',
    });
    expect(prodSmtp.requireEmailVerification).toBe(true);
    expect(prodSmtp.email.smtp?.host).toBe('smtp.example.com');
    expect(loadHostedConfig({ ...base, HOSTED_REQUIRE_EMAIL_VERIFICATION: 'true' }).requireEmailVerification).toBe(true);
  });

  it('requires https except on loopback, and an origin without path or query', () => {
    expect(normalizeAppUrl('http://localhost:3000/')).toBe('http://localhost:3000');
    expect(normalizeAppUrl('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000');
    expect(() => normalizeAppUrl('http://wa.example.com')).toThrow(HostedConfigError);
    expect(() => normalizeAppUrl('https://wa.example.com/app')).toThrow(/without a path/);
    expect(() => normalizeAppUrl('https://wa.example.com/?x=1')).toThrow(/query/);
    expect(() => normalizeAppUrl('https://user:pw@wa.example.com')).toThrow(/credentials/);
  });

  it('rejects missing or weak secrets and half-configured social providers', () => {
    expect(() => loadHostedConfig({ ...base, BETTER_AUTH_SECRET: 'short' })).toThrow(/at least 32/);
    expect(() => loadHostedConfig({ ...base, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
    expect(() => loadHostedConfig({ ...base, GITHUB_CLIENT_ID: 'id' })).toThrow(/GITHUB_CLIENT_SECRET/);
    expect(loadHostedConfig({ ...base, GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' }).google).toEqual({ clientId: 'id', clientSecret: 's' });
  });

  it('gates sign-ups by switch and allowlist', () => {
    const open = { signupEnabled: true, signupAllowlist: [] };
    expect(isSignupAllowed(open, 'anyone@x.com')).toBe(true);
    expect(isSignupAllowed({ ...open, signupEnabled: false }, 'anyone@x.com')).toBe(false);
    const list = { signupEnabled: true, signupAllowlist: ['@team.example', 'me@home.example'] };
    expect(isSignupAllowed(list, 'A@Team.Example')).toBe(true);
    expect(isSignupAllowed(list, 'me@home.example')).toBe(true);
    expect(isSignupAllowed(list, 'you@home.example')).toBe(false);
    expect(isSignupAllowed(list, 'x@evilteam.example')).toBe(false);
  });
});
