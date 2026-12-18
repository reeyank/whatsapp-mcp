# Hosted architecture (multi-tenant)

Status: Phase 1 spine (branch `hosted/spine`). Anyone can sign up, link their own WhatsApp, and use the 11 WhatsApp MCP tools from Claude, Codex, OpenCode, Capy, or any MCP client through one OAuth-protected URL. Landing page, docs pages, the final dashboard design, and production deploy docs are Phase 2.

The standalone self-hosted server (`src/`, `whatsapp-mcp serve`/`stdio`, the root `Dockerfile` and `compose.yaml`) is unchanged and keeps its own build and tests. See [architecture.md](architecture.md) for it.

## Decisions

| Concern | Choice | Why |
| --- | --- | --- |
| Layout | pnpm workspace: root package stays the standalone server; `hosted/` is a second package (`@whatsapp-mcp/hosted`) that depends on it (`whatsapp-mcp: workspace:*`) | Reuses the tool contract, handlers, store, transports, and SSRF guard as a library without moving or forking them. Root `pnpm typecheck/test/build` and the root Docker image are untouched (verified: root image still builds with `--frozen-lockfile`). The root package gained an `exports` map pointing at `dist/`. |
| Auth | Better Auth 1.7.31: `emailAndPassword` (+ optional GitHub/Google), `jwt()`, `@better-auth/mcp` `mcp()` (the OAuth 2.1 provider), `@better-auth/cimd` `cimd()` with `metadataProfile: "mcp-2026-07-28"` | Official MCP authorization profile: RFC 9728 protected resource metadata, RFC 8414 AS metadata, RFC 8707 resource binding, PKCE S256, CIMD client identity, refresh tokens. |
| Issuer | `APP_URL` root (`jwt({ jwt: { issuer: APP_URL } })`), endpoints under `/api/auth/oauth2/*` | AS metadata then lives at the bare `/.well-known/oauth-authorization-server` (and `/.well-known/openid-configuration`), which every MCP client generation probes, including 2025-03 clients that only look at the root. A `/api/auth` issuer path would need path-inserted discovery that older clients skip. |
| Client registration | CIMD first; DCR fallback on by default (`HOSTED_DCR_ENABLED`) with `clientRegistrationDefaultApplicationType: "infer"` | MCP 2026-07-28 prefers CIMD; Claude Code, Codex, OpenCode, Cursor and older clients still register dynamically, often with loopback or custom-scheme callbacks and no `application_type`. "infer" registers those as native clients without loosening web-client redirect rules. Registration is rate limited (30/hour/IP). |
| Access tokens | JWT (RFC 9068) signed by the JWT plugin key, `aud = APP_URL/mcp`, `iss = APP_URL`, 15-minute TTL (`HOSTED_ACCESS_TOKEN_TTL_SECONDS`), rotating refresh tokens | `requireMcpAuth` verifies signature, issuer, audience, expiry, and scope in-process (no introspection round trip). The JWT plugin's `/token` route and `set-auth-jwt` header are disabled so no session JWT shares the signing key. Short TTL bounds how long a revoked client keeps access. |
| Scopes | `whatsapp:read` (required for `/mcp`), `whatsapp:send` (needed for send tools), plus `openid profile email offline_access` | Challenges advertise both MCP scopes so clients ask for them once; the consent page lets the user untick `whatsapp:send`. |
| MCP transport | Official SDK v2 `createMcpHandler`, stateless, `legacy: "stateless"` (default) | Serves 2026-07-28 and 2025-era clients from one factory. Better Auth recommends `legacy: "reject"`; we keep legacy serving because current Claude/Codex/OpenCode releases still speak 2025-era Streamable HTTP. Revisit once they all negotiate 2026-07-28. |
| Database | PostgreSQL through Better Auth's built-in Kysely adapter (`pg` pool) | No schema codegen step (Drizzle would need `auth generate` on every plugin change); Better Auth's `getMigrations()` plans and applies its own tables at boot. App tables use Kysely's `Migrator` (`app_migration` table). Tests run the same code on in-process PGlite. |
| Per-user WhatsApp data | Filesystem per user: `$HOSTED_DATA_DIR/users/<userId>/{auth/, whatsapp.db, media/}`, mode 0700 | Baileys needs a credentials directory per linked device anyway; reusing the SQLite + FTS5 store unchanged gives physical isolation (no shared table where a missing `WHERE user_id` could leak), trivial per-user wipe on unlink, and no message bodies in Postgres. Postgres holds identity, OAuth, and settings only. |
| Session runtime | One long-running Node process: custom `node:http` server owns `/mcp`, `/api/*`, `/api/auth/*`, `/.well-known/*`, `/healthz`; Next.js (App Router, Node runtime) is mounted as the fallback handler for pages | Baileys sockets are long-lived WebSockets with in-memory state; they cannot live in per-request or serverless route handlers. A single process with an in-memory `SessionManager` is the simplest correct design for a self-hosted product. The manager is the seam for a later split (see Scaling). |
| UI | Next.js 16 App Router pages: `/sign-in`, `/sign-up`, `/consent`, `/dashboard`, placeholder `/` | Functional and lightly styled; Phase 2 replaces the visuals. Pages are client components calling Better Auth's browser client and the dashboard API, so they need no server imports. |
| TLS | Caddy (compose profile `tls`) in front, or any external proxy | Automatic certificates; `flush_interval -1` keeps SSE responses streaming. |

