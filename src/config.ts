import { resolve } from 'node:path';
import { z } from 'zod';
import { DataProtectionError, decodeMasterKey, validateKeyId } from './security/crypto.js';

/** Default cap for media the server accepts to send (base64 or URL download). */
export const DEFAULT_MEDIA_MAX_BYTES = 16 * 1024 * 1024;

/** Default bounded retention for the encrypted message store. */
export const DEFAULT_MESSAGE_RETENTION_DAYS = 30;
export const DEFAULT_MAX_STORED_MESSAGES = 10_000;
export const DEFAULT_RETENTION_SWEEP_INTERVAL_SECONDS = 3600;

const int = (fallback: number, min: number, max: number) => z.coerce.number().int().min(min).max(max).default(fallback);

const booleanFromEnv = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((value) => value === 'true' || value === '1');

const csv = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean),
  );

const ServeEnv = z.object({
  WHATSAPP_MCP_TOKEN: z
    .string({ error: 'WHATSAPP_MCP_TOKEN is required (generate one with: openssl rand -hex 32)' })
    .min(32, 'WHATSAPP_MCP_TOKEN must be at least 32 characters'),
  WHATSAPP_MCP_HOST: z.string().min(1).default('127.0.0.1'),
  WHATSAPP_MCP_PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  WHATSAPP_MCP_ALLOWED_HOSTS: csv,
  WHATSAPP_MCP_TRANSPORT: z.enum(['fake', 'baileys']).default('baileys'),
  WHATSAPP_MCP_DATA_DIR: z.string().min(1).default('./data'),
  WHATSAPP_MCP_READ_ONLY: booleanFromEnv,
  WHATSAPP_MCP_MEDIA_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1024, 'WHATSAPP_MCP_MEDIA_MAX_BYTES must be at least 1024')
    .max(100 * 1024 * 1024, 'WHATSAPP_MCP_MEDIA_MAX_BYTES must be at most 104857600 (100 MiB)')
    .default(DEFAULT_MEDIA_MAX_BYTES),
  WHATSAPP_MCP_DATA_ENCRYPTION_KEY: z.string().optional(),
  WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID: z.string().optional(),
  WHATSAPP_MCP_MESSAGE_RETENTION_DAYS: int(DEFAULT_MESSAGE_RETENTION_DAYS, 1, 3650),
  WHATSAPP_MCP_MAX_STORED_MESSAGES: int(DEFAULT_MAX_STORED_MESSAGES, 1, 1_000_000),
  WHATSAPP_MCP_RETENTION_SWEEP_INTERVAL_SECONDS: int(DEFAULT_RETENTION_SWEEP_INTERVAL_SECONDS, 1, 604_800),
});

export interface Config {
  token: string;
  host: string;
  port: number;
  /** Host header names accepted in addition to localhost names. */
  allowedHosts: string[];
  transport: 'fake' | 'baileys';
  dataDir: string;
  readOnly: boolean;
  /** Largest media file whatsapp_send_media accepts, in bytes. */
  mediaMaxBytes: number;
  /** Master key (keyId + 32-byte key) that wraps each user's random data encryption key. */
  dataEncryption: { key: Buffer; keyId: string; keyVersion: number };
  /** Bounded retention for the encrypted message store. */
  retention: { days: number; maxAgeMs: number; maxMessages: number; sweepIntervalMs: number };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = ServeEnv.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((issue) => issue.message).join('; '));
  }
  const e = parsed.data;
  let masterKey: Buffer;
  let keyId: string;
  try {
    masterKey = decodeMasterKey(e.WHATSAPP_MCP_DATA_ENCRYPTION_KEY, 'WHATSAPP_MCP_DATA_ENCRYPTION_KEY');
    keyId = validateKeyId(e.WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID, 'WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID');
  } catch (error) {
    if (error instanceof DataProtectionError) throw new ConfigError(error.message);
    throw error;
  }
  return {
    token: e.WHATSAPP_MCP_TOKEN,
    host: e.WHATSAPP_MCP_HOST,
    port: e.WHATSAPP_MCP_PORT,
    allowedHosts: e.WHATSAPP_MCP_ALLOWED_HOSTS,
    transport: e.WHATSAPP_MCP_TRANSPORT,
    dataDir: resolve(e.WHATSAPP_MCP_DATA_DIR),
    readOnly: e.WHATSAPP_MCP_READ_ONLY,
    mediaMaxBytes: e.WHATSAPP_MCP_MEDIA_MAX_BYTES,
    dataEncryption: { key: masterKey, keyId, keyVersion: 1 },
    retention: {
      days: e.WHATSAPP_MCP_MESSAGE_RETENTION_DAYS,
      maxAgeMs: e.WHATSAPP_MCP_MESSAGE_RETENTION_DAYS * 86_400_000,
      maxMessages: e.WHATSAPP_MCP_MAX_STORED_MESSAGES,
      sweepIntervalMs: e.WHATSAPP_MCP_RETENTION_SWEEP_INTERVAL_SECONDS * 1000,
    },
  };
}

export interface BridgeConfig {
  url: URL;
  token: string;
}

export function loadBridgeConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const url = env.WHATSAPP_MCP_URL ?? 'http://127.0.0.1:8787/mcp';
  const token = env.WHATSAPP_MCP_TOKEN;
  if (!token) throw new ConfigError('WHATSAPP_MCP_TOKEN is required for the stdio bridge');
  try {
    return { url: new URL(url), token };
  } catch {
    throw new ConfigError(`WHATSAPP_MCP_URL is not a valid URL: ${url}`);
  }
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}
