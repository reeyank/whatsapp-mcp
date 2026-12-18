# Architecture

Status: Wave 1 (spine). This document locks the shape of the system; Wave 2 fills in the Baileys adapter, the SQLite store, the remaining tool handlers, hosting, and client docs.

## Goals

- One self-hosted process on Reeyan's Mac (bare Node or Docker) that holds a single WhatsApp linked-device session.
- Usable from Claude, Codex, OpenCode, and Capy over MCP.
- Real WhatsApp traffic never happens in automated tests: everything above the transport seam runs against a fake.

## Stack

| Concern | Choice | Why |
| --- | --- | --- |
| Language/runtime | TypeScript (strict), Node >= 24 (`engines`), ESM | Matches Baileys and the MCP SDK; Node 24 is the Docker base. Verified on Node 26 locally too. |
| MCP | Official TypeScript SDK v2: `@modelcontextprotocol/server`, `@modelcontextprotocol/node`, `@modelcontextprotocol/client` (2.6.x) | v2 is the SDK's stable line and replaces `@modelcontextprotocol/sdk` v1. It serves the 2026-07-28 spec and falls back to stateless 2025-era serving, so older clients still work. |
| Schemas | zod 4 | Used by the SDK for tool input/output schemas; one definition gives runtime validation, TS types, and JSON Schema. |
| WhatsApp | Baileys 7 (`baileys` on npm), behind `WhatsAppTransport` | Unofficial WhatsApp Web multi-device protocol; personal number; ban risk accepted. Not yet a dependency (Wave 2 adds it). |
| Storage | SQLite through built-in `node:sqlite` (`DatabaseSync`) with FTS5 | No native modules to compile. Verified: FTS5 works on Node 24.24 (Docker image) and Node 26 (Mac). |
| Tests | vitest | Fast, ESM-native. |
| Package manager | pnpm 9 (lockfile committed) | |
| Build | `tsc` (TypeScript 7) to `dist/` | No bundler needed. |

## Process layout

```mermaid
flowchart LR
  subgraph Clients
    C1[Claude / Codex / OpenCode / Capy<br/>remote HTTP MCP]
    C2[stdio-only client]
  end
  C2 -- stdio JSON-RPC --> B[whatsapp-mcp stdio<br/>bridge]
  B -- HTTP + Bearer --> H
  C1 -- HTTP + Bearer --> H
  subgraph Server[whatsapp-mcp serve]
    H[node:http<br/>Host/Origin guard<br/>bearer auth] --> M["/mcp: createMcpHandler<br/>per-request McpServer"]
    H --> HZ["/healthz"]
    M --> T[Tool handlers]
    T --> S[(MessageStore<br/>SQLite + FTS5)]
    T --> W[WhatsAppTransport]
    W -- events --> S
  end
  W -- Baileys socket --> WA[(WhatsApp)]
```

- `whatsapp-mcp serve` is the only process that owns the WhatsApp session. It boots the HTTP server, then calls `transport.connect()`.
- `whatsapp-mcp stdio` is a thin bridge: it reads MCP JSON-RPC on stdin and relays it to `WHATSAPP_MCP_URL` with the bearer token. It never opens its own WhatsApp socket, so two clients can never fight over the session. Tested for both protocol eras.
- `/mcp` is stateless: `createMcpHandler` builds a fresh `McpServer` per request from one factory (`createMcpServer`). Long-lived state lives in the transport and store, which are process singletons injected into the factory.

## HTTP surface

| Path | Auth | Behaviour |
| --- | --- | --- |
| `GET/HEAD /healthz` | none | `{ ok, name, version, transport, whatsapp: <ConnectionState> }`. No JIDs, names, or counts. |
| `POST /mcp` | Bearer | MCP Streamable HTTP. 2026-07-28 (modern) requests and 2025-era requests (`initialize` handshake, stateless) are both served. GET/DELETE session operations answer 405 because serving is stateless. |
| anything else | n/a | 404 |

Every request first passes a Host-header allowlist (DNS rebinding guard; 403 on mismatch). `/mcp` additionally passes an Origin allowlist (requests without `Origin`, i.e. non-browser clients, pass).

## Auth model

- One static bearer token, `WHATSAPP_MCP_TOKEN`, at least 32 characters (`openssl rand -hex 32`). `serve` refuses to start without it.
- Checked on every `/mcp` request with a constant-time comparison of SHA-256 digests. Missing token: 401 with `WWW-Authenticate: Bearer realm="whatsapp-mcp"`; wrong token: 401 with `error="invalid_token"`.
- The verified principal is passed to the SDK as `authInfo` (`clientId: "owner"`, `scopes: ["whatsapp"]`, token redacted). There is a single owner; no multi-user model.
- Default bind is `127.0.0.1`. Remote access goes through a tunnel or tailnet; add its hostname to `WHATSAPP_MCP_ALLOWED_HOSTS`. Docker binds `0.0.0.0` inside the container; publish it as `-p 127.0.0.1:8787:8787`.
- `WHATSAPP_MCP_READ_ONLY=true` removes the `send` tools from the server entirely (they are not listed).
- Pairing and logout are reachable by anyone holding the token. The token is equivalent to full control of the linked account; treat it like a password.
- `stdio` is trusted by process boundary; the bridge holds the token from its environment.
- Not in scope yet: OAuth (needed for clients that only accept OAuth-protected remote servers, such as claude.ai custom connectors). Wave 2 decides whether to add it.