## Process layout

```mermaid
flowchart LR
  subgraph Clients
    MC[MCP clients<br/>Claude / Codex / OpenCode / Capy]
    BR[Browser<br/>sign-in, consent, dashboard]
  end
  MC -- HTTPS --> CADDY[Caddy TLS]
  BR -- HTTPS --> CADDY
  CADDY --> APP
  subgraph APP[hosted app: one Node process]
    R[node:http router<br/>Host allowlist, CORS] --> WK["/.well-known/*<br/>/api/auth/* (Better Auth)"]
    R --> MCP["/mcp<br/>requireMcpAuth -> createMcpHandler"]
    R --> API["/api/* dashboard API<br/>session cookie"]
    R --> NEXT[Next.js pages]
    MCP --> SM[SessionManager]
    API --> SM
    SM --> U1["users/&lt;A&gt;: Baileys + SQLite"]
    SM --> U2["users/&lt;B&gt;: Baileys + SQLite"]
  end
  WK --> PG[(PostgreSQL<br/>users, sessions, OAuth clients/tokens, JWKS, settings)]
  API --> PG
  MCP --> PG
  U1 -- WebSocket --> WA[(WhatsApp)]
  U2 -- WebSocket --> WA
```

## MCP authorization flow

```mermaid
sequenceDiagram
  participant C as MCP client
  participant S as hosted app
  participant U as User (browser)
  C->>S: POST /mcp (no token)
  S-->>C: 401 WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp", scope="whatsapp:read whatsapp:send"
  C->>S: GET /.well-known/oauth-protected-resource/mcp
  C->>S: GET /.well-known/oauth-authorization-server
  alt CIMD client
    Note over C,S: client_id is an https URL; Better Auth fetches and validates the metadata document
  else DCR fallback
    C->>S: POST /api/auth/oauth2/register
  end
  C->>U: open /api/auth/oauth2/authorize?...&resource=APP_URL/mcp&code_challenge=...
  U->>S: /sign-in or /sign-up (signed oauth_query carried along)
  U->>S: /consent -> POST /api/auth/oauth2/consent
  S-->>C: redirect_uri?code=...&iss=APP_URL
  C->>S: POST /api/auth/oauth2/token (code + PKCE verifier + resource)
  S-->>C: JWT access token (aud=APP_URL/mcp) + refresh token
  C->>S: POST /mcp Authorization: Bearer <JWT>
  S->>S: verify, rate limit, open user's session lazily
  S-->>C: MCP response from the user's own store/socket
```

## Routes

| Path | Auth | Owner | Purpose |
| --- | --- | --- | --- |
| `GET /healthz` | none | app | `{ ok, name, version, database, transport, activeSessions }`; 503 when Postgres is down. No user data. |
| `GET /.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` | none, CORS `*` | Better Auth `mcp()` | RFC 9728: `resource`, `authorization_servers: [APP_URL]`, `scopes_supported: [whatsapp:read, whatsapp:send]` |
| `GET /.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` | none, CORS `*` | Better Auth | RFC 8414 / OIDC discovery; `client_id_metadata_document_supported: true`; `registration_endpoint` only when DCR is on |
| `/api/auth/*` | varies | Better Auth | sign-up/sign-in/sign-out, social callbacks, `oauth2/authorize`, `oauth2/consent`, `oauth2/continue`, `oauth2/token`, `oauth2/register`, `oauth2/revoke`, `oauth2/introspect`, `oauth2/userinfo`, `oauth2/public-client`, `oauth2/get-consents`, `jwks` |
| `POST /mcp` | Bearer JWT, `whatsapp:read` | app | Stateless MCP (2026-07-28 and 2025-era). 401 + `resource_metadata` challenge without/invalid token, 403 `insufficient_scope`, 429 + `Retry-After` over the per-user rate, 503 at session capacity. GET/DELETE answer 405 (stateless). |
| `/api/*` (below) | session cookie | app | Dashboard API |
| `/sign-in`, `/sign-up`, `/consent`, `/dashboard`, `/` | page | Next.js | Auth and dashboard UI (Phase 2 restyles) |

