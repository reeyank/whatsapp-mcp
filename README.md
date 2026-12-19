# whatsapp-mcp

Self-hosted MCP server for your personal WhatsApp account, usable from Claude Code, Claude Desktop and claude.ai, Codex, OpenCode, and Capy. It links to WhatsApp as a linked device through [Baileys](https://github.com/WhiskeySockets/Baileys) (unofficial; use at your own risk) and serves MCP over Streamable HTTP with a bearer token, plus a stdio bridge for clients that only launch commands.

```mermaid
flowchart LR
  A[Claude Code / Codex / OpenCode / Capy] -- "HTTP + Bearer" --> S
  D[stdio-only client] --> B[whatsapp-mcp stdio] -- "HTTP + Bearer" --> S
  S["whatsapp-mcp serve<br/>127.0.0.1:8787/mcp"] -- Baileys --> W[(WhatsApp)]
  S --- V[(data/: auth, whatsapp.db, media)]
```

Design and tool contract: [docs/architecture.md](docs/architecture.md), [docs/contract.md](docs/contract.md). Running it: [docs/hosting.md](docs/hosting.md). Connecting clients: [docs/clients.md](docs/clients.md).

## Status

Feature-complete for the first release. The server links a personal account through Baileys 7, keeps chats, contacts, and message history in SQLite with full-text search, and exposes 11 MCP tools:

| Tool | What it does |
| --- | --- |
| `whatsapp_get_status` | Connection state and linked account |
| `whatsapp_start_pairing` | Link the account: QR (payload plus a PNG image block) or an 8-character phone code |
| `whatsapp_logout` | Unlink and delete the session (`confirm: true`) |
| `whatsapp_list_chats` | Chats by recent activity, filterable, paginated |
| `whatsapp_search_contacts` | Resolve a person by name, push name, or phone digits |
| `whatsapp_list_messages` | Page through one chat, newest first |
| `whatsapp_search_messages` | Full-text search across chats (phrases, `prefix*`) |
| `whatsapp_get_message` | One message with context and its quoted message |
| `whatsapp_send_text` | Send or reply with text (hidden when read-only) |
| `whatsapp_send_media` | Send image, video, audio, voice, document, or sticker from base64 or a public URL (hidden when read-only) |
| `whatsapp_download_media` | Fetch an attachment inline (images also as an image block) or save it under `data/media/` |

Live pairing, history sync, and media transfer against a real account are verified by hand, not by the automated tests.

## Quick start

```bash
pnpm install --frozen-lockfile
pnpm build
cp .env.example .env && chmod 600 .env
# set WHATSAPP_MCP_TOKEN in .env to the output of: openssl rand -hex 32
pnpm start
curl http://127.0.0.1:8787/healthz
```

Pair your phone once (manual step; see [hosting.md](docs/hosting.md#first-time-pairing)):

```bash
pnpm pair                                   # QR drawn in the terminal
pnpm pair --phone <digits-with-country-code> # or an 8-character code to type on the phone
```

Connect a client, for example Claude Code:

```bash
export WHATSAPP_MCP_TOKEN=...   # same value as in .env
claude mcp add --transport http --scope user whatsapp http://127.0.0.1:8787/mcp \
  --header 'Authorization: Bearer ${WHATSAPP_MCP_TOKEN}'
```

Other clients (Claude Desktop, claude.ai connectors, Codex, OpenCode, Capy, stdio-only) are in [docs/clients.md](docs/clients.md).

Scripts: `pnpm dev` (watch mode), `pnpm start` (built server), `pnpm pair` (link the account), `pnpm stdio` (bridge, for manual use), `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm verify` (all three checks).

## Docker Compose

```bash
cp .env.example .env && chmod 600 .env   # set WHATSAPP_MCP_TOKEN
docker compose up -d --build
curl http://127.0.0.1:8787/healthz
```

[compose.yaml](compose.yaml) publishes the port on `127.0.0.1` only, keeps the session and database in the `whatsapp-mcp_whatsapp-data` volume at `/data`, restarts unless stopped, and health-checks `/healthz`. The container binds `0.0.0.0` internally; the host side stays private. For access from other machines use Tailscale Serve (or Funnel / Cloudflare Tunnel for cloud clients) as described in [hosting.md](docs/hosting.md#remote-access).

## Hosted multi-tenant version

`hosted/` is a separate workspace package that turns this server into a sign-up product: Better Auth accounts, OAuth 2.1 for MCP clients (CIMD + DCR fallback), one isolated WhatsApp session per user, password reset and optional email verification over Nightmail's HTTP API or SMTP, account deletion, a dashboard API, and Next.js landing, docs, auth, consent, and dashboard pages. It reuses this package as a library and does not change the standalone server. See [docs/hosted-architecture.md](docs/hosted-architecture.md) for the API, configuration, and the full public HTTPS runbook.

Quick production deploy (one host, one app replica, Postgres, Caddy TLS):

```bash
cp hosted/.env.example hosted/.env && chmod 600 hosted/.env
# set APP_URL=https://<domain>, DOMAIN=<domain>, BETTER_AUTH_SECRET, POSTGRES_PASSWORD,
# Nightmail (recommended): HOSTED_EMAIL_PROVIDER=nightmail, NIGHTMAIL_API_KEY (send-scoped key for the
# verified reeyan.md domain from the Nightmail dashboard), HOSTED_EMAIL_FROM; or SMTP via HOSTED_SMTP_*;
# required for reset/verification in production. Optional GITHUB_*/GOOGLE_* OAuth.
# keep HOSTED_TRANSPORT=baileys for real WhatsApp; fake is only for dev/tests/smoke
docker compose -f hosted/compose.yaml --profile tls up -d --build
curl -fsS https://<domain>/healthz
```

Migrations run at every boot. Back up both the `pgdata` and `userdata` volumes; `userdata` holds linked-device credentials and message stores. Run exactly one `app` replica because WhatsApp sessions and rate limits live in the process.

## Security

- **The token is full control of the WhatsApp account**: reading chats, sending as you, pairing, and logout. Generate it with `openssl rand -hex 32`, keep it in `.env` (mode 600) and environment variables, and rotate it if it leaks.
- The server binds `127.0.0.1` by default. Reach it remotely only through a tunnel, and list the tunnel hostname in `WHATSAPP_MCP_ALLOWED_HOSTS`.
- `WHATSAPP_MCP_READ_ONLY=true` removes the send tools from every client.
- `data/` (session keys, message database, media) is secret. `.gitignore` and `.dockerignore` exclude it, `.env`, databases, and QR files; never commit them.
- `whatsapp_send_media` fetches URL media only from public http(s) hosts (no loopback, private, link-local, or metadata addresses), with a size cap (`WHATSAPP_MCP_MEDIA_MAX_BYTES`, 16 MiB default) and a 30-second timeout.
- Automated tests use the fake transport or a mocked Baileys socket and never contact WhatsApp.

## Limitations

- Baileys is unofficial. WhatsApp may ban numbers that use it, especially for bulk or automated sending.
- One owner, one token, one WhatsApp account. No multi-user model.
- No OAuth. Clients that send a static bearer header work directly; claude.ai custom connectors work through their API key sign-in but need a public HTTPS URL on port 443.
- One server process per data directory; the stdio bridge relays to it rather than opening its own session.
- History is what WhatsApp syncs to a linked device plus what arrives while the server runs. Old media can expire on WhatsApp's side and then cannot be downloaded.