## Transport seam

`src/transport/types.ts` defines `WhatsAppTransport`:

| Member | Purpose |
| --- | --- |
| `kind` | `"baileys"` or `"fake"` |
| `status()` | Synchronous `ConnectionStatus` snapshot |
| `connect()` | Open the socket with stored creds; with none, move to `awaiting_pairing` and publish a QR challenge |
| `requestPairingCode(phoneNumber)` | Switch to phone-number pairing; returns the 8-character code |
| `disconnect()` / `logout()` | Close keeping creds / unlink and delete creds |
| `sendText`, `sendMedia` | Send; resolve with the sent `TransportMessage` |
| `downloadMedia({ message, raw })` | Decrypt and return media bytes; `raw` is the persisted adapter payload |
| `subscribe(listener)` | Events: `connection`, `messages` (`live`/`history`), `message_update`, `chats`, `chat_update`, `contacts` |

Rules:

- Adapters translate wire data into the contract models (`src/contract/models.ts`) and never persist messages themselves. The store subscribes and owns history.
- `TransportMessage.raw` is an opaque JSON string (for Baileys, the `WAMessage` proto as JSON). The store keeps it so media can be downloaded later; it never leaves the server.
- Adapter errors are `TransportError` with a fixed `code` (`not_connected`, `not_paired`, `already_paired`, `not_found`, `media_unavailable`, `rate_limited`, `unsupported`, `internal`). Tool handlers turn them into `isError` tool results.
- `FakeWhatsAppTransport` (`src/transport/fake.ts`) implements the full interface in memory, plus test hooks `completePairing()`, `receive()`, `upsertChats()`, and the `sent` log.

## Store (Wave 2)

`src/contract/store.ts` defines `MessageStore`: `apply(event)` is the only write path; reads are `listChats`, `searchContacts`, `listMessages`, `searchMessages`, `getMessage`, `getContext`. Cursors are opaque strings (suggested: base64url of `timestamp|id`).

Proposed SQLite layout under `$WHATSAPP_MCP_DATA_DIR/whatsapp.db` (WAL mode):

- `chats(id PK, kind, name, unread_count, last_message_at, archived, pinned, muted_until)`
- `contacts(id PK, phone_jid, lid, name, push_name, is_business)` plus an index on `lid` and `phone_jid` (Baileys 7 addresses people by LID; keep the LID/phone mapping it reports)
- `messages(chat_id, id, sender_id, sender_name, from_me, ts, kind, text, media_json, quoted_id, status, edited_at, deleted, raw, PRIMARY KEY(chat_id, id))`, index `(chat_id, ts DESC)`
- `messages_fts` FTS5 external-content table over `text`, kept in sync by triggers
- `schema_version` for migrations

## Data directory

```
$WHATSAPP_MCP_DATA_DIR/        (default ./data, /data in Docker)
  auth/                        Baileys multi-file auth state (secret)
  whatsapp.db                  SQLite store (personal data)
  media/                       downloaded media too large to inline
```

All of it is gitignored and dockerignored. Treat the directory as secret.

## Configuration

| Variable | Default | Used by |
| --- | --- | --- |
| `WHATSAPP_MCP_TOKEN` | required | serve, stdio |
| `WHATSAPP_MCP_HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | serve |
| `WHATSAPP_MCP_PORT` | `8787` | serve |
| `WHATSAPP_MCP_ALLOWED_HOSTS` | empty (localhost names always allowed) | serve |
| `WHATSAPP_MCP_TRANSPORT` | `fake` | serve |
| `WHATSAPP_MCP_DATA_DIR` | `./data` | serve |
| `WHATSAPP_MCP_READ_ONLY` | `false` | serve |
| `WHATSAPP_MCP_URL` | `http://127.0.0.1:8787/mcp` | stdio |

`WHATSAPP_MCP_TRANSPORT` defaults to `fake` while the Baileys adapter does not exist; selecting `baileys` currently fails fast with a clear error. Wave 2 flips the default once the adapter lands.

## Tool contract

See [contract.md](contract.md). The code in `src/contract/tools.ts` is the source of truth; every planned tool is registered with its final schemas today, and unimplemented ones return `isError: true` ("not implemented yet in this build").

## Decisions log

1. SDK v2 split packages, not `@modelcontextprotocol/sdk` v1. Stateless `/mcp` via `createMcpHandler` serving both eras.
2. Plain `node:http` with the SDK's Host/Origin guards; no Express/Hono dependency of our own.
3. `node:sqlite` over `better-sqlite3`: no native build step on macOS or in Docker.
4. stdio is a relay to the HTTP server, not a second server, because only one process may own the Baileys session.
5. Tool names are `whatsapp_<verb>_<noun>` snake_case; ids are JIDs and per-chat message ids; timestamps are ISO-8601 strings.
6. Send tools are hidden, not just refused, in read-only mode.
7. Baileys is not installed in Wave 1; the seam and fake prove the shape first.

## Testing

- Unit: config, bearer verification, fake transport.
- Smoke (`test/http.smoke.test.ts`): boots the real HTTP app on an ephemeral port with the fake transport; health, 401s, Host guard, MCP over both protocol eras, full tool listing equals the contract, pairing flow, read-only mode.
- Bridge (`test/stdio-bridge.test.ts`): in-memory client through the bridge to the HTTP server, both eras, and auth failure surfacing.
- Live pairing with a real phone is a manual step only (Wave 2 documents it); automated tests never use Baileys.
