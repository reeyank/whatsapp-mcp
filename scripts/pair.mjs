#!/usr/bin/env node
// Link the running server to WhatsApp from a terminal. See docs/hosting.md#first-time-pairing.
//
//   pnpm pair                          # QR code drawn in the terminal
//   pnpm pair --phone 15551234567      # 8-character code to type on the phone instead
//
// Talks to WHATSAPP_MCP_URL with WHATSAPP_MCP_TOKEN through the normal MCP tools. Writes nothing to disk.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import QRCode from 'qrcode';

const url = new URL(process.env.WHATSAPP_MCP_URL ?? 'http://127.0.0.1:8787/mcp');
const token = process.env.WHATSAPP_MCP_TOKEN;
const phoneIndex = process.argv.indexOf('--phone');
const phoneNumber = phoneIndex > 0 ? process.argv[phoneIndex + 1]?.replace(/\D/g, '') : undefined;
const timeoutMs = Number(process.env.PAIR_TIMEOUT_SECONDS ?? 180) * 1000;
if (!token) fail('WHATSAPP_MCP_TOKEN is not set (run with --env-file=.env or export it)');
if (phoneIndex > 0 && !phoneNumber) fail('--phone needs digits with country code, e.g. --phone 15551234567');

const client = new Client({ name: 'whatsapp-mcp-pair', version: '0.1.0' });
await client
  .connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${token}` } } }))
  .catch((error) => fail(`cannot reach ${url} (${error.cause?.code ?? error.message}); is the server running and the token right?`));

const call = async (name, args = {}) => {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) fail(`${name}: ${result.content?.map((c) => c.text).join(' ')}`);
  return result.structuredContent;
};
const start = () => call('whatsapp_start_pairing', phoneNumber ? { method: 'phone_code', phoneNumber } : { method: 'qr' });

let { status } = await call('whatsapp_get_status');
if (status.state === 'connected') done(status);

const started = await start();
if (!started.challenge) done(started.status);
let shown = await show(started.challenge);

const deadline = Date.now() + timeoutMs;
while (Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  ({ status } = await call('whatsapp_get_status'));
  if (status.state === 'connected') done(status);
  if (status.state === 'logged_out') fail(`pairing ended: ${status.lastError ?? 'logged out'}`);
  if (status.state === 'disconnected') {
    // The unpaired session gave up (QR codes ran out). Start a fresh one.
    log(`session expired (${status.lastError ?? 'disconnected'}); requesting a new challenge`);
    const again = await start();
    if (!again.challenge) {
      if (again.status.state === 'connected') done(again.status);
      continue;
    }
    shown = await show(again.challenge);
    continue;
  }
  if (status.pairing && challengeKey(status.pairing) !== shown) shown = await show(status.pairing);
}
fail('timed out waiting for the phone to link; run the script again');

async function show(challenge) {
  if (challenge.method === 'phone_code') {
    log(`Pairing code: ${challenge.code}  (expires ${challenge.expiresAt})`);
    log('On the phone: WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead.');
  } else {
    process.stderr.write(await QRCode.toString(challenge.qr, { type: 'terminal', small: true, errorCorrectionLevel: 'M' }));
    log(`Scan with WhatsApp > Settings > Linked devices > Link a device (expires ${challenge.expiresAt}).`);
  }
  log('Waiting for the phone...');
  return challengeKey(challenge);
}

function challengeKey(challenge) {
  return challenge.method === 'qr' ? challenge.qr : challenge.code;
}

function done(finalStatus) {
  const who = finalStatus.account ? ` as ${finalStatus.account.name ?? finalStatus.account.id}` : '';
  log(`Connected${who}. The session is stored in the server's data dir (auth/).`);
  process.exit(0);
}

function fail(message) {
  log(`error: ${message}`);
  process.exit(1);
}

function log(message) {
  process.stderr.write(`[pair] ${message}\n`);
}