Every request passes a Host allowlist (APP_URL host, loopback names, `HOSTED_ALLOWED_HOSTS`). `/mcp` accepts any `Origin` (bearer tokens are never sent ambiently, and browser-based clients such as MCP Inspector need CORS). Pages are served with `X-Frame-Options: DENY` and `frame-ancestors 'none'` so the consent screen cannot be clickjacked.

## Dashboard API

All bodies are JSON. Every route except `/api/config` needs the Better Auth session cookie (401 `{ error: "unauthorized" }` otherwise) and acts only on the signed-in user. Non-GET routes require `Origin: APP_URL` (403 otherwise) and `Content-Type: application/json` (415). Responses are `Cache-Control: no-store`. Errors are `{ error: <code>, message }`. Types live in [`hosted/server/api.ts`](../hosted/server/api.ts) and the browser fetchers in [`hosted/lib/api.ts`](../hosted/lib/api.ts).

| Method and path | Body | Response |
| --- | --- | --- |
| `GET /api/config` (public) | | `{ appName, appUrl, mcpUrl, signupEnabled, socialProviders: ("github"\|"google")[] }` |
| `GET /api/me` | | `{ user: { id, email, name, image, emailVerified, createdAt }, mcp: { url, resource, scopes } }` |
| `GET /api/whatsapp/status` | | `WhatsAppStatus`: `{ status: ConnectionStatus, paired, sessionActive, sendEnabled, qrPngDataUrl \| null, limits }` |
| `POST /api/whatsapp/pairing` | `{ method?: "qr" \| "phone_code", phoneNumber?: "15551234567" }` | `WhatsAppStatus` with `status.pairing` (QR payload or 8-char code) and `qrPngDataUrl` for QR. Waits up to 20 s for the challenge. 429 over `HOSTED_PAIRING_RATE_PER_HOUR`. Poll `/status` every few seconds until `connected`; request a new QR when it expires (~160 s). |
| `POST /api/whatsapp/sending` | `{ enabled: boolean }` | `{ sendEnabled }`. Default false for every new user. |
| `POST /api/whatsapp/logout` | `{ confirm: true }` | `{ status }`. Unlinks the device, deletes `users/<id>/` (credentials, message DB, media), resets sending to off. |
| `GET /api/clients` | | `{ clients: [{ consentId, clientId, name, uri, scopes, createdAt, updatedAt }] }` |
| `DELETE /api/clients/:consentId` | | `{ revoked: true }` or 404. Deletes the consent and that client's refresh/opaque tokens for this user; outstanding JWTs expire within the access-token TTL. |

`ConnectionStatus` is the existing contract model: `{ state: disconnected|connecting|awaiting_pairing|connected|logged_out, transport, account, pairing, lastError, since }`.

## Tenancy and safety

