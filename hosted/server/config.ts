import { resolve } from 'node:path';
import { z } from 'zod';
import {
  DEFAULT_MAX_STORED_MESSAGES,
  DEFAULT_MESSAGE_RETENTION_DAYS,
  DEFAULT_RETENTION_SWEEP_INTERVAL_SECONDS,
  DataProtectionError,
  decodeMasterKey,
  validateKeyId,
} from 'whatsapp-mcp';

/** OAuth scopes this server understands. `whatsapp:send` is also gated by the per-user sending switch. */
export const SCOPE_READ = 'whatsapp:read';
export const SCOPE_SEND = 'whatsapp:send';
export const MCP_SCOPES = [SCOPE_READ, SCOPE_SEND] as const;
export const OAUTH_SCOPES = ['openid', 'profile', 'email', 'offline_access', ...MCP_SCOPES] as const;

export const HOSTED_VERSION = '0.1.0';
export const NIGHTMAIL_DEFAULT_API_URL = 'https://nightmail.dev';
export const NIGHTMAIL_TIMEOUT_MS = 10_000;

export const AUTH_BASE_PATH = '/api/auth';
export const MCP_PATH = '/mcp';
export const HEALTH_PATH = '/healthz';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false', '1', '0', ''])
    .optional()
    .transform((value) => (value === undefined || value === '' ? fallback : value === 'true' || value === '1'));

const csv = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean),
  );

const int = (fallback: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(fallback);

const emptyToUndefined = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value);
const optionalText = (trim = true) =>
  z.preprocess(emptyToUndefined, z.string().transform((value) => (trim ? value.trim() : value)).optional());
const optionalInt = (min: number, max: number) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(min).max(max).optional());
const optionalBool = z.preprocess(emptyToUndefined, z.enum(['true', 'false', '1', '0']).optional());

const HostedEnv = z.object({
  NODE_ENV: z.string().min(1).default('development'),
  APP_URL: z.string({ error: 'APP_URL is required (e.g. https://wa.example.com)' }).min(1),
  APP_NAME: z.string().min(1).default('WhatsApp MCP'),
  BETTER_AUTH_SECRET: z
    .string({ error: 'BETTER_AUTH_SECRET is required (generate one with: openssl rand -base64 48)' })
    .min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  DATABASE_URL: z.string({ error: 'DATABASE_URL is required (postgres://user:pass@host:5432/db)' }).min(1),
  DATABASE_POOL_MAX: int(10, 1, 200),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: int(3000, 0, 65535),
  HOSTED_DATA_DIR: z.string().min(1).default('./data'),
  HOSTED_TRANSPORT: z.enum(['baileys', 'fake']).default('baileys'),
  HOSTED_ALLOWED_HOSTS: csv,
  HOSTED_TRUST_PROXY: bool(false),
  HOSTED_SERVE_UI: bool(true),
  HOSTED_SIGNUP_ENABLED: bool(true),
  HOSTED_SIGNUP_ALLOWLIST: csv,
  HOSTED_DCR_ENABLED: bool(true),
  HOSTED_RECONNECT_ON_BOOT: bool(true),
  HOSTED_MAX_SESSIONS: int(200, 1, 100_000),
  HOSTED_MEDIA_MAX_BYTES: int(8 * 1024 * 1024, 1024, 64 * 1024 * 1024),
  HOSTED_MCP_RATE_PER_MINUTE: int(120, 1, 100_000),
  HOSTED_SEND_RATE_PER_MINUTE: int(10, 1, 10_000),
  HOSTED_SEND_RATE_PER_DAY: int(200, 1, 1_000_000),
  HOSTED_PAIRING_RATE_PER_HOUR: int(10, 1, 10_000),
  HOSTED_ACCESS_TOKEN_TTL_SECONDS: int(900, 60, 86_400),
  HOSTED_DATA_ENCRYPTION_KEY: z.string().optional(),
  HOSTED_DATA_ENCRYPTION_KEY_ID: z.string().optional(),
  HOSTED_MESSAGE_RETENTION_DAYS: int(DEFAULT_MESSAGE_RETENTION_DAYS, 1, 3650),
  HOSTED_MAX_STORED_MESSAGES: int(DEFAULT_MAX_STORED_MESSAGES, 1, 1_000_000),
  HOSTED_RETENTION_SWEEP_INTERVAL_SECONDS: int(DEFAULT_RETENTION_SWEEP_INTERVAL_SECONDS, 1, 604_800),
  HOSTED_REQUIRE_EMAIL_VERIFICATION: bool(false),
  HOSTED_EMAIL_PROVIDER: z.preprocess(emptyToUndefined, z.enum(['nightmail', 'smtp', 'log']).optional()),
  HOSTED_EMAIL_FROM: optionalText(),
  NIGHTMAIL_API_KEY: optionalText(),
  NIGHTMAIL_API_URL: optionalText(),
  HOSTED_SMTP_HOST: optionalText(),
  HOSTED_SMTP_PORT: optionalInt(1, 65_535),
  HOSTED_SMTP_SECURE: optionalBool,
  HOSTED_SMTP_USER: optionalText(),
  HOSTED_SMTP_PASS: optionalText(false),
  HOSTED_SMTP_FROM: optionalText(),
  HOSTED_RESET_PASSWORD_EXPIRES_IN: int(3600, 60, 86_400),
  HOSTED_VERIFICATION_EXPIRES_IN: int(3600, 60, 86_400),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
});

