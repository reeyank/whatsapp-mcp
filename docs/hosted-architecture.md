# Hosted architecture (multi-tenant)

Status: implemented and deployed. The reference hosted deployment runs at [https://whatsapp.reeyan.md](https://whatsapp.reeyan.md): email/password accounts (no social sign-in), OAuth 2.1 for MCP clients (CIMD + DCR fallback), one isolated WhatsApp session per user, password reset and optional email verification over Nightmail or SMTP, account deletion, a dashboard API, and Next.js landing, docs, auth, consent, and dashboard pages. See the [README](../README.md#use-hosted) for the hosted quickstart and client setup.

The standalone self-hosted server (`src/`, `whatsapp-mcp serve`/`stdio`, the root `Dockerfile` and `compose.yaml`) is unchanged and keeps its own build and tests. See [architecture.md](architecture.md) for it.

## Decisions

| Concern | Choice | Why |
| --- | --- | --- |
| Layout | pnpm workspace: root package stays the standalone server; `hosted/` is a second package (`@whatsapp-mcp/hosted`) that depends on it (`whatsapp-mcp: workspace:*`) | Reuses the tool contract, handlers, store, transports, and SSRF guard as a library without moving or forking them. Root `pnpm typecheck/test/build` and the root Docker image are untouched (verified: root image still builds with `--frozen-lockfile`). The root package gained an `exports` map pointing at `dist/`. |
| Auth | Better Auth 1.7.31: `emailAndPassword` (email/password accounts only), `jwt()`, `@better-auth/mcp` `mcp()` (the OAuth 2.1 provider), `@better-auth/cimd` `cimd()` with `metadataProfile: "mcp-2026-07-28"` | Official MCP authorization profile: RFC 9728 protected resource metadata, RFC 8414 AS metadata, RFC 8707 resource binding, PKCE S256, CIMD client identity, refresh tokens. |
| Email flows | Better Auth `emailAndPassword.sendResetPassword` and `emailVerification.sendVerificationEmail`, backed by `hosted/server/email.ts` (Nightmail HTTP API, `nodemailer` SMTP, or non-production log). Links are built from `APP_URL`: `/reset-password?token=...` for reset and `/api/auth/verify-email?token=...&callbackURL=/dashboard?verified=1` for verification. Verification is optional via `HOSTED_REQUIRE_EMAIL_VERIFICATION` (default false). Reset tokens are single-use, expire in 1 h, and a reset revokes all sessions plus the user's OAuth tokens/consents. | Local sign-up works without a mailer; non-production logs links, production fails closed without an email provider and never logs or returns tokens/links. Requiring clients to re-authorize after a password reset closes `offline_access` refresh tokens that otherwise outlive sessions. |
| Account deletion | `DELETE /api/account` with `{ "confirm": true }`: unlinks and wipes `users/<id>/`, then in one Postgres transaction deletes `whatsapp_settings`, OAuth tokens/consents/owned clients, verification rows, sessions, accounts, and the user; clears the session cookie. `/mcp` verifies the token subject still exists, so an outstanding JWT fails immediately after deletion. | One clean contract for the dashboard danger zone, a complete per-tenant wipe, and immediate invalidation of outstanding access tokens. Other users' sessions and shared anonymous OAuth client registrations are untouched. |
| Issuer | `APP_URL` root (`jwt({ jwt: { issuer: APP_URL } })`), endpoints under `/api/auth/oauth2/*` | AS metadata then lives at the bare `/.well-known/oauth-authorization-server` (and `/.well-known/openid-configuration`), which every MCP client generation probes, including 2025-03 clients that only look at the root. A `/api/auth` issuer path would need path-inserted discovery that older clients skip. |
| Client registration | CIMD first; DCR fallback on by default (`HOSTED_DCR_ENABLED`) with `clientRegistrationDefaultApplicationType: "infer"` | MCP 2026-07-28 prefers CIMD; Claude Code, Codex, OpenCode, Cursor and older clients still register dynamically, often with loopback or custom-scheme callbacks and no `application_type`. "infer" registers those as native clients without loosening web-client redirect rules. Registration is rate limited (30/hour/IP). |
| Access tokens | JWT (RFC 9068) signed by the JWT plugin key, `aud = APP_URL/mcp`, `iss = APP_URL`, 15-minute TTL (`HOSTED_ACCESS_TOKEN_TTL_SECONDS`), rotating refresh tokens | `requireMcpAuth` verifies signature, issuer, audience, expiry, and scope in-process (no introspection round trip). The JWT plugin's `/token` route and `set-auth-jwt` header are disabled so no session JWT shares the signing key. Short TTL bounds how long a revoked client keeps access. |
| Scopes | `whatsapp:read` (required for `/mcp`), `whatsapp:send` (needed for send tools), plus `openid profile email offline_access` | Challenges advertise both MCP scopes so clients ask for them once; the consent page lets the user untick `whatsapp:send`. |
| MCP transport | Official SDK v2 `createMcpHandler`, stateless, `legacy: "stateless"` (default) | Serves 2026-07-28 and 2025-era clients from one factory. Better Auth recommends `legacy: "reject"`; we keep legacy serving because current Claude/Codex/OpenCode releases still speak 2025-era Streamable HTTP. Revisit once they all negotiate 2026-07-28. |
| Database | PostgreSQL through Better Auth's built-in Kysely adapter (`pg` pool) | No schema codegen step (Drizzle would need `auth generate` on every plugin change); Better Auth's `getMigrations()` plans and applies its own tables at boot. App tables use Kysely's `Migrator` (`app_migration` table). Tests run the same code on in-process PGlite. |
| Per-user WhatsApp data | Filesystem per user: `$HOSTED_DATA_DIR/users/<userId>/{key.json, auth/, whatsapp.db}`, mode 0700, encrypted at rest by the app | Physical per-tenant isolation (no shared table where a missing `WHERE user_id` could leak), trivial per-user wipe on unlink, and no message bodies in Postgres. Postgres holds identity, OAuth, and settings only. |
| Data encryption at rest | Shared envelope encryption in the root `src/security/` module: each user gets a random 32-byte DEK wrapped with AES-256-GCM under the master key in `HOSTED_DATA_ENCRYPTION_KEY` (`key.json`, AAD bound to user/purpose). Every stored value uses AES-256-GCM with fresh random nonces and AAD bound to user/file/row/purpose, using HKDF subkeys for store content, auth content, opaque auth filenames, and blind indexes. `whatsapp.db` stores ciphertext for chats, contacts, message ids/senders/text/captions/media metadata/raw payloads/status; `auth/` stores encrypted `creds.enc` and opaque `k-<hmac>.enc` entries via an encrypted auth-state adapter. Search uses keyed HMAC token hashes + blind indexes and decrypts candidates in memory; no plaintext FTS table. Missing/invalid key fails startup; startup preflight decrypts/verifies every existing entry before serving. | Keeps the zero-native-dependency node:sqlite build working on Node 24/Docker (no SQLCipher) while removing plaintext message/credential content from the volume, WAL/SHM/temp files, and raw backups. Blind indexes leak only equality/frequency/timestamps/row counts; the running server and anyone with the master key can decrypt data. Shared with self-hosted so both products deliver the same security and behavior. |
| Retention and migration | Default retention 30 days and 10,000 stored messages per user (`HOSTED_MESSAGE_RETENTION_DAYS`, `HOSTED_MAX_STORED_MESSAGES`, `HOSTED_RETENTION_SWEEP_INTERVAL_SECONDS`), enforced at startup, on periodic sweeps, and after write events; deletions remove search tokens, `secure_delete` zeroes pages, and startup/sweeps `VACUUM` + WAL-checkpoint. Existing plaintext `users/<id>/{whatsapp.db,auth/*.json}` is migrated automatically and idempotently at startup: create wrapped DEK, encrypt auth entries and delete plaintext originals, build/verify encrypted store in `whatsapp.db.migrating`, remove legacy sidecars, atomically rename, clean temps; session creds survive so reconnect needs no QR; expired/over-cap messages are purged. Wrong/missing key or tampered data aborts startup before serving. | Bounds what a compromise can expose and makes existing live accounts migrate safely without manual data handling or re-pairing. |
| Hardening | `disableOriginCheck: false` and `disableCSRFCheck: false` (including under `NODE_ENV=test`, where Better Auth otherwise skips origin checks), `trustedOrigins: [APP_URL]`, HttpOnly + SameSite=Lax + Secure-on-HTTPS cookies (7-day session, 1-day update), same-origin `Origin` check on dashboard API mutations, production loopback Host header allowance only from loopback peers, added rate limits on password reset/verification mail, and 10–128 character passwords. | Prevents a test-mode bypass from hiding open-redirect/CSRF issues, restricts Host header attacks behind Caddy, and keeps brute-force and email-abuse surfaces bounded. |
| Session runtime | One long-running Node process: custom `node:http` server owns `/mcp`, `/api/*`, `/api/auth/*`, `/.well-known/*`, `/healthz`; Next.js (App Router, Node runtime) is mounted as the fallback handler for pages | Baileys sockets are long-lived WebSockets with in-memory state; they cannot live in per-request or serverless route handlers. A single process with an in-memory `SessionManager` is the simplest correct design for a self-hosted product. The manager is the seam for a later split (see Scaling). |
| UI | Next.js 16 App Router: `/`, `/docs`, `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/consent`, `/dashboard` | Landing and docs are server-rendered with one shared theme/token layer; auth, consent, and dashboard pages call Better Auth's browser client and the dashboard API, so they need no server imports. |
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
| `GET /healthz` | none | app | `{ ok, name, version, database, transport, dataEncryption, activeSessions }`; 503 when Postgres is down. Startup data-protection preflight must succeed before the app listens, so a wrong/missing key or undecryptable/tampered user data prevents serving and health entirely. No user data. |
| `GET /.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp` | none, CORS `*` | Better Auth `mcp()` | RFC 9728: `resource`, `authorization_servers: [APP_URL]`, `scopes_supported: [whatsapp:read, whatsapp:send]` |
| `GET /.well-known/oauth-authorization-server`, `/.well-known/openid-configuration` | none, CORS `*` | Better Auth | RFC 8414 / OIDC discovery; `client_id_metadata_document_supported: true`; `registration_endpoint` only when DCR is on |
| `/api/auth/*` | varies | Better Auth | sign-up/sign-in/sign-out, `request-password-reset`, `reset-password`, `send-verification-email`, `verify-email`, `oauth2/authorize`, `oauth2/consent`, `oauth2/continue`, `oauth2/token`, `oauth2/register`, `oauth2/revoke`, `oauth2/introspect`, `oauth2/userinfo`, `oauth2/public-client`, `oauth2/get-consents`, `jwks` |
| `POST /mcp` | Bearer JWT, `whatsapp:read` | app | Stateless MCP (2026-07-28 and 2025-era). 401 + `resource_metadata` challenge without/invalid token, 403 `insufficient_scope`, 429 + `Retry-After` over the per-user rate, 503 at session capacity. GET/DELETE answer 405 (stateless). |
| `/api/*` (below) | session cookie | app | Dashboard API |
| `/`, `/docs`, `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/consent`, `/dashboard` | page | Next.js | Landing, docs, auth, consent, and dashboard UI |

Every request passes a Host allowlist (APP_URL host, loopback names, `HOSTED_ALLOWED_HOSTS`). `/mcp` accepts any `Origin` (bearer tokens are never sent ambiently, and browser-based clients such as MCP Inspector need CORS). Pages are served with `X-Frame-Options: DENY` and `frame-ancestors 'none'` so the consent screen cannot be clickjacked.

## Dashboard API

All bodies are JSON. Every route except `/api/config` needs the Better Auth session cookie (401 `{ error: "unauthorized" }` otherwise) and acts only on the signed-in user. Non-GET routes require `Origin: APP_URL` (403 otherwise) and `Content-Type: application/json` (415). Responses are `Cache-Control: no-store`. Errors are `{ error: <code>, message }`. Types live in [`hosted/server/api.ts`](../hosted/server/api.ts) and the browser fetchers in [`hosted/lib/api.ts`](../hosted/lib/api.ts).

| Method and path | Body | Response |
| --- | --- | --- |
| `GET /api/config` (public) | | `{ appName, appUrl, mcpUrl, signupEnabled }` |
| `GET /api/me` | | `{ user: { id, email, name, image, emailVerified, createdAt }, mcp: { url, resource, scopes } }` |
| `GET /api/whatsapp/status` | | `WhatsAppStatus`: `{ status: ConnectionStatus, paired, sessionActive, sendEnabled, qrPngDataUrl \| null, limits }` |
| `POST /api/whatsapp/pairing` | `{ method?: "qr" \| "phone_code", phoneNumber?: "15551234567" }` | `WhatsAppStatus` with `status.pairing` (QR payload or 8-char code) and `qrPngDataUrl` for QR. Waits up to 20 s for the challenge. 429 over `HOSTED_PAIRING_RATE_PER_HOUR`. Poll `/status` every few seconds until `connected`; request a new QR when it expires (~160 s). |
| `POST /api/whatsapp/sending` | `{ enabled: boolean }` | `{ sendEnabled }`. Default false for every new user. |
| `POST /api/whatsapp/logout` | `{ confirm: true }` | `{ status }`. Unlinks the device, deletes `users/<id>/` (credentials, message DB, media), resets sending to off. |
| `DELETE /api/account` | `{ "confirm": true }` (JSON; missing/false/other → 400 `invalid_argument`) | `{ ok: true }`, with `Set-Cookie` expiring the session cookie. 401 without a session, 403 cross-origin. Unlinks WhatsApp and deletes `users/<id>/`, then transactionally deletes the Better Auth user, sessions, accounts, verification rows, OAuth access/refresh tokens and consents, user-owned `oauthClient` rows, and `whatsapp_settings`. Other users and shared OAuth client registrations are untouched. Outstanding JWT access tokens for the deleted user get 401 on the next `/mcp` call. A stale cookie on retry is 401. |
| `GET /api/clients` | | `{ clients: [{ consentId, clientId, name, uri, scopes, createdAt, updatedAt }] }` |
| `DELETE /api/clients/:consentId` | | `{ revoked: true }` or 404. Deletes the consent and that client's refresh/opaque tokens for this user; outstanding JWTs expire within the access-token TTL. |

`ConnectionStatus` is the existing contract model: `{ state: disconnected|connecting|awaiting_pairing|connected|logged_out, transport, account, pairing, lastError, since }`.

## Account lifecycle and email

### Password reset

1. The UI calls `POST /api/auth/request-password-reset` (`authClient.requestPasswordReset({ email, redirectTo? })`) with `{ email, redirectTo? }` and a same-origin `Origin`. `redirectTo`, when supplied, must be a safe relative path or on `APP_URL`; any other origin is rejected with 403 (`INVALID_REDIRECT_URL`). The endpoint always answers 200 with the generic "If this email exists…" message for known and unknown emails, and is rate limited to 10 requests / 15 min / IP.
2. On a known account Better Auth creates a single-use reset token (TTL `HOSTED_RESET_PASSWORD_EXPIRES_IN`, default 3600 s) and calls the mailer. The email contains `${APP_URL}/reset-password?token=<token>` (built from `APP_URL`, not from the request's `redirectTo`). Outside production with no provider configured, the full message/link is logged for local development; in production without a provider the request is refused with 503 `{ error: "email_unavailable" }` before Better Auth runs, and no token is created or logged.
3. The UI `/reset-password` page reads `token` from the query string and calls `POST /api/auth/reset-password` (`authClient.resetPassword({ token, newPassword })`) with JSON `{ token, newPassword }`, same-origin. Passwords are 10–128 characters. Success is `{ status: true }`.
4. A successful reset consumes the token, changes the password, revokes every Better Auth session for that user (`revokeSessionsOnPasswordReset: true`), deletes that user's OAuth access/refresh tokens and connected-client consent rows, and invalidates the old password. Reused, unknown, or expired tokens return 400. Outstanding JWT access tokens (`aud = APP_URL/mcp`) remain accepted until they expire (≤ `HOSTED_ACCESS_TOKEN_TTL_SECONDS`, default 15 min), and the client must re-authorize because its refresh token and consent are gone.
5. Invalid/expired/reused tokens return Better Auth's JSON error (`{ message, code }`); the reset page should show a generic "link invalid or expired" message.

### Email verification

- **Default (off).** `HOSTED_REQUIRE_EMAIL_VERIFICATION=false`: sign-up signs the user in immediately, sends no verification email, and `/api/me` reports `emailVerified: false`. The verification endpoints are still available for signed-in users who want to verify.
- **Required.** With `HOSTED_REQUIRE_EMAIL_VERIFICATION=true` (and Nightmail or SMTP in production), Better Auth sets `autoSignIn: false`, `requireEmailVerification: true`, `sendOnSignUp: true`, `sendOnSignIn: true`, and `autoSignInAfterVerification: true`. This gates email/password sign-in:
  - `POST /api/auth/sign-up/email` returns 200 `{ token: null, user }` with no session cookie and emails `${APP_URL}/api/auth/verify-email?token=<token>&callbackURL=/dashboard?verified=1` (TTL `HOSTED_VERIFICATION_EXPIRES_IN`, default 3600 s).
  - Sign-in before verification returns 403 (`EMAIL_NOT_VERIFIED`) and re-sends the verification email.
  - Opening the emailed link verifies the address, creates a session cookie, and redirects (302) to `/dashboard?verified=1`. Invalid or expired links redirect to the callback URL with `?error=INVALID_TOKEN` or `?error=TOKEN_EXPIRED`.
  - A signed-in unverified user can resend via `POST /api/auth/send-verification-email` (`authClient.sendVerificationEmail({ email, callbackURL? })`), same-origin, rate limited to 10/15 min/IP.
- **Production mailer rule.** In production, `request-password-reset`, `send-verification-email`, and `change-email` answer `503 { error: "email_unavailable", message: "Email delivery is not configured on this server" }` before Better Auth runs when no email provider is configured; tokens and links are never logged or returned. `HOSTED_REQUIRE_EMAIL_VERIFICATION=true` in production without Nightmail or SMTP is a startup configuration error. Partial provider config (Nightmail key without FROM, invalid API URL, mixed Nightmail and SMTP settings, SMTP host without FROM, user without password, etc.) is also a startup error. When a configured provider fails at runtime, auth callbacks map it to a clean 503 `EMAIL_UNAVAILABLE` (Better Auth's background password-reset send logs only the clean message and still returns the generic 200), and provider/API details or tokens never reach logs or responses.
- **Provider selection and log mode.** `HOSTED_EMAIL_PROVIDER` is `nightmail`, `smtp`, or `log`. If unset, `NIGHTMAIL_API_KEY`/`NIGHTMAIL_API_URL` infers `nightmail`, SMTP host/FROM/user/pass infers `smtp`, and otherwise the provider is `log`. `log` prints message bodies and links only outside production; in production it fails closed like an unconfigured mailer (`503 email_unavailable`, no link logging).
- **Nightmail settings (recommended).** `HOSTED_EMAIL_PROVIDER=nightmail`, `NIGHTMAIL_API_KEY`, `HOSTED_EMAIL_FROM` (e.g. `WhatsApp MCP <noreply@example.com>` at a domain verified in the Nightmail workspace), and optional `NIGHTMAIL_API_URL` (default `https://nightmail.dev`; https origin only, no path). Create a lasting workspace API key with send permission limited to the verified sending domain in the Nightmail dashboard; the key is sent only in the `Authorization: Bearer` header. Delivery is `POST /v1/emails/send` with JSON `{ from, to, subject, html, text, kind: "transactional" }` and a 10 s `AbortSignal` timeout, accepting any 2xx (Nightmail returns 202). Non-2xx JSON/HTML, timeout, and network failures become clean `EmailDeliveryError`s with only the HTTP status and a short uppercase error code — never the API key, raw error body, or email token/link.
- **SMTP settings (alternative).** `HOSTED_SMTP_HOST`, `HOSTED_SMTP_PORT` (default 587; 465 when `HOSTED_SMTP_SECURE` is unset), `HOSTED_SMTP_SECURE` (`true`/`false`), `HOSTED_SMTP_USER` + `HOSTED_SMTP_PASS` (both or neither; unauthenticated relays may omit), `HOSTED_SMTP_FROM` (required with host; `HOSTED_EMAIL_FROM` is used when unset). Existing SMTP-only deployments keep working without setting `HOSTED_EMAIL_PROVIDER`. Delivery uses `nodemailer` with TLS ≥1.2 and 10–30 s timeouts. Use a domain-verified sender and SPF/DKIM at your provider.
- **Frontend.** `/forgot-password` posts `authClient.requestPasswordReset({ email, redirectTo: origin + '/reset-password' })` and shows a neutral success message; `/reset-password` reads `token`, validates a 10–128 character password with confirmation, posts `authClient.resetPassword({ newPassword, token })`, and shows a success state linking to sign-in (prior sessions and clients are revoked, so the user signs in again). Sign-in maps `EMAIL_NOT_VERIFIED` to a check-your-inbox message; `503 email_unavailable` maps to an email-delivery-unavailable message. Email links are generated only from `APP_URL`, so `APP_URL` must be the real public HTTPS origin in production.

## Tenancy and safety

- **Identity mapping.** The access token's `sub` is the Better Auth user id. `/mcp` and the dashboard API pass only that id to `SessionManager`; no tool or route accepts a user id from the client. User ids are validated against `[A-Za-z0-9_-]{1,128}` before being used as a directory name.
- **Isolation.** Each user has their own directory, SQLite database, Baileys credentials, and socket. Tested: user B cannot list, search, or fetch user A's chats or messages, and pairing or unlinking one user leaves the other untouched.
- **Lazy start.** Nothing opens for a user until their first MCP call or dashboard pairing request. A user without credentials gets no socket and no QR until they ask to pair. Users with saved credentials reconnect on open, and at boot when `HOSTED_RECONNECT_ON_BOOT=true` (default) so their history keeps syncing.
- **Read-only by default.** Send tools (`whatsapp_send_text`, `whatsapp_send_media`) are hidden unless the user turned sending on in the dashboard **and** the token carries `whatsapp:send`. Hidden, not just refused, as in the standalone server.
- **Limits** (env, per user unless noted): MCP requests/minute (120), sends/minute (10) and /day (200), pairing attempts/hour (10), active sessions per process (200; idle sessions that are not connected are evicted first, connected ones never), media size (8 MiB for base64 or URL media; request bodies capped accordingly), Better Auth's own limits on sign-in (10/min/IP), sign-up (20/h/IP), registration (30/h/IP), password-reset requests (10/15 min/IP), reset submissions (20/15 min/IP), verification-email sends (10/15 min/IP).
- **Media.** URL media goes through the existing SSRF-guarded fetcher (public addresses only, pinned DNS, redirect re-checks, size and time caps). Downloads are returned inline only; hosted mode never writes files to disk or returns server paths (`saveMediaToDisk: false`), and asks the client to raise `maxInlineBytes` (max 10 MB) instead.
- **CIMD fetches** use Better Auth's Node transport (public addresses only, pinned DNS, no redirects, concurrency and rate budgets).
- **Sign-up gate.** `HOSTED_SIGNUP_ENABLED=false` closes sign-ups; `HOSTED_SIGNUP_ALLOWLIST` restricts them to listed emails or `@domains`.
- **Origin and redirect validation.** Better Auth `trustedOrigins` is exactly `[APP_URL]`; origin/callback checks are pinned on (`disableOriginCheck: false`, `disableCSRFCheck: false`) even when `NODE_ENV=test`. Password-reset `redirectTo`, email-verification `callbackURL`, and OAuth client redirect URIs are validated by Better Auth; our emailed links are always built from normalized `APP_URL`. The dashboard API rejects non-GET requests unless `Origin` equals `APP_URL` (or `Sec-Fetch-Site: same-origin` when `Origin` is absent).
- **Host allowlist.** Every request must present a Host matching the `APP_URL` hostname, `HOSTED_ALLOWED_HOSTS`, or (outside production) loopback names. In production, loopback Host names are accepted only from loopback sockets (for container health checks), so a public request through Caddy cannot bypass the allowlist with `Host: localhost`.
- **Passwords and sessions.** Passwords are 10–128 characters (Better Auth scrypt hashing). Sessions are 7-day server-side rows refreshed daily; a password reset revokes all sessions and OAuth grants. Cookies are `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` when `APP_URL` is HTTPS; the session cookie name gets the `__Secure-` prefix over HTTPS.
- **Account deletion.** `DELETE /api/account` requires the session cookie, same-origin `Origin`, and `{ "confirm": true }`. It removes the user's filesystem directory and DB rows, clears the cookie, and revokes every session; `/mcp` rejects tokens whose subject no longer exists. Other tenants' directories, messages, sessions, settings, and consents are untouched (tested).
- **Email secrecy.** Outside production, an unconfigured mailer logs the message body (including link) for convenience. In production, no email token, reset link, verification link, `NIGHTMAIL_API_KEY`, `HOSTED_SMTP_PASS`, or raw provider error body is ever logged or returned in an HTTP response; a missing or incomplete mailer fails closed.
- **Secrets.** `BETTER_AUTH_SECRET` signs cookies and the signed OAuth query and encrypts JWKS private keys at rest. `HOSTED_DATA_ENCRYPTION_KEY` is the master key wrapping every user's per-user data key for `userdata` at rest; it lives only in the environment/`hosted/.env` (mode 600) or a deployment secret store, never in the repo, `userdata`, or volume backups. Back it up separately from `userdata`; losing it makes encrypted user data and backups unrecoverable. `NIGHTMAIL_API_KEY` and `HOSTED_SMTP_PASS` live only in the environment/.env (mode 600). Never commit `hosted/.env`. Key material is never logged; startup errors name the env var, not its value.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `APP_URL` | required | Public origin. HTTPS required except `localhost`/`127.0.0.1`/`[::1]`. No path. The MCP resource is `APP_URL/mcp`. |
| `BETTER_AUTH_SECRET` | required | ≥ 32 chars (`openssl rand -base64 48`). |
| `DATABASE_URL` | required | `postgres://...` (compose builds it). |
| `DATABASE_POOL_MAX` | 10 | |
| `APP_NAME` | WhatsApp MCP | |
| `NODE_ENV` | development (image sets production) | `production` disables link logging, fails closed for email flows without an email provider, and requires Nightmail or SMTP with `HOSTED_REQUIRE_EMAIL_VERIFICATION=true`. |
| `HOSTED_REQUIRE_EMAIL_VERIFICATION` | false | Require clicking the emailed link before email/password sign-in. Default false keeps local sign-up usable without email. |
| `HOSTED_EMAIL_PROVIDER` | inferred | `nightmail`, `smtp`, or `log` (`log` is development-only and fails closed in production). When unset, `NIGHTMAIL_API_KEY` selects `nightmail`, SMTP host/FROM/user/pass selects `smtp`, otherwise `log`. Mixed Nightmail/SMTP settings without an explicit provider are a startup error. |
| `HOSTED_EMAIL_FROM` | unset | Sender address for the active provider, e.g. `"WhatsApp MCP <noreply@example.com>"` or `no-reply@wa.example.com`. Required with `HOSTED_EMAIL_PROVIDER=nightmail`; also accepted for SMTP when `HOSTED_SMTP_FROM` is unset. |
| `NIGHTMAIL_API_KEY`, `NIGHTMAIL_API_URL` | unset, `https://nightmail.dev` | Nightmail HTTP API provider for password reset and verification (recommended; verified sending domain). Key needs send permission limited to that domain; URL must be an https origin without a path. 10 s timeout; any 2xx accepted. Missing key or FROM with `nightmail` selected is a startup error. |
| `HOSTED_SMTP_HOST`, `HOSTED_SMTP_PORT`, `HOSTED_SMTP_SECURE`, `HOSTED_SMTP_USER`, `HOSTED_SMTP_PASS`, `HOSTED_SMTP_FROM` | unset, 587, auto (465 if port 465), unset, unset, unset | SMTP relay alternative for password reset and verification. Host requires FROM (`HOSTED_SMTP_FROM` or `HOSTED_EMAIL_FROM`); user/pass must be set together; unauthenticated relays may omit user/pass. Leaving every provider unset logs links outside production and returns 503 for email flows in production. |
| `HOSTED_RESET_PASSWORD_EXPIRES_IN`, `HOSTED_VERIFICATION_EXPIRES_IN` | 3600, 3600 | Token lifetimes in seconds (60–86400). |
| `HOST` / `PORT` | 127.0.0.1 / 3000 | The image sets `HOST=0.0.0.0`. |
| `HOSTED_DATA_DIR` | ./data | `/data` in the image (volume `userdata`). Per-user `key.json`, encrypted `auth/`, encrypted `whatsapp.db`. |
| `HOSTED_DATA_ENCRYPTION_KEY` | required | Master key wrapping each user's random data-encryption key (DEK). 32 random bytes as base64 or hex (`openssl rand -base64 32`); missing/invalid is a startup error in every environment (no plaintext fallback). Live only in env/secret store; back up separately. |
| `HOSTED_DATA_ENCRYPTION_KEY_ID` | `1` | Key id recorded in `key.json` envelopes for future master-key rotation. Changing it without re-wrapping existing user key files fails closed. |
| `HOSTED_MESSAGE_RETENTION_DAYS` | `30` | Max age of stored messages per user (1–3650). Cleanup runs at startup, on sweeps, and after writes. |
| `HOSTED_MAX_STORED_MESSAGES` | `10000` | Per-user message cap (1–1,000,000); oldest messages are removed beyond the cap. |
| `HOSTED_RETENTION_SWEEP_INTERVAL_SECONDS` | `3600` | Periodic retention cleanup interval (1–604800 s). |
| `HOSTED_TRANSPORT` | baileys | `baileys` for real accounts; `fake` gives every user an in-memory account that "pairs" 3 s after a QR is shown (development, tests, and smoke checks only — never real users). |
| `HOSTED_ALLOWED_HOSTS` | empty | Extra Host header names. |
| `HOSTED_TRUST_PROXY` | false | Use `X-Forwarded-For` for client IPs (set true behind Caddy). |
| `HOSTED_SERVE_UI` | true | false = API only (tests). |
| `HOSTED_SIGNUP_ENABLED` / `HOSTED_SIGNUP_ALLOWLIST` | true / empty | |
| `HOSTED_DCR_ENABLED` | true | Anonymous RFC 7591 registration. |
| `HOSTED_RECONNECT_ON_BOOT` | true | |
| `HOSTED_MAX_SESSIONS`, `HOSTED_MEDIA_MAX_BYTES`, `HOSTED_MCP_RATE_PER_MINUTE`, `HOSTED_SEND_RATE_PER_MINUTE`, `HOSTED_SEND_RATE_PER_DAY`, `HOSTED_PAIRING_RATE_PER_HOUR`, `HOSTED_ACCESS_TOKEN_TTL_SECONDS` | 200, 8 MiB, 120, 10, 200, 10, 900 | |
| `GITHUB_CLIENT_ID/SECRET`, `GOOGLE_CLIENT_ID/SECRET` | removed | Ignored at startup for compatibility with older env files; can be deleted. Account auth is email/password only. |

## Code map

| File | Role |
| --- | --- |
| `hosted/server/config.ts` | Env parsing, APP_URL rules, email provider (Nightmail/SMTP/log) config, data-encryption key/retention config, scopes, sign-up gate |
| `hosted/server/data-protection.ts` | Per-user envelope encryption manager: startup preflight/migration for existing user dirs, encrypted store/auth factories, `hasCredentials` |
| `hosted/server/auth.ts` | Better Auth options (`mcp`, `cimd`, `jwt`, email callbacks, rate limits) and migrations |
| `hosted/server/email.ts` | `EmailSender` abstraction (Nightmail HTTP API, SMTP via nodemailer, non-production log, production fail-closed), email templates, APP_URL link builders |
| `hosted/server/db.ts` | Kysely/Postgres, app migrations, settings, connected-client queries, account-deletion and OAuth-grant revocation helpers, user-exists check |
| `hosted/server/sessions.ts` | `SessionManager` and the `TransportFactory` seam (Baileys, dev fake); per-user prepare/openStore/createAuthFactory/retention sweep hooks |
| `hosted/server/mcp.ts` | `requireMcpAuth` + `createMcpHandler` per user, transport guard (send/pairing limits, logout wipe), deleted-user token check |
| `hosted/server/api.ts` | Dashboard API, including `DELETE /api/account` |
| `hosted/server/app.ts` | Router, CORS, health (including `dataEncryption`), Host validation, production email preflight, startup data-protection preflight, composition |
| `hosted/server/main.ts` / `migrate.ts` | Process entry (Next.js mount, boot reconnect, graceful shutdown) / migrations only |
| `hosted/app/*`, `hosted/lib/*` | Next.js pages and browser clients |
| `src/security/*` | Shared envelope crypto, encrypted SQLite store, encrypted Baileys auth adapter, plaintext migration (used by hosted and self-hosted) |
| `hosted/test/*` | Vitest on PGlite with fake transports |

## Development

```sh
pnpm install
pnpm build                                     # root library (hosted imports dist/)
cd hosted
cp .env.example .env                           # APP_URL=http://localhost:3000, DATABASE_URL=..., HOSTED_TRANSPORT=fake,
                                               # HOSTED_DATA_ENCRYPTION_KEY=<openssl rand -base64 32>
pnpm dev                                       # custom server + Next dev on :3000
pnpm typecheck && pnpm test && pnpm build      # or from the root: pnpm hosted:verify
```

A local Postgres for development: `docker run -d --name wa-hosted-pg -e POSTGRES_PASSWORD=dev -p 127.0.0.1:5433:5432 postgres:17-alpine` and `DATABASE_URL=postgres://postgres:dev@127.0.0.1:5433/postgres`.

## Deployment

A public deployment is one host running `postgres`, one `app` replica, and Caddy for automatic TLS (or an external reverse proxy). Point DNS for `DOMAIN` at the host and open inbound TCP 80 and 443 (plus UDP 443 for HTTP/3). The app never needs a public port; Caddy reaches it on the internal Compose network and the host publishes the app only on `127.0.0.1:${HOSTED_PORT}` for local checks.

### Prerequisites and secrets

1. Copy `hosted/.env.example` to `hosted/.env` and set `chmod 600 hosted/.env`. Never commit it.
2. Set `APP_URL=https://<domain>`, `DOMAIN=<domain>` (the host part of `APP_URL`), `HOSTED_TRUST_PROXY=true`, and `HOSTED_PORT` to a free loopback port (default 3000).
3. Generate `BETTER_AUTH_SECRET` (`openssl rand -base64 48`, ≥32 chars), a strong `POSTGRES_PASSWORD`, and `HOSTED_DATA_ENCRYPTION_KEY` (`openssl rand -base64 32`, 32 random bytes). Keep `BETTER_AUTH_SECRET` backed up consistently with the `pgdata` volume; changing it invalidates sessions and Better Auth's encrypted JWKS keys. Keep `HOSTED_DATA_ENCRYPTION_KEY` in `hosted/.env` (mode 600) or a deployment secret store and back it up separately from the `userdata` volume: `userdata` is encrypted with it, so losing the key makes every user's data and backups unrecoverable. Optionally set `HOSTED_DATA_ENCRYPTION_KEY_ID` (default `1`) for rotation tracking.
4. Set `HOSTED_TRANSPORT=baileys` for real WhatsApp accounts. The only values are `baileys` and `fake`; `fake` is an in-memory dev/test transport (pairs 3 s after a QR) and must not serve real users.
5. Configure email delivery. Two providers are supported; without one in production, password-reset and verification requests return 503 and log a startup warning (no tokens leak), and `HOSTED_REQUIRE_EMAIL_VERIFICATION=true` is a startup error.
   - **Nightmail (native, recommended):** verify your sending domain in the Nightmail workspace, create a lasting workspace API key with send permission limited to that domain, then set `HOSTED_EMAIL_PROVIDER=nightmail`, `NIGHTMAIL_API_KEY=<key>`, and `HOSTED_EMAIL_FROM` (for example `WhatsApp MCP <noreply@example.com>`); `NIGHTMAIL_API_URL` defaults to `https://nightmail.dev`. Keep the key only in `hosted/.env` (mode 600) and never commit it.
   - **Generic SMTP:** set `HOSTED_EMAIL_PROVIDER=smtp`, `HOSTED_SMTP_HOST`, `HOSTED_SMTP_PORT` (587 STARTTLS or 465 implicit TLS with `HOSTED_SMTP_SECURE=true`, the default when the port is 465), `HOSTED_SMTP_USER` + `HOSTED_SMTP_PASS` (both or neither; unauthenticated relays may omit them), and `HOSTED_SMTP_FROM` (or `HOSTED_EMAIL_FROM`) as a sender on a domain you verified with the provider; publish SPF/DKIM. Any SMTP relay works, including Resend's SMTP endpoint (`smtp.resend.com`, user `resend`, password = Resend API key).
   Leave `HOSTED_REQUIRE_EMAIL_VERIFICATION=false` unless you want sign-in gated on clicking the emailed link; setting it `true` requires Nightmail or SMTP. In local development with no provider configured, reset and verification links are logged instead of sent.
6. Account auth is email/password only; GitHub/Google social sign-in has been removed. Legacy `GITHUB_CLIENT_*` / `GOOGLE_CLIENT_*` variables in existing env files are ignored at startup and can be deleted.
7. Review `HOSTED_DCR_ENABLED` (default true; needed for MCP clients without CIMD support, rate limited to 30 registrations/h/IP), sign-up gate, and the limits above before opening the host.

### Start, migrate, and health-check

```sh
docker compose -f hosted/compose.yaml --profile tls config   # validate compose/env wiring
docker compose -f hosted/compose.yaml --profile tls up -d --build
curl -fsS https://$DOMAIN/healthz
```

- Migrations run automatically on every boot (Better Auth tables plus the app's `app_migration`). They are idempotent; in a one-off maintenance window run `docker compose -f hosted/compose.yaml run --rm --no-deps app node dist/server/migrate.js` with the same env if you want to migrate before swapping app code. Per-user data migration (`hosted/server/data-protection.ts`) also runs automatically at boot before the app listens: existing plaintext `users/<id>/{whatsapp.db,auth/*.json}` is converted to encrypted format (session creds preserved, no QR re-pair; expired/over-cap messages purged), and every existing encrypted entry is decrypted/verified. A missing/wrong key, tampered ciphertext, or corrupt/missing `key.json` aborts startup with a clear `data protection error:` and the process exits before serving or reporting healthy.
- Health checks: Postgres uses `pg_isready`; the app runs `fetch('http://127.0.0.1:3000/healthz')` from the image `HEALTHCHECK` (Compose also defines it) and `/healthz` returns 200 only when Postgres answers and startup data protection succeeded, with `{ ok, name, version, database, transport, dataEncryption, activeSessions }` (`dataEncryption: "ok"`). Caddy waits for the app to be healthy.
- TLS: Caddy obtains and renews certificates for `DOMAIN` automatically, proxies to `app:3000`, disables response buffering (`flush_interval -1`) so MCP SSE streams work, and adds HSTS/nosniff/referrer headers while removing `Server`/`X-Powered-By`. Validate the config with `docker compose -f hosted/compose.yaml --profile tls run --rm caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile` (or any Caddy 2 binary).
- Using an existing reverse proxy instead of Caddy: forward HTTPS to `127.0.0.1:${HOSTED_PORT}`, preserve the public `Host`, set `X-Forwarded-For`, disable response buffering for `/mcp`, terminate TLS there, and set `HOSTED_TRUST_PROXY=true`. The Host allowlist only accepts `APP_URL`'s hostname, `HOSTED_ALLOWED_HOSTS`, and loopback checks from loopback peers.
- Single instance: run exactly one `app` replica and do not scale it horizontally. `SessionManager` owns live Baileys sockets in memory, rate limits are in process, and the session cap/idle eviction assume one process. Multiple replicas would open competing WhatsApp sockets for the same user. Upgrades should drain gracefully: Compose sends SIGTERM and the process has `stop_grace_period: 20s` to close HTTP, disconnect sockets while keeping credentials, and close Postgres.
- Smoke check with the fake transport: use a separate Compose project name and port and a throwaway `/tmp/wa-smoke.env` containing the usual values plus `HOSTED_DATA_ENCRYPTION_KEY=$(openssl rand -base64 32)`, e.g. `HOSTED_TRANSPORT=fake HOSTED_PORT=3911 docker compose -f hosted/compose.yaml -p wa-smoke --env-file /tmp/wa-smoke.env up -d --build`, then run `HOSTED_E2E_URL=http://127.0.0.1:3911 pnpm --filter @whatsapp-mcp/hosted vitest run test/e2e.test.ts`, and remove it with `docker compose -f hosted/compose.yaml -p wa-smoke down -v`. Never reuse the production project name or touch a live deployment on another port.

### Data protection, retention, and migration runbook

- **Algorithm/format:** envelope encryption with per-user random 32-byte DEK in `users/<id>/key.json`, wrapped by AES-256-GCM under `HOSTED_DATA_ENCRYPTION_KEY` (AAD binds key id + user id; format/key versions recorded). Values are AES-256-GCM with 12-byte random nonces and AAD binding user id, file, row/purpose, and field; HKDF-SHA256 separates store content, auth content, opaque auth filenames, and blind indexes. `whatsapp.db` stores ciphertext blobs plus HMAC blind indexes/token hashes, integer row ids, and message timestamps. `auth/` stores `creds.enc` and opaque `k-<hmac>.enc` entries. Plaintext metadata outside encryption is limited to user ids/directory names, `key.json` wrapped-key metadata, store schema/versions, HMAC blind indexes/token hashes (equality/frequency leak only), row counts/sizes, and message timestamps. No chat/contact/message text, captions, raw payloads, ids, phone numbers/JIDs, or credentials are plaintext on disk, including WAL/SHM/temp files. Downloaded media is never persisted on hosted (inline responses only; `saveMediaToDisk: false`), so no media cache/temp files exist.
- **What is protected / not:** protects the `userdata` volume and backups at rest (and copied volume files) from someone without `HOSTED_DATA_ENCRYPTION_KEY`. It does **not** protect against a compromised running app/host (the process unwraps DEKs and decrypts message text in memory to answer tool calls), an attacker who also obtains the environment master key, or anything after TLS termination. The app adds no end-to-end encryption claim beyond WhatsApp's own E2E to the linked device. Blind indexes/metadata remain visible inside SQLite. Self-hosted uses the same implementation with env names `WHATSAPP_MCP_DATA_ENCRYPTION_KEY`, `WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID`, `WHATSAPP_MCP_MESSAGE_RETENTION_DAYS`, `WHATSAPP_MCP_MAX_STORED_MESSAGES`, and `WHATSAPP_MCP_RETENTION_SWEEP_INTERVAL_SECONDS`.
- **Retention:** defaults are 30 days and 10,000 messages/user; cleanup runs at startup, every `HOSTED_RETENTION_SWEEP_INTERVAL_SECONDS` (3600 s), and after write events. Expired/over-cap rows are deleted from `messages` and `message_tokens`, `secure_delete` zeroes freed cells, and startup/sweep deletions run `VACUUM` plus a WAL checkpoint. Tools/search/context operate within retention and survive restarts; unlink/account deletion still wipe the whole user directory including `key.json` and encrypted auth/store.
- **Safe deploy for existing plaintext users (operator steps):** (1) Stop the app; back up both volumes with the existing scripts plus `hosted/.env` separately. (2) Generate `HOSTED_DATA_ENCRYPTION_KEY` if not set (`openssl rand -base64 32`), add it and optional retention env to `hosted/.env` mode 600, and store a copy of the key in a separate secrets backup. (3) Deploy the new code (`up -d --build`); startup preflight migrates each existing plaintext user automatically (idempotent, crash-resumable; keeps creds so reconnect needs no QR; purges expired messages) and refuses to serve on wrong/missing key or corruption. Watch logs for `data protection error`; `curl /healthz` should show `dataEncryption: "ok"`. (4) Verify a known user's tools/search after reconnect. **Rollback caveat:** once a user's store is migrated, older app versions cannot read the encrypted format—keep the pre-upgrade backup and restore it (with the old app) if rollback is required.
- **Backup/restore:** back up `userdata` encrypted, and store `HOSTED_DATA_ENCRYPTION_KEY` separately (not inside the same archive). Restoring to a host with the wrong/missing key fails closed; restore with the same key (and key id). `key.json` is part of the user's data and must be restored with the directory—never regenerate it over existing encrypted files. Master-key rotation is designed via envelope key id/version fields: the key id in `key.json` must match the configured key until user key files are re-wrapped under the new key, so keep the old key until rewrap and verification complete.
- **Shared implementation/parity:** hosted and self-hosted both use `src/security/` (`EncryptedSqliteMessageStore`, `createEncryptedAuthState`, `prepareUserData`, `UserDataProtection`), with the same envelope format, AAD binding, search/token strategy, retention defaults/cleanup, fail-closed migration, and MCP tool semantics. Only env prefixes differ (`HOSTED_*` vs `WHATSAPP_MCP_*`), and self-hosted additionally keeps its existing optional `media/` file saving on explicit downloads (hosted never persists media).

### Backups and restore

Back up both volumes (and `hosted/.env` + `HOSTED_DATA_ENCRYPTION_KEY`, stored separately and encrypted). They contain secrets: `pgdata` has password hashes, sessions, OAuth client secrets, and encrypted JWKS keys; `userdata` has app-encrypted per-user `key.json`, linked-device credentials, and message stores (ciphertext; readable only with `HOSTED_DATA_ENCRYPTION_KEY`). Back up `userdata` encrypted and keep the master key separately—never only inside the same archive. Restore only into a stopped app to avoid writes racing the restore.

Postgres (`pgdata`):

```sh
# Backup (custom format) from the running stack
docker compose -f hosted/compose.yaml exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc -d "$POSTGRES_DB"' > "pgdata-$(date +%F-%H%M).dump"

# Restore with app stopped (keep Caddy/Postgres up); into the existing database
docker compose -f hosted/compose.yaml stop app
docker compose -f hosted/compose.yaml exec -T postgres sh -c 'pg_restore --clean --if-exists --no-owner -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < pgdata-YYYY-MM-DD-HHMM.dump
docker compose -f hosted/compose.yaml start app
```

For a fresh volume, recreate the `postgres` container/volume first, let migrations run or restore the dump into the empty database, then start the app. Losing `pgdata` signs everyone out and invalidates issued tokens and OAuth clients; restoring `pgdata` with a different `BETTER_AUTH_SECRET` can break encrypted JWKS/session state, so keep secret and backup together.

Per-user WhatsApp data (`userdata` volume, `/data/users/<id>/{key.json,auth/,whatsapp.db}`):

```sh
# Stop the app so SQLite files are quiescent, then archive the named volume
docker compose -f hosted/compose.yaml stop app
docker run --rm -v whatsapp-mcp-hosted_userdata:/data:ro -v "$PWD":/backup alpine   tar czf "/backup/userdata-$(date +%F-%H%M).tgz" -C /data .
docker compose -f hosted/compose.yaml start app

# Restore into the stopped app
docker compose -f hosted/compose.yaml stop app
docker run --rm -v whatsapp-mcp-hosted_userdata:/data -v "$PWD":/backup:ro alpine   sh -c 'rm -rf /data/* && tar xzf /backup/userdata-YYYY-MM-DD-HHMM.tgz -C /data && chown -R 1000:1000 /data'
docker compose -f hosted/compose.yaml start app
```

If you run Compose with a custom project name, prefix the volume name accordingly (`<project>_userdata`). The volume and its backups contain ciphertext produced by the app, but they are readable with `HOSTED_DATA_ENCRYPTION_KEY`: store that key only in `hosted/.env`/a secret manager, back it up separately from the volume, and encrypt backups at rest. Losing the master key makes every user's data and backups unrecoverable (missing `key.json` cannot be regenerated); losing `userdata` forces re-pairing. A backup taken from a pre-encryption deployment is plaintext—handle it accordingly.

### Production verification checklist

After DNS/TLS, email provider (Nightmail or SMTP), and deploy are in place: `curl https://$DOMAIN/healthz` returns `ok: true, transport: baileys`; `/`, `/docs`, `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, `/consent`, `/dashboard` return 200 with `X-Frame-Options: DENY`; Forgot password sends a real reset email whose link points at `https://$DOMAIN/reset-password?token=...`; resetting signs out old sessions and connected clients; `DELETE /api/account` with `{"confirm":true}` removes the user and directory; OAuth discovery (`/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/mcp`) reports the public HTTPS issuer; and one real MCP client completes CIMD/DCR + PKCE and pairs a WhatsApp account through QR (then unlink/delete test data). Automated tests only cover the fake transport and mocked mailer.

## Scaling and later splits

The process is single-instance by design: WhatsApp allows one live socket per linked device, and the rate limiters and session registry are in memory. To scale out later, move `SessionManager` into a worker service that owns sockets and stores (sharded by user id), have the web tier call it over an internal RPC that mirrors `SessionManager`'s methods, and move rate limits to Postgres or Redis (Better Auth supports `rateLimit.storage: "database"`). The `TransportFactory` and `SessionManager` interfaces are the seams for that change; `/mcp` and the API do not touch Baileys directly.

## Testing

`hosted/test` (vitest, PGlite in process, no network, no real WhatsApp, mocked mailer):

- `oauth.test.ts`: health; PRM at both paths; AS/OIDC metadata with root issuer, CIMD flag, registration endpoint; CORS preflight; 401 challenge with `resource_metadata` and scopes; garbage token → `invalid_token`; signed-out authorize → `/sign-in` with signed query; DCR (native inference, resource link); full sign-up → authorize → consent → token with PKCE → MCP tool call (2025-era and 2026-07-28); refresh; wrong-audience token signed with the server key → 401; unlinked resource refused; missing `whatsapp:read` → 403 `insufficient_scope`; consent denial; CIMD client end to end; DCR disabled.
- `email.test.ts`: default sign-up needs no verification and sends no email; reset request emails an APP_URL `/reset-password?token=...` link, never returns the token, ignores unknown emails, and rejects untrusted `redirectTo` with 403; reset changes the password, invalidates old sessions and OAuth refresh tokens/consents, and rejects reused, invalid, and DB-expired tokens; required verification blocks sign-in until the emailed `/api/auth/verify-email` link verifies and auto-signs-in, and rejects invalid/expired JWTs; production without a provider returns 503 for email flows without logging or returning tokens/links; sender factory logs only outside production and throws `EmailNotConfiguredError` in production; mocked-fetch Nightmail tests verify the `/v1/emails/send` URL, JSON content type and bearer auth, `from`/`to`/`subject`/`html`/`text` and `kind: "transactional"`, 2xx acceptance (including 202), clean non-2xx/timeout/network errors that never leak the key or token, fail-closed incomplete config, and reset/verification links built from `APP_URL` delivered through Better Auth's callbacks and 503 on verification delivery failure.
- `account.test.ts`: `DELETE /api/account` 401 without cookie, 400 for missing/false/non-boolean confirm, 403 cross-origin; success removes the user directory (including media), settings, sessions, accounts, verification rows, OAuth tokens/consents, and user, clears cookies, rejects old password/refresh/access tokens, leaves a second user's session/clients/WhatsApp data untouched, works for a user with no WhatsApp session, and allows re-sign-up with the same email.
- `hardening.test.ts`: HttpOnly/SameSite cookie flags, 10-character password minimum, password-reset rate limit (429 after budget).
- `tenancy.test.ts`: dashboard API auth and cross-origin refusal; QR and phone-code pairing per user through the API; separate directories and stores; two-user isolation across list/search/get/status; read-only default (send tools hidden), enabling sending for one user only, per-user send rate limit, `whatsapp:send` scope gate; inline-only media; connected clients list and revoke (cross-user revoke is 404); unlink wipes only that user's data; MCP 429; sign-up allowlist.
- `sessions.test.ts`: lazy open and de-duplication, path-safe user ids, QR pairing and reconnect from credentials, boot reconnect, capacity and eviction rules, logout wipe.
- `encryption.test.ts`: hosted MCP tools over the encrypted store with retention cap enforcement, no plaintext markers in user data/WAL/SHM/key files, `dataEncryption` health, startup migration of a legacy plaintext hosted user fixture, wrong-key startup failure with unchanged data, per-user key isolation/restart persistence, encrypted auth factory, missing-key/encrypted-data refusal, and path-safe user ids.
- `config.test.ts`: env validation including SMTP rules, Nightmail settings (default/custom URL, incomplete/conflicting/unsafe config), provider inference, production email verification requirements, required/invalid master key (dev and production), key id, and retention defaults/bounds/overrides.
- `e2e.test.ts`: black-box smoke against a running `HOSTED_TRANSPORT=fake` stack when `HOSTED_E2E_URL` is set (skipped by default).

Root tests also cover the shared security module: crypto unit tests (`security-crypto.test.ts`), encrypted store search/list/context/retention/tamper/no-plaintext/differential parity with the reference store (`encrypted-store.test.ts`), encrypted Baileys auth state and legacy migration (`auth-state.test.ts`), Baileys reconnect across restart with encrypted auth (`encrypted-auth-reconnect.test.ts`), and full plaintext fixtures/migration recovery/fail-closed/self-hosted `startServer` wiring (`data-protection.test.ts`).

Not covered by automated tests: real email delivery (a Nightmail API call with a dashboard key or real SMTP credentials), real Baileys pairing per user (manual, like the standalone server), real CIMD documents from Claude/Codex hosts, browser flows beyond build/headless checks, and backups/restore drills.

## Operational notes and known constraints

- **Reference deployment:** [https://whatsapp.reeyan.md](https://whatsapp.reeyan.md) is live with email/password accounts, OAuth 2.1 MCP clients, encrypted per-user data, and Nightmail configured for transactional email. Deployment secrets, DNS, and mail credentials stay outside the repo.
- **Operator checklist for a new deployment:** point DNS, configure TLS (Caddy or an external proxy), configure a Nightmail or SMTP sender on a verified domain, review DCR and sign-up settings and the limits above, then run the production verification checklist. None of these secrets live in the repo.
- **Manual checks still recommended:** live per-user Baileys QR pairing, end-to-end password-reset/verification email delivery, Claude custom-connector installation, and backup/restore drills. No independent security audit or penetration test has been completed yet.
- **Open decisions:** whether to keep DCR enabled and whether to move MCP to `legacy: "reject"` once all supported clients speak 2026-07-28. Email flow rate limits are in memory, and there is no admin/support console or two-factor authentication.
- **Known constraints:** single app instance (in-memory sessions and rate limits), app-level encryption at rest relies on `HOSTED_DATA_ENCRYPTION_KEY` and the running process can decrypt data in memory (no client-to-server E2E claim; no HSM/KMS integration yet), blind-index/timestamp metadata remains inside SQLite, JWT revocation lag up to 15 minutes (account deletion is immediate), and automated encrypted backups are not built in.
