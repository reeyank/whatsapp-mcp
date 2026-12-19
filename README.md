# WhatsApp MCP

**WhatsApp MCP connects your personal WhatsApp to Claude, Codex, OpenCode, and any MCP client.** Use the hosted service at [whatsapp.reeyan.md](https://whatsapp.reeyan.md), or self-host the same server with Docker.

<p align="center">
  <a href="https://whatsapp.reeyan.md">
    <img src="docs/assets/hero.png" alt="WhatsApp MCP landing page: Connect your client, with the copyable MCP URL https://whatsapp.reeyan.md/mcp and tabs for Codex, Claude Code, Claude, OpenCode, and other clients" width="100%">
  </a>
</p>

[![CI](https://github.com/reeyank/whatsapp-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/reeyank/whatsapp-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

## Highlights

- **Hosted or self-hosted:** use [whatsapp.reeyan.md](https://whatsapp.reeyan.md) in about two minutes, or run the same server yourself with Docker Compose or Node.
- **11 MCP tools** for connection status, pairing, chats, contacts, message history, full-text search, message context, text/media sending, and media downloads.
- **Any MCP client:** Claude Code, Claude (web, desktop, mobile), Codex, OpenCode, Capy, and other remote MCP clients; a stdio bridge covers local-only clients.
- **OAuth 2.1 for hosted clients:** clients register themselves (Client ID Metadata Documents, with Dynamic Client Registration fallback), receive scoped short-lived tokens, and appear in the dashboard for revocation. Self-hosted uses one static bearer token.
- **Encrypted at rest, bounded by default:** hosted and self-hosted share one envelope-encryption implementation (AES-256-GCM, per-user data keys wrapped by an environment master key) and default retention of 30 days / 10,000 messages per user.
- **Email/password hosted accounts:** Better Auth accounts with optional email verification and password reset over Nightmail or SMTP; no social sign-in. Sending is off by default and requires both a dashboard toggle and the `whatsapp:send` scope.
- **Small, inspectable surface:** TypeScript on Node 24+, the official MCP SDK, Baileys, built-in `node:sqlite`, and a single-container Compose file with a loopback-only port, non-root user, dropped capabilities, and health checks.

## Use hosted

[whatsapp.reeyan.md](https://whatsapp.reeyan.md) is the public hosted service. Accounts use **email and password only**; there is no GitHub or Google sign-in.

1. **Create an account** at [whatsapp.reeyan.md/sign-up](https://whatsapp.reeyan.md/sign-up). If the service requires email verification, click the emailed link before signing in. Forgot password sends a single-use reset link when email delivery is configured.
2. **Link WhatsApp** from the dashboard: choose **Link WhatsApp**, then on your phone open WhatsApp → Settings (or ⋮ on Android) → **Linked devices → Link a device** and scan the QR code. You can also choose **Use a phone code** and type the 8-character code under **Link with phone number instead**. History sync starts once connected.
3. **Connect a client** to `https://whatsapp.reeyan.md/mcp`. Hosted uses OAuth 2.1, so there is no client API key to create or paste: each client registers itself and opens a browser consent screen where you approve `whatsapp:read` and, optionally, `whatsapp:send`. Every connected client and grant is listed in **Dashboard → Clients**, where you can revoke it.
4. **Turn on sending only if you want it.** New accounts are read-only. Enable **Allow sending** in **Dashboard → Permissions**, then make sure the client's grant includes `whatsapp:send` (re-authenticate if you unticked it).

**Claude shortcut:** [Add to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=WhatsApp%20MCP&connectorUrl=https%3A%2F%2Fwhatsapp.reeyan.md%2Fmcp) opens Claude with `WhatsApp MCP` and `https://whatsapp.reeyan.md/mcp` prefilled. Confirm **Add/Connect**, then sign in and authorize. Or add a custom connector manually in **Settings → Connectors → Add custom connector** with URL `https://whatsapp.reeyan.md/mcp`.

Hosted docs cover the [quickstart](https://whatsapp.reeyan.md/docs#quickstart), [client setup](https://whatsapp.reeyan.md/docs#clients), [security](https://whatsapp.reeyan.md/docs#security), [tools reference](https://whatsapp.reeyan.md/docs#tools), and [limitations](https://whatsapp.reeyan.md/docs#limitations). Hosted architecture, deployment, backups, the dashboard API, and configuration are in [docs/hosted-architecture.md](docs/hosted-architecture.md).

## Self-host

Run the single-user server on your own machine with Docker Compose or Node. You need Docker with Compose v2.24+ for the container route; the setup and pairing helpers use Node.js 24+ and pnpm 9 (`corepack enable` picks up the pinned `pnpm@9.15.9`).

### Quick start (Docker Compose)

```bash
git clone https://github.com/reeyank/whatsapp-mcp.git
cd whatsapp-mcp
pnpm install --frozen-lockfile
pnpm init:env                 # creates .env (mode 600) with WHATSAPP_MCP_TOKEN + WHATSAPP_MCP_DATA_ENCRYPTION_KEY
docker compose up -d --build
curl http://127.0.0.1:8787/healthz
pnpm pair                     # scan the QR drawn in the terminal once; or: pnpm pair --phone 15551234567
```

Prefer to fill `.env` yourself? `cp .env.example .env && chmod 600 .env`, then set `WHATSAPP_MCP_TOKEN` (`openssl rand -hex 32`) and `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` (`openssl rand -base64 32`). If you pair through an MCP client instead of `pnpm pair`, you can skip the local `pnpm install`; the Docker container only needs the filled `.env`. The pairing helper works with either the Node or Docker server because the port is published on the host.

### Bare metal (Node)

```bash
pnpm install --frozen-lockfile && pnpm build
pnpm init:env                 # or copy .env.example to .env and fill in both secrets
pnpm start                    # http://127.0.0.1:8787/mcp, state in ./data
```

`pnpm dev` runs the server from source with reload; `pnpm stdio` starts the stdio bridge (it relays to the running HTTP server instead of opening a second WhatsApp session).

> **Back up `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` separately.** On first start the server creates a random per-dataset data key wrapped by this master key in `data/key.json` and uses it for `whatsapp.db` and `auth/`. Missing or invalid keys fail startup; a wrong key, tampered data, or a missing `key.json` fails closed. Keep `.env` mode `600` and out of git. Losing the key makes the encrypted data and backups unrecoverable.

The Compose file publishes `127.0.0.1:${WHATSAPP_MCP_PORT:-8787}:8787` only, runs as the non-root `node` user with `no-new-privileges` and all capabilities dropped, and keeps state in the named volume `whatsapp-mcp_whatsapp-data` at `/data` (bare metal uses `./data`). State is `key.json` (wrapped data key), encrypted `auth/` (Baileys linked-device credentials), encrypted `whatsapp.db`, and optional `media/` download files (plaintext). Default retention is **30 days / 10,000 stored messages**, swept at startup, every 3600 seconds, and after writes; override with `WHATSAPP_MCP_MESSAGE_RETENTION_DAYS`, `WHATSAPP_MCP_MAX_STORED_MESSAGES`, and `WHATSAPP_MCP_RETENTION_SWEEP_INTERVAL_SECONDS`.

Stop the server before backing up SQLite, back up `./data` or the `whatsapp-mcp_whatsapp-data` volume, and store the master key separately from the archive. Restore with the same key and key id; a different key fails closed. Full setup, configuration, [backup/restore commands](docs/hosting.md#backups-and-restore), remote access (Tailscale Serve/Funnel or Cloudflare Tunnel with `WHATSAPP_MCP_ALLOWED_HOSTS`), pairing, migration, and troubleshooting are in [docs/hosting.md](docs/hosting.md). Set `WHATSAPP_MCP_READ_ONLY=true` to hide the send tools from every client, and never bind the host port to `0.0.0.0`.

### Self-host the multi-user stack (optional)

The `hosted/` workspace package is the full multi-tenant product this repo also ships: Next.js UI, Better Auth email/password accounts, OAuth 2.1 for MCP clients, Postgres, one isolated WhatsApp session per user, and the dashboard API. Run your own instance:

```bash
pnpm init:env:hosted          # creates hosted/.env (mode 600) with BETTER_AUTH_SECRET, POSTGRES_PASSWORD, HOSTED_DATA_ENCRYPTION_KEY
# edit hosted/.env: set APP_URL=https://<domain>, DOMAIN=<domain>, and the email provider settings
docker compose -f hosted/compose.yaml --profile tls up -d --build
curl -fsS https://<domain>/healthz
```

Or copy `hosted/.env.example` to `hosted/.env`, `chmod 600 hosted/.env`, and fill in the secrets yourself: `BETTER_AUTH_SECRET` (`openssl rand -base64 48`), `POSTGRES_PASSWORD` (`openssl rand -hex 24`), and `HOSTED_DATA_ENCRYPTION_KEY` (`openssl rand -base64 32`).

**Email delivery (password reset and optional verification).** Account auth is email/password only; there is no social sign-in. Configure one provider:

- **Nightmail (native, recommended):** verify your sending domain in the Nightmail dashboard, create a lasting workspace API key with send permission limited to that domain, then set `HOSTED_EMAIL_PROVIDER=nightmail`, `NIGHTMAIL_API_KEY`, and `HOSTED_EMAIL_FROM` (for example `WhatsApp MCP <noreply@example.com>`).
- **Generic SMTP:** set `HOSTED_EMAIL_PROVIDER=smtp`, `HOSTED_SMTP_HOST`, `HOSTED_SMTP_PORT`, `HOSTED_SMTP_SECURE`, `HOSTED_SMTP_USER`, `HOSTED_SMTP_PASS`, and `HOSTED_SMTP_FROM` (or `HOSTED_EMAIL_FROM`). This works with any SMTP relay, including Resend's SMTP endpoint (`smtp.resend.com`, port 465, user `resend`, password = your Resend API key, sender on a verified domain). Publish SPF/DKIM for the sending domain. Port 587 uses STARTTLS; 465 uses implicit TLS.

Without an email provider, production password-reset and verification requests return `503 email_unavailable`, and `HOSTED_REQUIRE_EMAIL_VERIFICATION=true` is a startup error (local development logs the links instead). Leave verification optional unless you want sign-in gated on clicking the emailed link.

Migrations and encrypted-userdata preflight run at every boot; run exactly one `app` replica because WhatsApp sessions and rate limits live in the process. Back up both named volumes (`pgdata` with `pg_dump`; `userdata` while the app is stopped) and keep `HOSTED_DATA_ENCRYPTION_KEY` and `BETTER_AUTH_SECRET` backed up separately — `userdata` is ciphertext that becomes unrecoverable if the master key is lost, and restoring under a different key fails closed. Full deployment runbook, environment reference, backup/restore commands, and API documentation: [docs/hosted-architecture.md](docs/hosted-architecture.md).

## Supported MCP clients

| Client | Hosted (`https://whatsapp.reeyan.md/mcp`, OAuth 2.1) | Self-hosted (`http://127.0.0.1:8787/mcp`, bearer token) |
| --- | --- | --- |
| Claude Code | `claude mcp add` + `/mcp` → Authenticate | `claude mcp add` with `Authorization: Bearer ${WHATSAPP_MCP_TOKEN}` header |
| Claude (web, desktop, mobile) | [Add to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=WhatsApp%20MCP&connectorUrl=https%3A%2F%2Fwhatsapp.reeyan.md%2Fmcp) or custom connector | Custom connector with API key sign-in over public HTTPS, or local stdio bridge on desktop |
| Codex | `codex mcp add` + `codex mcp login whatsapp` | `codex mcp add` with `--bearer-token-env-var WHATSAPP_MCP_TOKEN` |
| OpenCode | remote server in `opencode.json` + `opencode mcp auth whatsapp` | remote server with bearer header + `"oauth": false` |
| Capy | Settings → MCP & plugins: Streamable HTTP, OAuth, Owner Only you | Streamable HTTP with API key header over a public HTTPS URL, or stdio on device threads |
| Other remote clients | Endpoint + OAuth discovery metadata | Endpoint + `Authorization: Bearer` header |
| Stdio-only clients | HTTP-to-stdio bridge such as `mcp-remote` | `whatsapp-mcp stdio` bridge |

### Hosted configs (OAuth, no API keys)

Use `https://whatsapp.reeyan.md/mcp`. Each client signs in through the browser and gets its own scoped grant; there is no token or header to paste.

**Claude Code**

```bash
claude mcp add --transport http --scope user whatsapp https://whatsapp.reeyan.md/mcp
# then run /mcp in Claude Code, choose whatsapp -> Authenticate, and approve in the browser
```

**Claude (web, desktop, mobile):** use [Add to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=WhatsApp%20MCP&connectorUrl=https%3A%2F%2Fwhatsapp.reeyan.md%2Fmcp), or **Settings → Connectors → Add custom connector** with name `WhatsApp MCP` and URL `https://whatsapp.reeyan.md/mcp`. Cloud connectors require a public HTTPS URL on port 443.

**Codex**

```bash
codex mcp add whatsapp --url https://whatsapp.reeyan.md/mcp
codex mcp login whatsapp
```

If your Codex version does not provide `codex mcp login`, start a session and follow the sign-in prompt. Optional read-only override in `~/.codex/config.toml`:

```toml
[mcp_servers.whatsapp]
url = "https://whatsapp.reeyan.md/mcp"
disabled_tools = ["whatsapp_send_text", "whatsapp_send_media"]
```

**OpenCode** (`opencode.json` or `~/.config/opencode/opencode.json`; older releases nest servers directly under `mcp`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "whatsapp": {
        "type": "remote",
        "url": "https://whatsapp.reeyan.md/mcp"
      }
    }
  }
}
```

Then run `opencode mcp auth whatsapp` if your version provides it, or let OpenCode trigger OAuth on first connect. Check with `/mcps` in the TUI.

**Capy:** open **Settings → MCP & plugins**, add an **MCP server** with Transport **Streamable HTTP**, URL `https://whatsapp.reeyan.md/mcp`, Key `whatsapp`, Authentication **OAuth**, and Owner **Only you** (an organization server would give every member your WhatsApp). Choose **Connect**, approve in the browser, then **Test**.

**Other clients:** any client that implements MCP authorization can use the endpoint directly. Discovery metadata lives at `https://whatsapp.reeyan.md/.well-known/oauth-protected-resource` and `https://whatsapp.reeyan.md/.well-known/oauth-authorization-server`; registration uses Client ID Metadata Documents with Dynamic Client Registration as a fallback, and the grant is authorization code + PKCE. Stdio-only clients need an HTTP-to-stdio bridge such as `mcp-remote`. Full hosted steps and troubleshooting: [whatsapp.reeyan.md/docs#clients](https://whatsapp.reeyan.md/docs#clients).

### Self-hosted configs (static bearer token)

The examples assume the server is at `http://127.0.0.1:8787/mcp` and the same token from `.env` is exported as `WHATSAPP_MCP_TOKEN`. For a remote client, swap in your tunnel URL and add that hostname to `WHATSAPP_MCP_ALLOWED_HOSTS` on the server.

**Claude Code**

```bash
export WHATSAPP_MCP_TOKEN=...
claude mcp add --transport http --scope user whatsapp http://127.0.0.1:8787/mcp \
  --header 'Authorization: Bearer ${WHATSAPP_MCP_TOKEN}'
```

**Codex**

```bash
codex mcp add whatsapp --url http://127.0.0.1:8787/mcp --bearer-token-env-var WHATSAPP_MCP_TOKEN
```

**OpenCode**

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "whatsapp": {
        "type": "remote",
        "url": "http://127.0.0.1:8787/mcp",
        "oauth": false,
        "headers": {
          "Authorization": "Bearer {env:WHATSAPP_MCP_TOKEN}"
        }
      }
    }
  }
}
```

**Claude Desktop and stdio-only clients** use the bridge (`whatsapp-mcp stdio`), which relays to the running HTTP server:

```bash
node --env-file=/ABSOLUTE/PATH/TO/whatsapp-mcp/.env /ABSOLUTE/PATH/TO/whatsapp-mcp/dist/cli.js stdio
```

Use absolute paths in GUI client configs (`which node` shows your Node binary). claude.ai custom connectors accept the token through their **API key** sign-in (`Authorization: Bearer`) but need a public HTTPS URL on port 443. Capy can use a public HTTPS URL with API-key headers or the stdio command on device threads. Copy-paste configuration for Claude Desktop, claude.ai, Capy, and every client, including verification notes, is in [docs/clients.md](docs/clients.md).

## Tools

Read tools are always listed. Send tools are hidden in read-only mode (hosted: **Allow sending** off or the client's grant lacks `whatsapp:send`; self-hosted: `WHATSAPP_MCP_READ_ONLY=true`). Full input/output schemas are in [docs/contract.md](docs/contract.md) and the [hosted tools reference](https://whatsapp.reeyan.md/docs#tools).

| Tool | Access | What it does |
| --- | --- | --- |
| `whatsapp_get_status` | read | Connection state and linked account |
| `whatsapp_start_pairing` | admin | Link the account with a QR code (payload plus PNG block) or an 8-character phone code |
| `whatsapp_logout` | admin | Unlink and delete the session (`confirm: true`) |
| `whatsapp_list_chats` | read | Chats by recent activity, filterable and paginated |
| `whatsapp_search_contacts` | read | Resolve a person by name, push name, or phone digits |
| `whatsapp_list_messages` | read | Page through one chat, newest first |
| `whatsapp_search_messages` | read | Full-text search across chats (phrases, `prefix*`) |
| `whatsapp_get_message` | read | One message with context and its quoted message |
| `whatsapp_send_text` | send | Send or reply with text |
| `whatsapp_send_media` | send | Send image, video, audio, voice, document, or sticker from base64 or a public URL |
| `whatsapp_download_media` | read | Fetch an attachment inline (images also as an image block) or save it under `data/media/` on self-hosted |

## How it works

```mermaid
flowchart LR
  subgraph Hosted["Use hosted: whatsapp.reeyan.md"]
    HC["MCP client<br/>Claude / Codex / OpenCode / Capy"] -->|"HTTPS + OAuth 2.1"| HApp["Hosted app (one Node process)<br/>Better Auth + /mcp + Next.js UI"]
    Browser["Browser<br/>email/password account + dashboard"] --> HApp
    HApp --> PG[("PostgreSQL<br/>accounts, sessions, OAuth")]
    HApp --> HData[("userdata volume<br/>users/id/: key.json + encrypted auth/ + whatsapp.db")]
  end
  subgraph Self["Self-host: Docker Compose or Node"]
    SC["MCP client or stdio bridge"] -->|"HTTP + bearer token"| SApp["whatsapp-mcp serve<br/>127.0.0.1:8787/mcp"]
    SApp --> SData[("data/ or volume<br/>key.json + encrypted auth/ + whatsapp.db")]
  end
  HApp -->|"Baileys WebSocket"| WA[("WhatsApp<br/>linked device")]
  SApp -->|"Baileys WebSocket"| WA
  HApp -.->|"Nightmail or SMTP email<br/>reset + verification"| Mail["Account email"]
```

Both paths use the same TypeScript code: the official MCP SDK over Streamable HTTP, Baileys for the linked-device transport, built-in `node:sqlite` with the shared `src/security/` envelope store, and the same 11-tool contract. The self-hosted server exposes `/mcp` with bearer auth, `/healthz`, and an optional stdio bridge. The hosted app adds Better Auth email/password accounts, OAuth 2.1 for MCP clients, Postgres for identity/OAuth/settings, per-user encrypted WhatsApp state, and the Next.js UI in one long-running process. Details: [docs/architecture.md](docs/architecture.md) and [docs/hosted-architecture.md](docs/hosted-architecture.md).

## Security, privacy, and retention

### Encryption at rest (both paths)

The standalone server and the hosted service share one envelope-encryption implementation in `src/security/`. Each hosted user (or the single self-hosted dataset, id `self-hosted`) gets a random 32-byte data-encryption key stored wrapped with AES-256-GCM under the environment master key (`HOSTED_DATA_ENCRYPTION_KEY` or `WHATSAPP_MCP_DATA_ENCRYPTION_KEY`) in `key.json`. Message-store fields (chats, contacts, message text/captions/media metadata, raw payloads, ids, senders, status) and Baileys linked-device credentials/Signal keys are stored as AES-256-GCM ciphertext with fresh random nonces and AAD. Search stays functional through keyed HMAC token hashes and blind indexes with candidate matching in memory; SQLite still stores timestamps, row ids, token hashes, and schema metadata in plaintext. Missing or invalid keys fail startup, and a wrong key, tampered data, or missing `key.json` fails closed. Existing plaintext data is migrated automatically and idempotently at startup. Back up the master key separately from the data volume or backups; losing it makes them unrecoverable. Envelope fields include key ids/versions for a future rotation tool, but no rewrap tool ships yet—changing the env key or key id without re-wrapping fails closed, so keep the original key.

Encryption at rest does **not** protect against a compromised running host or process (it decrypts data in memory to answer tool calls), anyone who also holds the master key and the volume/backups, or traffic after TLS termination. There is no client-to-server end-to-end encryption claim beyond WhatsApp's own E2E to the linked device. Hosted never persists downloaded media; self-hosted `whatsapp_download_media` can still write requested files to `media/` in plaintext (owner-only files), so protect or delete that directory separately.

### Retention (both paths)

Default bounded retention is **30 days and 10,000 stored messages** per user/dataset, with cleanup every 3600 seconds: `WHATSAPP_MCP_MESSAGE_RETENTION_DAYS`, `WHATSAPP_MCP_MAX_STORED_MESSAGES`, and `WHATSAPP_MCP_RETENTION_SWEEP_INTERVAL_SECONDS` (or `HOSTED_MESSAGE_RETENTION_DAYS`, `HOSTED_MAX_STORED_MESSAGES`, `HOSTED_RETENTION_SWEEP_INTERVAL_SECONDS`). Cleanup runs at startup, on each periodic sweep, and after writes; expired or over-cap messages and their search tokens are deleted with `secure_delete`, and startup/sweeps vacuum and checkpoint the database. Chat and contact metadata remains until overwritten or the data directory is wiped. On hosted, **Unlink** deletes the user's directory (wrapped key, encrypted credentials, encrypted message store) and turns sending off; **Delete account** also erases the account, sessions, OAuth clients/tokens/consents, and all stored WhatsApp data. On self-hosted, `whatsapp_logout` unlinks and deletes `auth/`, but stored messages remain in `data/` until retention or manual deletion.

### Hosted access controls

- **Accounts:** email and password only (no GitHub or Google sign-in), 10–128 character passwords hashed by Better Auth, HttpOnly/SameSite cookies, 7-day sessions refreshed daily. Email verification is optional for the operator. Password-reset links are single-use and expire in 1 hour; a reset revokes all sessions, OAuth tokens, and client consents, so clients must re-authorize.
- **OAuth 2.1 for MCP clients:** authorization code + PKCE (S256), Client ID Metadata Documents with Dynamic Client Registration fallback, resource-bound JWT access tokens (15-minute TTL by default), and rotating refresh tokens. Scopes are `whatsapp:read` (required for `/mcp`) and `whatsapp:send`; the consent screen lists requested scopes and lets you untick `whatsapp:send`. Revoking a client removes its consent and refresh tokens; already-issued access tokens expire within the TTL.
- **Per-account isolation and limits:** each user has their own directory, wrapped data key, encrypted SQLite store, Baileys session, and socket; tokens resolve to the subject user only. Per-user limits default to 120 MCP requests/minute, 10 sends/minute, 200 sends/day, 10 pairing attempts/hour, 200 active sessions per process, and 8 MiB media.
- **Read-only by default:** send tools are hidden until **Allow sending** is on and the token carries `whatsapp:send`. There is no separate admin scope: `whatsapp_start_pairing` and `whatsapp_logout` are available with `whatsapp:read`, so approve only clients you trust.
- **Not included:** two-factor authentication, an admin/support console, automatic encrypted backups, KMS/HSM integration, or an independent security audit. The service is single-instance by design because WhatsApp sessions and rate limits live in the process.

### Self-hosted access controls

One static bearer token (`WHATSAPP_MCP_TOKEN`, 32+ characters) controls the linked account: reading chats, sending as you, pairing, and logout. Keep it in `.env` mode `600` or a secret store and rotate it if it leaks.

- The server binds `127.0.0.1` by default. For remote clients, use a tunnel such as Tailscale Serve/Funnel or Cloudflare Tunnel and add its hostname to `WHATSAPP_MCP_ALLOWED_HOSTS`; never bind the host port to `0.0.0.0`.
- `WHATSAPP_MCP_READ_ONLY=true` removes the send tools from every client.
- URL media for `whatsapp_send_media` is fetched server-side with SSRF guards: public http(s) addresses only, no credentials in URLs, pinned DNS, redirect re-checks, 16 MiB size cap by default, and a 30-second timeout.
- The Compose container runs as the non-root `node` user with `no-new-privileges`, all capabilities dropped, and log rotation; `/healthz` exposes only name, version, transport, and connection state, with no names, numbers, or counts.
- `.gitignore` and `.dockerignore` exclude `.env`, `data/`, `auth/`, databases, and QR files. Never commit them. See the full [security checklist](docs/hosting.md#security-checklist) and the [data protection/retention details](docs/hosting.md#encryption-at-rest-retention-and-migration).

### Risk and responsible use

Baileys is an unofficial WhatsApp Web implementation, not Meta's WhatsApp Business Platform. WhatsApp may log out, restrict, or ban numbers it believes are automated; bulk or unsolicited sending is the main trigger. Don't link a number you can't afford to lose, and use this for personal-scale access to your own account. WhatsApp MCP is an independent project and is not affiliated with or endorsed by WhatsApp LLC or Meta Platforms.

## Documentation

| Document | Contents |
| --- | --- |
| [Hosted docs](https://whatsapp.reeyan.md/docs) | Quickstart, client setup, authentication and security, tools reference, self-hosting, limitations, acceptable use, FAQ |
| [docs/hosting.md](docs/hosting.md) | Self-hosted setup, configuration, encryption/retention/migration, backups and restore, first-time pairing, remote access, security checklist, troubleshooting |
| [docs/clients.md](docs/clients.md) | Copy-paste client configuration for hosted OAuth and self-hosted bearer-token connections |
| [docs/architecture.md](docs/architecture.md) | Standalone server architecture, transport seam, store, HTTP surface, configuration, testing |
| [docs/contract.md](docs/contract.md) | Tool, model, error, and transport-event contracts |
| [docs/hosted-architecture.md](docs/hosted-architecture.md) | Multi-tenant architecture, OAuth flow, routes, dashboard API, account lifecycle and email, tenancy and safety, deployment, backups, configuration |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development setup, checks, project layout, contribution rules |
| [SECURITY.md](SECURITY.md) | Supported versions, private vulnerability reporting, scope, security model |
| [LICENSE](LICENSE) | MIT license |

## FAQ and troubleshooting

| Question or symptom | Answer or fix |
| --- | --- |
| Is this made by WhatsApp or Meta? | No. It is an independent project using the unofficial Baileys protocol implementation. See [Risk and responsible use](#risk-and-responsible-use). |
| Can the server or operator read my messages? | The server decrypts and indexes messages to answer tool calls, so it technically can while running; a hosted operator who holds the master key and volume can decrypt stored data too. Data is isolated per account and used only for tool calls. [Self-host](#self-host) if you need no third party involved. |
| Do I need to create a client API key for hosted? | No. Hosted clients use OAuth 2.1: each client registers itself, opens a browser consent screen, and gets its own scoped grant you can revoke in **Dashboard → Clients**. Self-hosted clients use one static bearer token. |
| Why are send tools missing? | Hosted: sending is off or the client's grant lacks `whatsapp:send`. Turn on **Allow sending** in **Dashboard → Permissions**, then re-authenticate the client and leave `whatsapp:send` ticked. Self-hosted: check `WHATSAPP_MCP_READ_ONLY` is not `true` and the client is sending the bearer header. |
| Client reports 401 or "auth required". | Hosted: run the client's sign-in again (`/mcp` → Authenticate, `codex mcp login`, `opencode mcp auth`) and check the grant was not revoked. Self-hosted: make sure the client sends `Authorization: Bearer <WHATSAPP_MCP_TOKEN>` and the token matches `.env`. |
| 403 through a tunnel. | Add the tunnel hostname to `WHATSAPP_MCP_ALLOWED_HOSTS` and restart the server; the Host allowlist rejects unknown hostnames. |
| `config error` or `data protection error` at startup. | `WHATSAPP_MCP_TOKEN` is missing or under 32 characters, the master key is missing or not 32 bytes, or `WHATSAPP_MCP_DATA_ENCRYPTION_KEY`/key id does not match the existing `key.json`. Restore the original key; do not delete `key.json` over existing encrypted data. See [troubleshooting](docs/hosting.md#troubleshooting). |
| QR code expired or WhatsApp shows disconnected. | Hosted: choose **New QR code** in the dashboard or use the phone code. Self-hosted: run `pnpm pair` or call `whatsapp_start_pairing` to start a fresh session. WhatsApp unlinks a linked device if your phone stays offline for about 14 days; stopping the server does not unlink. |
| Password reset or verification email fails. | The deployment needs Nightmail or SMTP configured; in production without an email provider those requests return `503 email_unavailable`. Resetting a password signs out every session and revokes connected clients. |
| Old media won't download or URL media is rejected. | Older media can expire on WhatsApp's servers (`media_unavailable`). `whatsapp_send_media` accepts URL sources only from public http(s) hosts (`blocked_url` for private/loopback addresses); send local bytes as base64 instead. |
| How do I remove everything? | Hosted: **Dashboard → Unlink** removes your session, message store, credentials, and wrapped key; **Dashboard → Delete account** also erases your account, sessions, and connected clients. Self-hosted: `whatsapp_logout` deletes `auth/`; delete `data/` (or the Compose volume) to remove everything. Also remove the linked device on your phone under **Linked devices**. |

More troubleshooting: [self-hosted troubleshooting](docs/hosting.md#troubleshooting) and [hosted client troubleshooting](https://whatsapp.reeyan.md/docs#client-troubleshooting).

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup (`pnpm install --frozen-lockfile`, `pnpm verify`, `pnpm hosted:verify`), project layout, and the rules that keep the repo safe: never commit secrets, `.env`, auth state, QR codes, phone numbers, real chats, or downloaded media; keep tests lean and focused; hosted account auth stays email/password + OAuth MCP only (no social sign-in). Report vulnerabilities privately through [SECURITY.md](SECURITY.md), never in a public issue.

## License

[MIT](LICENSE) © Reeyan Khimani. WhatsApp MCP is an independent project, not affiliated with or endorsed by WhatsApp LLC or Meta Platforms. "WhatsApp" is a trademark of WhatsApp LLC.