- **Identity mapping.** The access token's `sub` is the Better Auth user id. `/mcp` and the dashboard API pass only that id to `SessionManager`; no tool or route accepts a user id from the client. User ids are validated against `[A-Za-z0-9_-]{1,128}` before being used as a directory name.
- **Isolation.** Each user has their own directory, SQLite database, Baileys credentials, and socket. Tested: user B cannot list, search, or fetch user A's chats or messages, and pairing or unlinking one user leaves the other untouched.
- **Lazy start.** Nothing opens for a user until their first MCP call or dashboard pairing request. A user without credentials gets no socket and no QR until they ask to pair. Users with saved credentials reconnect on open, and at boot when `HOSTED_RECONNECT_ON_BOOT=true` (default) so their history keeps syncing.
- **Read-only by default.** Send tools (`whatsapp_send_text`, `whatsapp_send_media`) are hidden unless the user turned sending on in the dashboard **and** the token carries `whatsapp:send`. Hidden, not just refused, as in the standalone server.
- **Limits** (env, per user unless noted): MCP requests/minute (120), sends/minute (10) and /day (200), pairing attempts/hour (10), active sessions per process (200; idle sessions that are not connected are evicted first, connected ones never), media size (8 MiB for base64 or URL media; request bodies capped accordingly), Better Auth's own limits on sign-in (10/min/IP), sign-up (20/h/IP), registration (30/h/IP).
- **Media.** URL media goes through the existing SSRF-guarded fetcher (public addresses only, pinned DNS, redirect re-checks, size and time caps). Downloads are returned inline only; hosted mode never writes files to disk or returns server paths (`saveMediaToDisk: false`), and asks the client to raise `maxInlineBytes` (max 10 MB) instead.
- **CIMD fetches** use Better Auth's Node transport (public addresses only, pinned DNS, no redirects, concurrency and rate budgets).
- **Sign-up gate.** `HOSTED_SIGNUP_ENABLED=false` closes sign-ups; `HOSTED_SIGNUP_ALLOWLIST` restricts them to listed emails or `@domains` (applies to social sign-in too).
- **Secrets.** `BETTER_AUTH_SECRET` signs cookies and the signed OAuth query and encrypts JWKS private keys at rest. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` when APP_URL is https.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `APP_URL` | required | Public origin. HTTPS required except `localhost`/`127.0.0.1`/`[::1]`. No path. The MCP resource is `APP_URL/mcp`. |
| `BETTER_AUTH_SECRET` | required | ≥ 32 chars (`openssl rand -base64 48`). |
| `DATABASE_URL` | required | `postgres://...` (compose builds it). |
| `DATABASE_POOL_MAX` | 10 | |
| `APP_NAME` | WhatsApp MCP | |
| `HOST` / `PORT` | 127.0.0.1 / 3000 | The image sets `HOST=0.0.0.0`. |
| `HOSTED_DATA_DIR` | ./data | `/data` in the image (volume `userdata`). |
| `HOSTED_TRANSPORT` | baileys | `fake` gives every user an in-memory account that "pairs" 3 s after a QR is shown (demos, smoke tests). |
| `HOSTED_ALLOWED_HOSTS` | empty | Extra Host header names. |
| `HOSTED_TRUST_PROXY` | false | Use `X-Forwarded-For` for client IPs (set true behind Caddy). |
| `HOSTED_SERVE_UI` | true | false = API only (tests). |
| `HOSTED_SIGNUP_ENABLED` / `HOSTED_SIGNUP_ALLOWLIST` | true / empty | |
| `HOSTED_DCR_ENABLED` | true | Anonymous RFC 7591 registration. |
| `HOSTED_RECONNECT_ON_BOOT` | true | |
| `HOSTED_MAX_SESSIONS`, `HOSTED_MEDIA_MAX_BYTES`, `HOSTED_MCP_RATE_PER_MINUTE`, `HOSTED_SEND_RATE_PER_MINUTE`, `HOSTED_SEND_RATE_PER_DAY`, `HOSTED_PAIRING_RATE_PER_HOUR`, `HOSTED_ACCESS_TOKEN_TTL_SECONDS` | 200, 8 MiB, 120, 10, 200, 10, 900 | |
| `GITHUB_CLIENT_ID/SECRET`, `GOOGLE_CLIENT_ID/SECRET` | unset | Set both of a pair to enable that provider. Callback: `APP_URL/api/auth/callback/<provider>`. |

## Code map

| File | Role |
| --- | --- |
| `hosted/server/config.ts` | Env parsing, APP_URL rules, scopes, sign-up gate |
| `hosted/server/auth.ts` | Better Auth options (`mcp`, `cimd`, `jwt`, social, rate limits) and migrations |
| `hosted/server/db.ts` | Kysely/Postgres, app migrations, settings, connected-client queries |
| `hosted/server/sessions.ts` | `SessionManager` and the `TransportFactory` seam (Baileys, dev fake) |
| `hosted/server/mcp.ts` | `requireMcpAuth` + `createMcpHandler` per user, transport guard (send/pairing limits, logout wipe) |
| `hosted/server/api.ts` | Dashboard API |
| `hosted/server/app.ts` | Router, CORS, health, composition |
| `hosted/server/main.ts` / `migrate.ts` | Process entry (Next.js mount, boot reconnect, graceful shutdown) / migrations only |
| `hosted/app/*`, `hosted/lib/*` | Next.js pages and browser clients |
| `hosted/test/*` | Vitest on PGlite with fake transports |

## Development

```sh
pnpm install
pnpm build                                     # root library (hosted imports dist/)
cd hosted
cp .env.example .env                           # APP_URL=http://localhost:3000, DATABASE_URL=..., HOSTED_TRANSPORT=fake
pnpm dev                                       # custom server + Next dev on :3000
pnpm typecheck && pnpm test && pnpm build      # or from the root: pnpm hosted:verify
```

