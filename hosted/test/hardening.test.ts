import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signUp, startTestServer, type TestServer } from './helpers.js';

describe('auth hardening defaults', () => {
  let server: TestServer;
  let base: string;

  beforeAll(async () => {
    server = await startTestServer();
    base = server.base;
  });
  afterAll(async () => {
    await server?.close();
  });

  it('sets HttpOnly and SameSite=Lax session cookies', async () => {
    const response = await fetch(`${base}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ email: 'cookies@example.com', password: 'correct-horse-battery', name: 'cookies' }),
    });
    expect(response.status).toBe(200);
    const sessionCookie = response.headers.getSetCookie().find((cookie) => cookie.includes('session_token'));
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/SameSite=Lax/i);
    expect(sessionCookie).toMatch(/Path=\//);
  });

  it('enforces the 10-character password minimum', async () => {
    const short = await fetch(`${base}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base },
      body: JSON.stringify({ email: 'short@example.com', password: '123456789', name: 'short' }),
    });
    expect(short.status).toBe(400);
    await expect(signUp(base, 'longenough@example.com', '1234567890')).resolves.toBeTruthy();
  });

  it('publishes email/password-only public config with no social providers', async () => {
    const response = await fetch(`${base}/api/config`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ appName: 'WhatsApp MCP', signupEnabled: true });
    expect(body).not.toHaveProperty('socialProviders');
  });

  it('rate limits password-reset requests per client', async () => {
    const request = () =>
      fetch(`${base}/api/auth/request-password-reset`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: base },
        body: JSON.stringify({ email: 'nobody@example.com' }),
      });
    for (let i = 0; i < 10; i += 1) expect((await request()).status, `request ${i}`).toBe(200);
    const limited = await request();
    expect(limited.status).toBe(429);
  });
});
