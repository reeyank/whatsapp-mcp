import { resolve } from 'node:path';
import { z } from 'zod';

/** Default cap for media the server accepts to send (base64 or URL download). */
export const DEFAULT_MEDIA_MAX_BYTES = 16 * 1024 * 1024;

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
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = ServeEnv.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((issue) => issue.message).join('; '));
  }
  const e = parsed.data;
  return {
    token: e.WHATSAPP_MCP_TOKEN,
    host: e.WHATSAPP_MCP_HOST,
    port: e.WHATSAPP_MCP_PORT,
    allowedHosts: e.WHATSAPP_MCP_ALLOWED_HOSTS,
    transport: e.WHATSAPP_MCP_TRANSPORT,
    dataDir: resolve(e.WHATSAPP_MCP_DATA_DIR),
    readOnly: e.WHATSAPP_MCP_READ_ONLY,
    mediaMaxBytes: e.WHATSAPP_MCP_MEDIA_MAX_BYTES,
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