A local Postgres for development: `docker run -d --name wa-hosted-pg -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5433:5432 postgres:17-alpine` and `DATABASE_URL=postgres://postgres:dev@127.0.0.1:5433/postgres`.

## Deployment

```sh
cp hosted/.env.example hosted/.env        # APP_URL, DOMAIN, BETTER_AUTH_SECRET, POSTGRES_PASSWORD
docker compose -f hosted/compose.yaml --profile tls up -d --build
curl https://$DOMAIN/healthz
```

- Services: `postgres` (volume `pgdata`), `app` (volume `userdata` at `/data`, published on `127.0.0.1:${HOSTED_PORT:-3000}`), `caddy` (profile `tls`, ports 80/443). Point DNS for `DOMAIN` at the host first.
- Migrations run at every boot (idempotent). `node dist/server/migrate.js` runs them alone.
- Using an existing proxy instead of Caddy: forward to `127.0.0.1:3000`, preserve `Host`, set `X-Forwarded-For`, disable response buffering for `/mcp` (SSE), and set `HOSTED_TRUST_PROXY=true`.
- Back up `pgdata` (accounts, OAuth clients, signing keys) and `userdata` (linked devices and message stores). Losing `pgdata` invalidates every issued token; losing `userdata` forces users to re-pair.
- Graceful shutdown (SIGTERM) closes HTTP, disconnects every WhatsApp socket keeping credentials, and closes the pool.

## Scaling and later splits

The process is single-instance by design: WhatsApp allows one live socket per linked device, and the rate limiters and session registry are in memory. To scale out later, move `SessionManager` into a worker service that owns sockets and stores (sharded by user id), have the web tier call it over an internal RPC that mirrors `SessionManager`'s methods, and move rate limits to Postgres or Redis (Better Auth supports `rateLimit.storage: "database"`). The `TransportFactory` and `SessionManager` interfaces are the seams for that change; `/mcp` and the API do not touch Baileys directly.

## Testing

`hosted/test` (vitest, PGlite in process, no network, no real WhatsApp):

- `oauth.test.ts`: health; PRM at both paths; AS/OIDC metadata with root issuer, CIMD flag, registration endpoint; CORS preflight; 401 challenge with `resource_metadata` and scopes; garbage token → `invalid_token`; signed-out authorize → `/sign-in` with signed query; DCR (native inference, resource link); full sign-up → authorize → consent → token with PKCE → MCP tool call (2025-era and 2026-07-28); refresh; wrong-audience token signed with the server key → 401; unlinked resource refused; missing `whatsapp:read` → 403 `insufficient_scope`; consent denial; CIMD client end to end; DCR disabled.
- `tenancy.test.ts`: dashboard API auth and cross-origin refusal; QR and phone-code pairing per user through the API; separate directories and stores; two-user isolation across list/search/get/status; read-only default (send tools hidden), enabling sending for one user only, per-user send rate limit, `whatsapp:send` scope gate; inline-only media; connected clients list and revoke (cross-user revoke is 404); unlink wipes only that user's data; MCP 429; sign-up allowlist.
- `sessions.test.ts`: lazy open and de-duplication, path-safe user ids, QR pairing and reconnect from credentials, boot reconnect, capacity and eviction rules, logout wipe.
- `config.test.ts`: env validation.

Not covered by automated tests: real Baileys pairing per user (manual, like the standalone server), real CIMD documents from Claude/Codex hosts, and the browser pages beyond build and smoke checks.

## Phase 2

- **Design/UI:** landing page and docs pages at `/` and `/docs`, restyle `/sign-in`, `/sign-up`, `/consent` (keep: the signed query must stay in the page URL, consent shows the `client_id` host and the `whatsapp:send` opt-out), dashboard per the design thread using the API above; per-client setup snippets (Claude Code `claude mcp add --transport http`, Codex, OpenCode, Capy).
- **Accounts:** email verification and password reset (needs a mailer), account deletion (delete Better Auth user → cascade settings, call `SessionManager.logout`), optional 2FA.
- **Clients:** verify the real OAuth flow from Claude Code, Codex, OpenCode, Capy, and claude.ai against a public HTTPS deployment; decide whether to keep DCR on and whether to switch `legacy` to `"reject"` once clients speak 2026-07-28.
- **Operations:** production deploy doc (domain, DNS, backups, upgrades), metrics/log redaction review, persistent rate limits if more than one instance, admin view of sessions.
