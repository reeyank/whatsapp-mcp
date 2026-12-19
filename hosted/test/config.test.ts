import { describe, expect, it } from 'vitest';
import { HostedConfigError, isSignupAllowed, loadHostedConfig, normalizeAppUrl } from '../server/config.js';

const DATA_KEY = Buffer.alloc(32, 5).toString('base64');
const base = {
  APP_URL: 'https://wa.example.com',
  HOSTED_DATA_ENCRYPTION_KEY: DATA_KEY,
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
    expect(config.nodeEnv).toBe('development');
    expect(config.requireEmailVerification).toBe(false);
    expect(config.email).toMatchObject({
      smtp: null,
      logLinks: true,
      resetTokenTtlSeconds: 3600,
      verificationTokenTtlSeconds: 3600,
    });
  });

  it('requires a valid data encryption key and applies retention defaults/overrides', () => {
    const missing = { ...base } as Record<string, string>;
    delete missing.HOSTED_DATA_ENCRYPTION_KEY;
    expect(() => loadHostedConfig(missing)).toThrow(/HOSTED_DATA_ENCRYPTION_KEY is required/);
    expect(() => loadHostedConfig({ ...missing, NODE_ENV: 'production' })).toThrow(/HOSTED_DATA_ENCRYPTION_KEY is required/);
    expect(() => loadHostedConfig({ ...base, HOSTED_DATA_ENCRYPTION_KEY: 'not a key!!' })).toThrow(/not valid hex or base64/);
    expect(loadHostedConfig(base).retention).toEqual({ days: 30, maxAgeMs: 30 * 86_400_000, maxMessages: 10_000, sweepIntervalMs: 3_600_000 });
    const custom = loadHostedConfig({
      ...base, HOSTED_DATA_ENCRYPTION_KEY: 'ab'.repeat(32), HOSTED_DATA_ENCRYPTION_KEY_ID: '2026-12',
      HOSTED_MESSAGE_RETENTION_DAYS: '7', HOSTED_MAX_STORED_MESSAGES: '25', HOSTED_RETENTION_SWEEP_INTERVAL_SECONDS: '60',
    });
    expect(custom.dataEncryption).toMatchObject({ keyId: '2026-12' });
    expect(custom.retention).toEqual({ days: 7, maxAgeMs: 7 * 86_400_000, maxMessages: 25, sweepIntervalMs: 60_000 });
    expect(() => loadHostedConfig({ ...base, HOSTED_MESSAGE_RETENTION_DAYS: '0' })).toThrow(HostedConfigError);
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

  it('rejects missing or weak secrets and ignores removed social sign-in env vars', () => {
    expect(() => loadHostedConfig({ ...base, BETTER_AUTH_SECRET: 'short' })).toThrow(/at least 32/);
    expect(() => loadHostedConfig({ ...base, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
    const legacy = {
      ...base,
      GITHUB_CLIENT_ID: '',
      GITHUB_CLIENT_SECRET: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
    };
    expect(loadHostedConfig(legacy).appUrl).toBe('https://wa.example.com');
    expect(loadHostedConfig({ ...legacy, GITHUB_CLIENT_ID: 'old', GOOGLE_CLIENT_SECRET: 'old' }).appUrl).toBe('https://wa.example.com');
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

describe('hosted config — Nightmail email provider', () => {
  it('parses Nightmail settings, normalizes the API URL, and infers the provider from NIGHTMAIL_API_KEY', () => {
    const explicit = loadHostedConfig({
      ...base,
      HOSTED_EMAIL_PROVIDER: 'nightmail',
      NIGHTMAIL_API_KEY: 'test-nightmail-key-not-real',
      HOSTED_EMAIL_FROM: 'WhatsApp MCP <noreply@reeyan.md>',
    });
    expect(explicit.email).toMatchObject({
      provider: 'nightmail',
      smtp: null,
      logLinks: true,
      nightmail: {
        apiKey: 'test-nightmail-key-not-real',
        apiUrl: 'https://nightmail.dev',
        from: 'WhatsApp MCP <noreply@reeyan.md>',
        timeoutMs: 10000,
      },
    });

    const custom = loadHostedConfig({
      ...base,
      HOSTED_EMAIL_PROVIDER: 'nightmail',
      NIGHTMAIL_API_KEY: 'k',
      HOSTED_EMAIL_FROM: 'noreply@reeyan.md',
      NIGHTMAIL_API_URL: 'https://api.nightmail.test/',
    });
    expect(custom.email.nightmail?.apiUrl).toBe('https://api.nightmail.test');

    const inferred = loadHostedConfig({
      ...base,
      NIGHTMAIL_API_KEY: 'k',
      HOSTED_EMAIL_FROM: 'noreply@reeyan.md',
    });
    expect(inferred.email.provider).toBe('nightmail');
    expect(inferred.email.nightmail?.apiUrl).toBe('https://nightmail.dev');

    const inferredSmtp = loadHostedConfig({
      ...base,
      HOSTED_SMTP_HOST: 'smtp.example.com',
      HOSTED_SMTP_FROM: 'no-reply@example.com',
    });
    expect(inferredSmtp.email.provider).toBe('smtp');
    expect(inferredSmtp.email.nightmail).toBeNull();
  });

  it('rejects incomplete, unsafe, and conflicting Nightmail configuration clearly', () => {
    expect(() =>
      loadHostedConfig({ ...base, HOSTED_EMAIL_PROVIDER: 'nightmail', HOSTED_EMAIL_FROM: 'noreply@reeyan.md' }),
    ).toThrow(/NIGHTMAIL_API_KEY/);
    expect(() => loadHostedConfig({ ...base, HOSTED_EMAIL_PROVIDER: 'nightmail', NIGHTMAIL_API_KEY: 'k' })).toThrow(
      /HOSTED_EMAIL_FROM/,
    );
    expect(() =>
      loadHostedConfig({
        ...base,
        HOSTED_EMAIL_PROVIDER: 'nightmail',
        NIGHTMAIL_API_KEY: 'k',
        HOSTED_EMAIL_FROM: 'not-an-address',
      }),
    ).toThrow(/email address/);
    expect(() =>
      loadHostedConfig({
        ...base,
        HOSTED_EMAIL_PROVIDER: 'nightmail',
        NIGHTMAIL_API_KEY: 'k',
        HOSTED_EMAIL_FROM: 'noreply@reeyan.md',
        NIGHTMAIL_API_URL: 'http://nightmail.dev',
      }),
    ).toThrow(/https/);
    expect(() =>
      loadHostedConfig({
        ...base,
        HOSTED_EMAIL_PROVIDER: 'nightmail',
        NIGHTMAIL_API_KEY: 'k',
        HOSTED_EMAIL_FROM: 'noreply@reeyan.md',
        NIGHTMAIL_API_URL: 'https://nightmail.dev/v1',
      }),
    ).toThrow(/origin without a path/);
    expect(() =>
      loadHostedConfig({
        ...base,
        HOSTED_EMAIL_PROVIDER: 'nightmail',
        NIGHTMAIL_API_KEY: 'k',
        HOSTED_EMAIL_FROM: 'noreply@reeyan.md',
        HOSTED_SMTP_HOST: 'smtp.example.com',
        HOSTED_SMTP_FROM: 'no-reply@example.com',
      }),
    ).toThrow(/conflicts with SMTP/);
    expect(() =>
      loadHostedConfig({
        ...base,
        NIGHTMAIL_API_KEY: 'k',
        HOSTED_EMAIL_FROM: 'noreply@reeyan.md',
        HOSTED_SMTP_HOST: 'smtp.example.com',
        HOSTED_SMTP_FROM: 'no-reply@example.com',
      }),
    ).toThrow(/Both Nightmail and SMTP/);
    expect(() =>
      loadHostedConfig({
        ...base,
        HOSTED_EMAIL_PROVIDER: 'smtp',
        NIGHTMAIL_API_KEY: 'k',
        HOSTED_SMTP_HOST: 'smtp.example.com',
        HOSTED_SMTP_FROM: 'no-reply@example.com',
      }),
    ).toThrow(/conflicts with Nightmail/);
    expect(() => loadHostedConfig({ ...base, HOSTED_EMAIL_PROVIDER: 'log', NIGHTMAIL_API_KEY: 'k' })).toThrow(
      /conflicts with Nightmail/,
    );
    expect(() => loadHostedConfig({ ...base, HOSTED_EMAIL_FROM: 'noreply@reeyan.md' })).toThrow(
      /without an email transport/,
    );
    expect(() => loadHostedConfig({ ...base, HOSTED_EMAIL_PROVIDER: 'smtp' })).toThrow(/HOSTED_SMTP_HOST/);
  });

  it('accepts HOSTED_EMAIL_FROM for SMTP and allows Nightmail for required verification in production', () => {
    const shared = loadHostedConfig({
      ...base,
      HOSTED_SMTP_HOST: 'smtp.example.com',
      HOSTED_EMAIL_FROM: 'WhatsApp MCP <no-reply@example.com>',
    });
    expect(shared.email.provider).toBe('smtp');
    expect(shared.email.smtp?.from).toBe('WhatsApp MCP <no-reply@example.com>');

    const prodNightmail = loadHostedConfig({
      ...base,
      NODE_ENV: 'production',
      HOSTED_REQUIRE_EMAIL_VERIFICATION: 'true',
      HOSTED_EMAIL_PROVIDER: 'nightmail',
      NIGHTMAIL_API_KEY: 'k',
      HOSTED_EMAIL_FROM: 'noreply@reeyan.md',
    });
    expect(prodNightmail.requireEmailVerification).toBe(true);
    expect(prodNightmail.email.provider).toBe('nightmail');
    expect(prodNightmail.email.logLinks).toBe(false);
    expect(prodNightmail.email.nightmail?.from).toBe('noreply@reeyan.md');
  });
});
