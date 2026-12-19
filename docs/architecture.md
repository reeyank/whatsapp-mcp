# Architecture

Status: implemented. The Baileys transport, encrypted SQLite store, HTTP MCP server, and all 11 tool handlers are wired together in `whatsapp-mcp serve`. Live pairing and media transfer with a real account remain manual checks. The multi-tenant hosted stack reuses these modules; see [hosted-architecture.md](hosted-architecture.md).

## Goals

- One self-hosted process (bare Node or Docker) that holds a single WhatsApp linked-device session.
- Usable from Claude, Codex, OpenCode, Capy, and any other MCP client.
- Real WhatsApp traffic never happens in automated tests: everything above the transport seam runs against a fake.

## Stack

| Concern | Choice | Why |
| --- | --- | --- |
| Language/runtime | TypeScript (strict), Node >= 24 (`engines`), ESM | Matches Baileys and the MCP SDK; Node 24 is the Docker base. Verified on Node 26 locally too. |
| MCP | Official TypeScript SDK v2: `@modelcontextprotocol/server`, `@modelcontextprotocol/node`, `@modelcontextprotocol/client` (2.6.x) | v2 is the SDK's stable line and replaces `@modelcontextprotocol/sdk` v1. It serves the 2026-07-28 spec and falls back to stateless 2025-era serving, so older clients still work. |
| Schemas | zod 4 | Used by the SDK for tool input/output schemas; one definition gives runtime validation, TS types, and JSON Schema. |
| WhatsApp | Baileys 7.2.4 (`baileys` on npm, pinned exactly), behind `WhatsAppTransport` | Unofficial WhatsApp Web multi-device protocol; personal number; ban risk accepted. 7.2.2+ is required for GHSA-gr39-hf76-ppfv. |
| QR rendering | `qrcode` 1.5.4 (pinned) | Renders the pairing QR as a PNG image block in `whatsapp_start_pairing` and in the terminal for `scripts/pair.mjs`, in memory only. |
| Storage | SQLite through built-in `node:sqlite` (`DatabaseSync`); encrypted envelope store with keyed HMAC search (`src/security/`). The legacy plaintext reference store uses FTS5 for migration/tests. | No native modules to compile and no SQLCipher dependency on Node 24/Docker. Verified on Node 24 and Node 26. |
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
    T --> S[(MessageStore<br/>encrypted SQLite + keyed search)]
    T --> W[WhatsAppTransport]
    W -- events --> S
  end
  W -- Baileys socket --> WA[(WhatsApp)]
