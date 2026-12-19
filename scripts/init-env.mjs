#!/usr/bin/env node
// Create .env (self-hosted single-user server) or hosted/.env (--hosted) with generated secrets.
// Refuses to overwrite an existing file and never prints generated values.
//
//   pnpm init:env           # or: node scripts/init-env.mjs
//   pnpm init:env:hosted    # or: node scripts/init-env.mjs --hosted
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const hosted = process.argv.includes('--hosted');
const root = process.cwd();
const examplePath = resolve(root, hosted ? 'hosted/.env.example' : '.env.example');
const outPath = resolve(root, hosted ? 'hosted/.env' : '.env');
const exampleLabel = relative(root, examplePath);
const outLabel = relative(root, outPath);

if (!existsSync(examplePath)) fail(`missing ${exampleLabel}; run from the repository root`);
if (existsSync(outPath)) fail(`${outLabel} already exists; refusing to overwrite (delete it first to generate a new one)`);

const secrets = hosted
  ? {
      BETTER_AUTH_SECRET: randomBytes(48).toString('base64'),
      POSTGRES_PASSWORD: randomBytes(24).toString('hex'),
      HOSTED_DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    }
  : {
      WHATSAPP_MCP_TOKEN: randomBytes(32).toString('hex'),
      WHATSAPP_MCP_DATA_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    };

let text = readFileSync(examplePath, 'utf8');
for (const [key, value] of Object.entries(secrets)) {
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  if (!pattern.test(text)) fail(`${key} not found in ${exampleLabel}`);
  text = text.replace(pattern, `${key}=${value}`);
}

writeFileSync(outPath, text, { mode: 0o600 });
chmodSync(outPath, 0o600);
console.log(`Wrote ${outLabel} (mode 600) with generated secrets.`);
if (hosted) {
  console.log('Next: set APP_URL and DOMAIN (and the email provider settings you want) in hosted/.env.');
  console.log('Back up BETTER_AUTH_SECRET, POSTGRES_PASSWORD, and HOSTED_DATA_ENCRYPTION_KEY separately; never commit hosted/.env.');
} else {
  console.log('Next: start the server with `docker compose up -d --build` (or `pnpm start`).');
  console.log('Back up WHATSAPP_MCP_DATA_ENCRYPTION_KEY separately from the data volume; losing it makes encrypted data unrecoverable.');
  console.log('Never commit .env.');
}

function fail(message) {
  console.error(`error: ${message}`);
  process.exit(1);
}
