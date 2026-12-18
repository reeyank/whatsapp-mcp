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

Wave 2 is in progress. On `main` today the HTTP server, bearer auth, Host/Origin guards, `/healthz`, the stdio bridge, read-only mode, and an in-memory fake transport work, and all 11 tools are registered with their final schemas. Two have handlers (`whatsapp_get_status`, `whatsapp_start_pairing`). The Baileys adapter and SQLite store are separate Wave 2 branches; until the adapter merges, `WHATSAPP_MCP_TRANSPORT=baileys` exits with "not implemented yet", so use `fake`.

## Quick start

```bash
pnpm install --frozen-lockfile
pnpm build
cp .env.example .env && chmod 600 .env
# set WHATSAPP_MCP_TOKEN in .env to the output of: openssl rand -hex 32
# (use WHATSAPP_MCP_TRANSPORT=fake until the Baileys adapter is merged)
pnpm start
curl http://127.0.0.1:8787/healthz
```

Pair your phone once (manual step; see [hosting.md](docs/hosting.md#first-time-pairing)):

```bash
node --env-file-if-exists=.env scripts/pair.mjs --phone <digits-with-country-code>
```

Connect a client, for example Claude Code:

```bash
export WHATSAPP_MCP_TOKEN=...   # same value as in .env
claude mcp add --transport http --scope user whatsapp http://127.0.0.1:8787/mcp \
  --header 'Authorization: Bearer ${WHATSAPP_MCP_TOKEN}'
```

Other clients (Claude Desktop, claude.ai connectors, Codex, OpenCode, Capy, stdio-only) are in [docs/clients.md](docs/clients.md).

Scripts: `pnpm dev` (watch mode), `pnpm start` (built server), `pnpm stdio` (bridge, for manual use), `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm verify` (all three checks).

## Docker Compose

```bash
cp .env.example .env && chmod 600 .env   # set WHATSAPP_MCP_TOKEN
docker compose up -d --build
curl http://127.0.0.1:8787/healthz
```

[compose.yaml](compose.yaml) publishes the port on `127.0.0.1` only, keeps the session and database in the `whatsapp-mcp_whatsapp-data` volume at `/data`, restarts unless stopped, and health-checks `/healthz`. The container binds `0.0.0.0` internally; the host side stays private. For access from other machines use Tailscale Serve (or Funnel / Cloudflare Tunnel for cloud clients) as described in [hosting.md](docs/hosting.md#remote-access).

## Security

- **The token is full control of the WhatsApp account**: reading chats, sending as you, pairing, and logout. Generate it with `openssl rand -hex 32`, keep it in `.env` (mode 600) and environment variables, and rotate it if it leaks.
- The server binds `127.0.0.1` by default. Reach it remotely only through a tunnel, and list the tunnel hostname in `WHATSAPP_MCP_ALLOWED_HOSTS`.
- `WHATSAPP_MCP_READ_ONLY=true` removes the send tools from every client.
- `data/` (session keys, message database, media) is secret. `.gitignore` and `.dockerignore` exclude it, `.env`, databases, and QR files; never commit them.
- Automated tests use the fake transport only and never contact WhatsApp.

## Limitations

- Baileys is unofficial. WhatsApp may ban numbers that use it, especially for bulk or automated sending.
- One owner, one token, one WhatsApp account. No multi-user model.
- No OAuth. Clients that send a static bearer header work directly; claude.ai custom connectors work through their API key sign-in but need a public HTTPS URL on port 443.
- One server process per data directory; the stdio bridge relays to it rather than opening its own session.
