import { createHmac } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EmailNotConfiguredError, createEmailSender } from '../server/email.js';
import { TEST_SECRET, api, authorize, registerClient, signUp, startTestServer, type TestServer } from './helpers.js';

function cookiesFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0]!)
    .join('; ');
}

function authPost(base: string, path: string, body: unknown, cookie?: string): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: base,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

function linkFromText(text: string, prefix: string): string {
  const link = text.split('\n').find((line) => line.startsWith(prefix));
  if (!link) throw new Error(`no link starting with ${prefix} in: ${text}`);
  return link;
}

function tokenFromText(text: string): string {
  const token = new URL(linkFromText(text, 'http')).searchParams.get('token');
  if (!token) throw new Error(`link has no token: ${text}`);
  return token;
}

function expiredVerificationToken(email: string, userId: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({ email: email.toLowerCase(), userId, iat: now - 7200, exp: now - 3600 });
  const signature = createHmac('sha256', TEST_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

describe('password reset', () => {
  let server: TestServer;
  let base: string;
  const email = 'reset@example.com';
  const password = 'correct-horse-battery';
  const newPassword = 'brand-new-horse-battery-2026';
  let user: { id: string; cookie: string };

  beforeAll(async () => {
    server = await startTestServer();
    base = server.base;
    user = await signUp(base, email, password);
  });
  afterAll(async () => {
    await server?.close();
  });

  it('does not require email verification by default and sends no email on sign-up', async () => {
    expect(server.mailer!.messages).toHaveLength(0);
    const me = await api(base, { ...user, email }, '/api/me');
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ email, emailVerified: false });
  });

  it('emails an APP_URL reset link, never returns the token, and ignores untrusted redirects', async () => {
    const response = await authPost(base, '/api/auth/request-password-reset', {
      email,
      redirectTo: `${base}/reset-password`,
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toMatch(/check your email|status/i);
    expect(text).not.toMatch(/token/i);

    expect(server.mailer!.messages).toHaveLength(1);
    const message = server.mailer!.last();
    expect(message.to).toBe(email);
    expect(message.subject).toMatch(/reset/i);
    const link = linkFromText(message.text, `${base}/reset-password?`);
    const parsed = new URL(link);
    expect(parsed.origin).toBe(base);
    expect(parsed.pathname).toBe('/reset-password');
    expect(tokenFromText(message.text)).toBeTruthy();

    const evil = await authPost(base, '/api/auth/request-password-reset', {
      email,
      redirectTo: 'https://evil.example/reset',
    });
    expect(evil.status).toBe(403);
    expect(server.mailer!.messages).toHaveLength(1);

    const unknown = await authPost(base, '/api/auth/request-password-reset', { email: 'nobody@example.com' });
    expect(unknown.status).toBe(200);
    expect(server.mailer!.messages).toHaveLength(1);
  });

  it('changes the password, revokes sessions and OAuth clients, and rejects reused, invalid, and expired tokens', async () => {
    const client = await registerClient(base, 'Reset Revoke Client');
    const tokens = await authorize(base, { id: user.id, email, cookie: user.cookie }, client.client_id);
    expect((await api(base, { id: user.id, email, cookie: user.cookie }, '/api/clients')).body.clients).toHaveLength(1);
    server.mailer!.reset();
    expect((await authPost(base, '/api/auth/request-password-reset', { email })).status).toBe(200);
    const token = tokenFromText(server.mailer!.last().text);

    expect((await api(base, { ...user, email }, '/api/me')).status).toBe(200);
    const reset = await authPost(base, '/api/auth/reset-password', { token, newPassword });
    expect(reset.status).toBe(200);
    expect(await reset.json()).toEqual({ status: true });

    expect((await api(base, { ...user, email }, '/api/me')).status).toBe(401);
    expect((await authPost(base, '/api/auth/sign-in/email', { email, password })).status).toBe(401);
    const refresh = await fetch(`${base}/api/auth/oauth2/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token!, client_id: client.client_id, resource: `${base}/mcp` }),
    });
    expect(refresh.status).toBe(400);
    const signedIn = await authPost(base, '/api/auth/sign-in/email', { email, password: newPassword });
    expect(signedIn.status).toBe(200);
    const signedInCookie = cookiesFrom(signedIn);
    expect((await api(base, { ...user, email, cookie: signedInCookie }, '/api/me')).status).toBe(200);
    expect((await api(base, { ...user, email, cookie: signedInCookie }, '/api/clients')).body.clients).toHaveLength(0);

    const reused = await authPost(base, '/api/auth/reset-password', { token, newPassword: 'another-password-2026' });
    expect(reused.status).toBe(400);
    const invalid = await authPost(base, '/api/auth/reset-password', { token: 'not-a-real-token', newPassword: 'another-password-2026' });
    expect(invalid.status).toBe(400);

    server.mailer!.reset();
    expect((await authPost(base, '/api/auth/request-password-reset', { email })).status).toBe(200);
    const expiring = tokenFromText(server.mailer!.last().text);
    await sql`update "verification" set "expiresAt" = ${new Date(Date.now() - 60_000)} where "identifier" = ${`reset-password:${expiring}`}`.execute(
      server.app.db,
    );
    const expired = await authPost(base, '/api/auth/reset-password', { token: expiring, newPassword: 'expired-password-2026' });
    expect(expired.status).toBe(400);
    expect((await authPost(base, '/api/auth/sign-in/email', { email, password: newPassword })).status).toBe(200);
  });
});

describe('email verification (required)', () => {
  let server: TestServer;
  let base: string;
  const email = 'verify@example.com';
  const password = 'correct-horse-battery';

  beforeAll(async () => {
    server = await startTestServer({ HOSTED_REQUIRE_EMAIL_VERIFICATION: 'true' });
    base = server.base;
  });
  afterAll(async () => {
    await server?.close();
  });

  it('blocks sign-in until the emailed APP_URL link is used, then verifies and signs in', async () => {
    const signUpResponse = await authPost(base, '/api/auth/sign-up/email', { email, password, name: 'verify' });
    expect(signUpResponse.status).toBe(200);
    const signUpBody = (await signUpResponse.json()) as { token: string | null; user: { id: string; emailVerified: boolean } };
    expect(signUpBody.token).toBeNull();
    expect(signUpBody.user.emailVerified).toBe(false);
    expect(cookiesFrom(signUpResponse)).not.toContain('session_token');

    expect(server.mailer!.messages).toHaveLength(1);
    const message = server.mailer!.last();
    expect(message.to).toBe(email);
    expect(message.subject).toMatch(/verify/i);
    const link = linkFromText(message.text, `${base}/api/auth/verify-email?`);
    const parsed = new URL(link);
    expect(parsed.origin).toBe(base);
    expect(parsed.searchParams.get('callbackURL')).toBe('/dashboard?verified=1');

    const beforeVerify = await authPost(base, '/api/auth/sign-in/email', { email, password });
    expect(beforeVerify.status).toBe(403);
    expect(await beforeVerify.text()).toMatch(/EMAIL_NOT_VERIFIED|not verified/i);

    const verified = await fetch(link, { redirect: 'manual', headers: { 'sec-fetch-mode': 'navigate' } });
    expect(verified.status).toBe(302);
    expect(verified.headers.get('location')).toBe('/dashboard?verified=1');
    const cookie = cookiesFrom(verified);
    expect(cookie).toContain('session_token');

    const me = await api(base, { id: signUpBody.user.id, email, cookie }, '/api/me');
    expect(me.status).toBe(200);
    expect(me.body.user.emailVerified).toBe(true);
    expect((await authPost(base, '/api/auth/sign-in/email', { email, password })).status).toBe(200);
  });

  it('rejects invalid and expired verification tokens', async () => {
    const invalid = await fetch(
      `${base}/api/auth/verify-email?token=bogus&callbackURL=${encodeURIComponent('/dashboard?verified=1')}`,
      { redirect: 'manual' },
    );
    expect(invalid.status).toBe(302);
    const invalidLocation = new URL(invalid.headers.get('location')!, base);
    expect(invalidLocation.searchParams.get('error')).toBeTruthy();
    expect(invalidLocation.pathname).toBe('/dashboard');

    const secondEmail = 'unverified@example.com';
    const signUpResponse = await authPost(base, '/api/auth/sign-up/email', { email: secondEmail, password, name: 'unverified' });
    const signUpBody = (await signUpResponse.json()) as { user: { id: string } };
    const expiredToken = expiredVerificationToken(secondEmail, signUpBody.user.id);
    const expired = await fetch(
      `${base}/api/auth/verify-email?token=${encodeURIComponent(expiredToken)}&callbackURL=${encodeURIComponent('/dashboard?verified=1')}`,
      { redirect: 'manual' },
    );
    expect(expired.status).toBe(302);
    const expiredLocation = new URL(expired.headers.get('location')!, base);
    expect(expiredLocation.searchParams.get('error')).toMatch(/TOKEN_EXPIRED|INVALID_TOKEN/);
    const row = await sql<{ emailVerified: boolean }>`select "emailVerified" from "user" where "id" = ${signUpBody.user.id}`.execute(server.app.db);
    expect(row.rows[0]?.emailVerified).toBe(false);
  });
});

describe('production missing mailer', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await startTestServer({ NODE_ENV: 'production' }, { emailSender: null });
    base = server.base;
  });
  afterAll(async () => {
    await server?.close();
  });

  it('sign-up still works without SMTP, but reset/verification flows fail without leaking tokens to logs or responses', async () => {
    const user = await signUp(base, 'prod@example.com');
    server.logs.length = 0;
    const logsBefore = server.logs.join('\n');

    const reset = await authPost(base, '/api/auth/request-password-reset', { email: user.email });
    expect(reset.ok).toBe(false);
    const resetText = await reset.text();
    expect(resetText).not.toContain('token=');
    expect(resetText).not.toMatch(/reset-password\?/);

    const verify = await authPost(base, '/api/auth/send-verification-email', { email: user.email }, user.cookie);
    expect(verify.ok).toBe(false);
    const verifyText = await verify.text();
    expect(verifyText).not.toContain('token=');
    expect(verifyText).not.toMatch(/verify-email\?/);

    const logs = server.logs.join('\n');
    expect(logs).not.toMatch(/token=/);
    expect(logs).not.toMatch(/reset-password\?|verify-email\?/);
    expect(logsBefore).not.toMatch(/token=/);
  });
});

describe('email sender factory', () => {
  it('logs links outside production and fails loudly in production when unconfigured', async () => {
    const logged: string[] = [];
    const dev = createEmailSender({ smtp: null, logLinks: true }, (message) => logged.push(message));
    expect(dev.kind).toBe('log');
    await dev.send({ to: 'a@example.com', subject: 'Reset', text: 'https://wa.example.com/reset-password?token=secret' });
    expect(logged.join('\n')).toContain('/reset-password?token=secret');
    dev.close();

    const prodLogged: string[] = [];
    const prod = createEmailSender({ smtp: null, logLinks: false }, (message) => prodLogged.push(message));
    expect(prod.kind).toBe('unconfigured');
    await expect(prod.send({ to: 'a@example.com', subject: 'Reset', text: 'token=secret' })).rejects.toBeInstanceOf(EmailNotConfiguredError);
    expect(prodLogged).toEqual([]);
    prod.close();
  });
});