export interface SocialProviderConfig {
  clientId: string;
  clientSecret: string;
}

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  pass: string | null;
  from: string;
}

export type EmailProvider = 'nightmail' | 'smtp' | 'log';

export interface NightmailConfig {
  apiKey: string;
  /** API origin without a trailing slash; defaults to https://nightmail.dev. */
  apiUrl: string;
  from: string;
  timeoutMs?: number;
}

export interface EmailConfig {
  provider: EmailProvider;
  /** Null when no SMTP relay is configured. */
  smtp: SmtpConfig | null;
  /** Null when no Nightmail provider is configured. */
  nightmail: NightmailConfig | null;
  /** Non-production only: log email bodies (including links) instead of sending. */
  logLinks: boolean;
  resetTokenTtlSeconds: number;
  verificationTokenTtlSeconds: number;
}

export interface HostedLimits {
  maxSessions: number;
  mediaMaxBytes: number;
  mcpPerMinute: number;
  sendPerMinute: number;
  sendPerDay: number;
  pairingPerHour: number;
}

export interface HostedConfig {
  nodeEnv: string;
  appName: string;
  /** Public origin, no trailing slash, e.g. https://wa.example.com. */
  appUrl: string;
  /** OAuth protected resource identifier (token audience): `<appUrl>/mcp`. */
  resource: string;
  authSecret: string;
  databaseUrl: string;
  databasePoolMax: number;
  host: string;
  port: number;
  dataDir: string;
  transport: 'baileys' | 'fake';
  /** Host header names accepted besides the APP_URL host and loopback names. */
  allowedHosts: string[];
  trustProxy: boolean;
  serveUi: boolean;
  signupEnabled: boolean;
  /** Lower-cased emails or `@domain` entries; empty means anyone may sign up. */
  signupAllowlist: string[];
  dcrEnabled: boolean;
  reconnectOnBoot: boolean;
  accessTokenTtlSeconds: number;
  requireEmailVerification: boolean;
  email: EmailConfig;
  limits: HostedLimits;
  github: SocialProviderConfig | null;
  google: SocialProviderConfig | null;
  /** Master key (keyId + 32-byte key) wrapping each user's random data encryption key. */
  dataEncryption: { key: Buffer; keyId: string; keyVersion: number };
  /** Bounded retention for per-user encrypted message stores. */
  retention: { days: number; maxAgeMs: number; maxMessages: number; sweepIntervalMs: number };
}

