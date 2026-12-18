# whatsapp-mcp

Self-hosted MCP server for a personal WhatsApp account, for use from Claude, Codex, OpenCode, and Capy. It links to WhatsApp as a linked device through [Baileys](https://github.com/WhiskeySockets/Baileys) (unofficial; use at your own risk) and serves MCP over Streamable HTTP with bearer auth, plus a stdio bridge.

Status: Wave 1 skeleton. The HTTP server, auth, MCP wiring, contract, and an in-memory fake transport work; the Baileys adapter, SQLite store, and most tool handlers are Wave 2. See [docs/architecture.md](docs/architecture.md) and [docs/contract.md](docs/contract.md).

## Quick start (fake transport)

```bash
pnpm install
cp .env.example .env          # then set WHATSAPP_MCP_TOKEN (openssl rand -hex 32)
pnpm dev                      # http://127.0.0.1:8787/healthz and /mcp
```

Scripts: `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm start` (built server), `pnpm stdio` (bridge), `pnpm verify` (all three checks).

## Docker

```bash
docker build -t whatsapp-mcp .
docker run --rm -p 127.0.0.1:8787:8787 -e WHATSAPP_MCP_TOKEN=... -v whatsapp-mcp-data:/data whatsapp-mcp
```

## stdio clients

Run `node dist/cli.js stdio` with `WHATSAPP_MCP_URL` and `WHATSAPP_MCP_TOKEN` in its environment; it relays to the running HTTP server.

## Safety

Never commit `.env`, `data/`, `auth/`, QR codes, or databases; `.gitignore` covers them. Tests only use the fake transport and never contact WhatsApp.