```

- `whatsapp-mcp serve` is the only process that owns the WhatsApp session. `startServer` (`src/serve.ts`) opens the SQLite store at `<dataDir>/whatsapp.db`, builds the transport with a `loadMessage` resolver backed by the store, subscribes the store to transport events (`attachStore`), starts the HTTP app, then calls `transport.connect()`. A failed connect is logged and the server stays up so the owner can pair. SIGINT/SIGTERM close HTTP, then the socket (credentials kept), then the store.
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
- No OAuth. claude.ai custom connectors accept a static bearer through their "API key" sign-in (they still need a public HTTPS URL); see [clients.md](clients.md).
- The `/mcp` request body limit is raised from the SDK's 4 MiB to fit base64 media up to `WHATSAPP_MCP_MEDIA_MAX_BYTES`.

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

## Store

`src/contract/store.ts` defines `MessageStore`: `apply(event)` is the only write path; reads are `listChats`, `searchContacts`, `listMessages`, `searchMessages`, `getMessage`, `getContext`. The server defaults to `EncryptedSqliteMessageStore` (`src/security/store.ts`), shared with the hosted service: it stores AES-256-GCM ciphertext envelopes under a per-user/per-dataset data-encryption key wrapped by the environment master key (`src/security/`), keeps keyed HMAC token/blind indexes for search, enforces bounded retention (30 days / 10,000 messages by default), and decrypts/matches candidates in memory. `SqliteMessageStore` (`src/store/sqlite.ts`) remains the plaintext reference store used by unit tests and as the legacy migration reader; it is not used by the running server. Cursors are opaque base64url JSON tagged per query, so a cursor from one tool is rejected (`invalid_cursor`) by another.

Legacy plaintext layout of `$WHATSAPP_MCP_DATA_DIR/whatsapp.db` (migrated automatically to the encrypted store on startup; the encrypted store keeps the same filename with `enc_meta`, `chats`, `contacts`, `messages`, `message_tokens` tables and encrypted columns):

- `chats(id PK, kind, name, unread_count, last_message_at, archived, pinned, muted_until, search_key)`
- `contacts(id PK, phone_jid, lid, name, push_name, is_business, name_fold, push_fold, search_key, digits)`, indexed on `lid` and `phone_jid`
- `messages(pk INTEGER PK, chat_id, id, sender_id, sender_name, from_me, ts, kind, text, media_json, quoted_id, status, edited_at, deleted, raw, UNIQUE(chat_id, id))`, indexed on `(chat_id, ts, id)`, `(ts, chat_id, id)`, `(sender_id, ts)`
- `messages_fts` FTS5 external-content table over `text` (`unicode61 remove_diacritics 2`), keyed by `messages.pk` and kept in sync by triggers
- `schema_version` for migrations; a database from a newer build is refused (`unsupported_schema`)

Timestamps are stored as integer epoch milliseconds and read back as UTC ISO strings. The explicit `pk` keeps FTS rowids stable across `VACUUM`.

Merge rules (the adapter emits sparse, partial objects):

- Messages upsert by `(chat_id, id)`; replays never undo newer knowledge (status only moves forward, edits and `deleted` are sticky, null `raw`/`media` keep stored values).
- Chat names are never wiped by null or empty names (bulk `chats` or `chat_update`), and `lastMessageAt` never moves backwards. Direct chats without a name of their own show the contact's saved name, then push name.
- Contact fields merge with nulls never erasing known values. Rows that share a LID or phone JID are folded into one row keyed by the phone JID when one is known (the adapter's canonical id), and the retired LID's direct chat and messages, plus messages it authored in groups, move to that id.
- `status@broadcast` (status updates) is stored, but hidden from `listChats` unless `kind: "broadcast"` is requested and from `searchMessages` unless `chatId` names it.

## Data directory

```
$WHATSAPP_MCP_DATA_DIR/        (default ./data, /data in Docker)
  key.json                     wrapped per-dataset DEK envelope (no plaintext key)
  auth/                        encrypted Baileys auth entries (creds.enc, opaque k-<hmac>.enc)
  whatsapp.db                  encrypted SQLite store (+ encrypted -wal/-shm while running)
  media/                       downloaded media larger than maxInlineBytes (<chat>_<message>.<ext>, 0600; plaintext, not encrypted)