export class HostedConfigError extends Error {
  override name = 'HostedConfigError';
}

/** Validate APP_URL: an origin only, HTTPS unless the host is loopback (local development). */
export function normalizeAppUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HostedConfigError(`APP_URL is not a valid URL: ${raw}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new HostedConfigError('APP_URL must not contain credentials, a query, or a fragment');
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new HostedConfigError('APP_URL must be an origin without a path (serve the app at the root of its host)');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new HostedConfigError('APP_URL must use https (http is allowed only for localhost development)');
  }
  return url.origin;
}

function social(id: string | undefined, secret: string | undefined, name: string): SocialProviderConfig | null {
  if (!id && !secret) return null;
  if (!id || !secret) throw new HostedConfigError(`Set both ${name}_CLIENT_ID and ${name}_CLIENT_SECRET, or neither`);
  return { clientId: id, clientSecret: secret };
}

export function loadHostedConfig(env: NodeJS.ProcessEnv = process.env): HostedConfig {
  const parsed = HostedEnv.safeParse(env);
  if (!parsed.success) {
    throw new HostedConfigError(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`).join('; '),
    );
  }
  const e = parsed.data;
  const appUrl = normalizeAppUrl(e.APP_URL);
  let masterKey: Buffer;
  let keyId: string;
  try {
    masterKey = decodeMasterKey(e.HOSTED_DATA_ENCRYPTION_KEY, 'HOSTED_DATA_ENCRYPTION_KEY');
    keyId = validateKeyId(e.HOSTED_DATA_ENCRYPTION_KEY_ID, 'HOSTED_DATA_ENCRYPTION_KEY_ID');
  } catch (error) {
    if (error instanceof DataProtectionError) throw new HostedConfigError(error.message);
    throw error;
  }
  const emailTransport = parseEmailTransport(e);
  if (e.NODE_ENV === 'production' && e.HOSTED_REQUIRE_EMAIL_VERIFICATION && emailTransport.provider === 'log') {
    throw new HostedConfigError(
      'HOSTED_REQUIRE_EMAIL_VERIFICATION=true requires SMTP in production or Nightmail (set HOSTED_EMAIL_PROVIDER=nightmail with NIGHTMAIL_API_KEY and HOSTED_EMAIL_FROM, or configure HOSTED_SMTP_HOST, HOSTED_SMTP_FROM and credentials)',
    );
  }
  return {
    nodeEnv: e.NODE_ENV,
    appName: e.APP_NAME,
    appUrl,
    resource: appUrl + MCP_PATH,
    authSecret: e.BETTER_AUTH_SECRET,
    databaseUrl: e.DATABASE_URL,
    databasePoolMax: e.DATABASE_POOL_MAX,
    host: e.HOST,
    port: e.PORT,
    dataDir: resolve(e.HOSTED_DATA_DIR),
    transport: e.HOSTED_TRANSPORT,
    allowedHosts: e.HOSTED_ALLOWED_HOSTS,
    trustProxy: e.HOSTED_TRUST_PROXY,
    serveUi: e.HOSTED_SERVE_UI,
    signupEnabled: e.HOSTED_SIGNUP_ENABLED,
    signupAllowlist: e.HOSTED_SIGNUP_ALLOWLIST,
    dcrEnabled: e.HOSTED_DCR_ENABLED,
    reconnectOnBoot: e.HOSTED_RECONNECT_ON_BOOT,
    accessTokenTtlSeconds: e.HOSTED_ACCESS_TOKEN_TTL_SECONDS,
    requireEmailVerification: e.HOSTED_REQUIRE_EMAIL_VERIFICATION,
    email: {
      provider: emailTransport.provider,
      smtp: emailTransport.smtp,
      nightmail: emailTransport.nightmail,
      logLinks: e.NODE_ENV !== 'production',
      resetTokenTtlSeconds: e.HOSTED_RESET_PASSWORD_EXPIRES_IN,
      verificationTokenTtlSeconds: e.HOSTED_VERIFICATION_EXPIRES_IN,
    },
    limits: {
      maxSessions: e.HOSTED_MAX_SESSIONS,
      mediaMaxBytes: e.HOSTED_MEDIA_MAX_BYTES,
      mcpPerMinute: e.HOSTED_MCP_RATE_PER_MINUTE,
      sendPerMinute: e.HOSTED_SEND_RATE_PER_MINUTE,
      sendPerDay: e.HOSTED_SEND_RATE_PER_DAY,
      pairingPerHour: e.HOSTED_PAIRING_RATE_PER_HOUR,
    },
    github: social(e.GITHUB_CLIENT_ID, e.GITHUB_CLIENT_SECRET, 'GITHUB'),
    google: social(e.GOOGLE_CLIENT_ID, e.GOOGLE_CLIENT_SECRET, 'GOOGLE'),
    dataEncryption: { key: masterKey, keyId, keyVersion: 1 },
    retention: {
      days: e.HOSTED_MESSAGE_RETENTION_DAYS,
      maxAgeMs: e.HOSTED_MESSAGE_RETENTION_DAYS * 86_400_000,
      maxMessages: e.HOSTED_MAX_STORED_MESSAGES,
      sweepIntervalMs: e.HOSTED_RETENTION_SWEEP_INTERVAL_SECONDS * 1000,
    },
  };
}

/** Whether an email may create an account under the configured allowlist. */
export function isSignupAllowed(config: Pick<HostedConfig, 'signupEnabled' | 'signupAllowlist'>, email: string): boolean {
  if (!config.signupEnabled) return false;
  if (config.signupAllowlist.length === 0) return true;
  const normalized = email.trim().toLowerCase();
  const domain = normalized.slice(normalized.lastIndexOf('@'));
  return config.signupAllowlist.some((entry) => entry === normalized || (entry.startsWith('@') && entry === domain));
}

function parseEmailTransport(e: z.infer<typeof HostedEnv>): {
  provider: EmailProvider;
  smtp: SmtpConfig | null;
  nightmail: NightmailConfig | null;
} {
  const hasSmtp = Boolean(e.HOSTED_SMTP_HOST || e.HOSTED_SMTP_FROM || e.HOSTED_SMTP_USER || e.HOSTED_SMTP_PASS);
  const hasNightmail = Boolean(e.NIGHTMAIL_API_KEY || e.NIGHTMAIL_API_URL);
  let provider = e.HOSTED_EMAIL_PROVIDER;
  if (!provider) {
    if (hasNightmail && hasSmtp) {
      throw new HostedConfigError('Both Nightmail and SMTP settings are present; set HOSTED_EMAIL_PROVIDER to nightmail or smtp');
    }
    if (hasNightmail) provider = 'nightmail';
    else if (hasSmtp) provider = 'smtp';
    else if (e.HOSTED_EMAIL_FROM) {
      throw new HostedConfigError(
        'HOSTED_EMAIL_FROM is set without an email transport; set HOSTED_EMAIL_PROVIDER=nightmail with NIGHTMAIL_API_KEY, or HOSTED_SMTP_HOST for SMTP',
      );
    } else provider = 'log';
  }
  if (provider === 'nightmail') {
    if (hasSmtp) {
      throw new HostedConfigError(
        'HOSTED_EMAIL_PROVIDER=nightmail conflicts with SMTP settings; unset HOSTED_SMTP_* or set HOSTED_EMAIL_PROVIDER=smtp',
      );
    }
    if (!e.NIGHTMAIL_API_KEY) {
      throw new HostedConfigError(
        'NIGHTMAIL_API_KEY is required when HOSTED_EMAIL_PROVIDER=nightmail (create a send-scoped key in the Nightmail dashboard)',
      );
    }
    if (!e.HOSTED_EMAIL_FROM) {
      throw new HostedConfigError(
        'HOSTED_EMAIL_FROM is required when HOSTED_EMAIL_PROVIDER=nightmail (e.g. "WhatsApp MCP <noreply@example.com>")',
      );
    }
    validateFrom(e.HOSTED_EMAIL_FROM, 'HOSTED_EMAIL_FROM');
    return {
      provider,
      smtp: null,
      nightmail: {
        apiKey: e.NIGHTMAIL_API_KEY,
        apiUrl: normalizeNightmailApiUrl(e.NIGHTMAIL_API_URL ?? NIGHTMAIL_DEFAULT_API_URL),
        from: e.HOSTED_EMAIL_FROM,
        timeoutMs: NIGHTMAIL_TIMEOUT_MS,
      },
    };
  }
  if (provider === 'smtp') {
    if (hasNightmail) {
      throw new HostedConfigError(
        'HOSTED_EMAIL_PROVIDER=smtp conflicts with Nightmail settings; unset NIGHTMAIL_API_KEY/NIGHTMAIL_API_URL or set HOSTED_EMAIL_PROVIDER=nightmail',
      );
    }
    const smtp = parseSmtpConfig(e);
    if (!smtp) throw new HostedConfigError('HOSTED_SMTP_HOST is required when HOSTED_EMAIL_PROVIDER=smtp');
    return { provider, smtp, nightmail: null };
  }
  if (hasNightmail) {
    throw new HostedConfigError(
      'HOSTED_EMAIL_PROVIDER=log conflicts with Nightmail settings; unset NIGHTMAIL_* or set HOSTED_EMAIL_PROVIDER=nightmail',
    );
  }
  if (hasSmtp) {
    throw new HostedConfigError(
      'HOSTED_EMAIL_PROVIDER=log conflicts with SMTP settings; unset HOSTED_SMTP_* or set HOSTED_EMAIL_PROVIDER=smtp',
    );
  }
  return { provider: 'log', smtp: null, nightmail: null };
}