```

Legacy plaintext `auth/*.json` and `whatsapp.db` are migrated automatically on startup and removed; the master key stays in `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` (never inside the data directory). All of it is gitignored and dockerignored. Treat the directory and master key as secret; the running process can decrypt data in memory, and `media/` files are plaintext.

## Configuration

| Variable | Default | Used by |
| --- | --- | --- |
| `WHATSAPP_MCP_TOKEN` | required | serve, stdio |
| `WHATSAPP_MCP_HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | serve |
| `WHATSAPP_MCP_PORT` | `8787` | serve |
| `WHATSAPP_MCP_ALLOWED_HOSTS` | empty (localhost names always allowed) | serve |
| `WHATSAPP_MCP_TRANSPORT` | `baileys` (`fake` for dev/tests) | serve |
| `WHATSAPP_MCP_DATA_DIR` | `./data` | serve |
| `WHATSAPP_MCP_READ_ONLY` | `false` | serve |
| `WHATSAPP_MCP_MEDIA_MAX_BYTES` | `16777216` (16 MiB) | serve (`whatsapp_send_media` limit) |
| `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` | required (32 bytes base64/hex) | serve (wraps per-dataset DEK for `whatsapp.db` and `auth/`; missing/invalid fails startup) |
| `WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID` | `1` | serve (envelope key id for future rotation) |
| `WHATSAPP_MCP_MESSAGE_RETENTION_DAYS` / `WHATSAPP_MCP_MAX_STORED_MESSAGES` | `30` / `10000` | serve (bounded retention cleanup on startup, periodic sweeps, and writes) |
| `WHATSAPP_MCP_RETENTION_SWEEP_INTERVAL_SECONDS` | `3600` | serve (periodic retention sweep) |
| `WHATSAPP_MCP_URL` | `http://127.0.0.1:8787/mcp` | stdio |

`WHATSAPP_MCP_TRANSPORT` defaults to `baileys`. An unpaired server starts a QR session at boot (about 160 seconds of QR codes, then `disconnected`, no loop); `whatsapp_start_pairing` calls `connect()` (QR) or `requestPairingCode()` again to start a fresh one. `fake` is an already-paired in-memory transport for development and container smoke tests.

## Tool contract

See [contract.md](contract.md). The code in `src/contract/tools.ts` is the source of truth; `src/mcp/server.ts` implements every tool (registering a contract without a handler is a startup error). Handlers read from the store and act through the transport. `TransportError`, `StoreError`, `MediaFetchError`, and handler validation failures become `isError: true` results with `<code>: <message>` text; anything else becomes `internal: <message>` and is logged.

Media safety:

- `whatsapp_send_media` URL sources are fetched by `src/media/fetch.ts`: http/https only, no credentials in the URL, every hop (up to 5 redirects) resolved once and refused if any address is loopback, private, CGNAT, link-local (including 169.254.169.254), multicast, reserved, IPv4-mapped/compatible, NAT64, 6to4, or Teredo; the socket connects to exactly the vetted address (no second DNS lookup), the body is capped at `WHATSAPP_MCP_MEDIA_MAX_BYTES`, and the whole fetch at 30 seconds.
- MIME type must match `kind` (`image/*`, `video/*`, `audio/*` for audio and voice, `image/webp` for stickers, anything for documents).
- `whatsapp_download_media` never returns the raw `WAMessage`; files over `maxInlineBytes` are written to `<dataDir>/media/` with ids reduced to `[A-Za-z0-9._-]`.

## Decisions log

1. SDK v2 split packages, not `@modelcontextprotocol/sdk` v1. Stateless `/mcp` via `createMcpHandler` serving both eras.
2. Plain `node:http` with the SDK's Host/Origin guards; no Express/Hono dependency of our own.
3. `node:sqlite` over `better-sqlite3`: no native build step on macOS or in Docker.
4. stdio is a relay to the HTTP server, not a second server, because only one process may own the Baileys session.
5. Tool names are `whatsapp_<verb>_<noun>` snake_case; ids are JIDs and per-chat message ids; timestamps are ISO-8601 strings.
6. Send tools are hidden, not just refused, in read-only mode.
7. The `WhatsAppTransport` seam and fake transport came first so the contract and tools could be tested without real WhatsApp traffic.
8. `baileys` is the default transport; `fake` stays for tests and smoke runs.
9. The store, not the adapter, owns history; the adapter resolves quoted/retried messages outside its 1,000-message cache through `loadMessage` backed by `store.getMessage(ref).raw`.
10. Contacts that share a LID or phone JID are merged in the store (phone JID wins), and the LID-era chat and messages move with them, so tools never show the same person twice.
11. The pairing QR is rendered to PNG in memory and returned as an MCP `image` block next to the JSON; QR payloads and codes are never logged or written to disk.
12. URL media is fetched server-side with SSRF guards rather than refused, because clients often only have a URL; base64 remains the way to send local files.

## Testing

- Unit: config, bearer verification, fake transport, Baileys mapping helpers, SQLite store (merge rules, cursors, FTS, LID merging), URL fetch guards (`test/media-fetch.test.ts`: address policy, redirects, DNS pinning, size cap, timeout).
- Baileys adapter (`test/baileys-transport.test.ts`): a fake socket drives pairing, reconnects, events, sends, and downloads with no network.
- Tools (`test/tools.test.ts`): all 11 tools through a real MCP client over HTTP in both protocol eras, against the fake transport and an in-memory store: receive, list, search, context, cursors, QR image block, phone code, logout confirm, read-only hiding, send text/media, download inline and to disk, path safety, error mapping.
- Wiring (`test/serve.test.ts`): `startServer` with a temp data dir; Baileys + store + MCP with a mocked socket (QR pairing, re-arming an expired session, replies quoting a stored raw message, media download from the stored payload); and the CLI process (`serve` with the fake transport, SIGTERM exit 0).
- Smoke (`test/http.smoke.test.ts`) and bridge (`test/stdio-bridge.test.ts`) as before.
- Live pairing, history sync, and media against a real phone are manual steps only ([hosting.md](hosting.md#first-time-pairing)); automated tests never contact WhatsApp.