function validateFrom(from: string, name: string): void {
  if (!from.includes('@')) throw new HostedConfigError(`${name} must be an email address (optionally with a display name)`);
}

function normalizeNightmailApiUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HostedConfigError('NIGHTMAIL_API_URL is not a valid URL (default https://nightmail.dev)');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new HostedConfigError('NIGHTMAIL_API_URL must not contain credentials, a query, or a fragment');
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new HostedConfigError('NIGHTMAIL_API_URL must be an origin without a path (default https://nightmail.dev)');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new HostedConfigError('NIGHTMAIL_API_URL must use https (http is allowed only for localhost development)');
  }
  return url.origin;
}

function parseSmtpConfig(e: z.infer<typeof HostedEnv>): SmtpConfig | null {
  const host = e.HOSTED_SMTP_HOST;
  const from = e.HOSTED_SMTP_FROM ?? e.HOSTED_EMAIL_FROM;
  const user = e.HOSTED_SMTP_USER;
  const pass = e.HOSTED_SMTP_PASS;
  if (!host) {
    if (from || user || pass) {
      throw new HostedConfigError('HOSTED_SMTP_HOST is required when HOSTED_SMTP_FROM, HOSTED_SMTP_USER, or HOSTED_SMTP_PASS is set');
    }
    return null;
  }
  if (!from) throw new HostedConfigError('HOSTED_SMTP_FROM (or HOSTED_EMAIL_FROM) is required when HOSTED_SMTP_HOST is set');
  if (!from.includes('@')) throw new HostedConfigError('HOSTED_SMTP_FROM must be an email address (optionally with a display name)');
  if (Boolean(user) !== Boolean(pass)) {
    throw new HostedConfigError('Set both HOSTED_SMTP_USER and HOSTED_SMTP_PASS, or neither');
  }
  const port = e.HOSTED_SMTP_PORT ?? 587;
  const secure = e.HOSTED_SMTP_SECURE === undefined ? port === 465 : e.HOSTED_SMTP_SECURE === 'true' || e.HOSTED_SMTP_SECURE === '1';
  return { host, port, secure, user: user ?? null, pass: pass ?? null, from };
}
