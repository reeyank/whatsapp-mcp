# Hosting

How to run the whatsapp-mcp server on your own machine (bare Node or Docker), keep it private, pair it with WhatsApp, and reach it from other machines. Client configuration is in [clients.md](clients.md). To self-host the multi-tenant hosted stack (accounts, OAuth, Postgres, email), see [hosted-architecture.md](hosted-architecture.md#deployment).

One process, `whatsapp-mcp serve`, holds the single WhatsApp linked-device session. It serves MCP over Streamable HTTP at `http://127.0.0.1:8787/mcp` (bearer token required) and an unauthenticated health check at `/healthz`. Clients that only speak stdio use `whatsapp-mcp stdio`, a relay to that HTTP server. Never run a second server against the same data directory.

Everything on this page is implemented: the Baileys transport, the encrypted SQLite-backed store with keyed search, bounded retention, automatic legacy migration, and all 11 MCP tools. Live pairing, history sync, and media transfer against a real account are manual steps (see [First-time pairing](#first-time-pairing)); automated tests use a fake transport and a mocked Baileys socket. Auth is one static bearer token; there is no OAuth.

## Requirements

- Node.js 24 or newer and pnpm 9 (`corepack enable` picks up the pinned `pnpm@9.15.9`), for bare-metal runs and the helper scripts.
- Docker with Compose v2.24 or newer (Docker Desktop, OrbStack, or Colima), for the container route.
- `openssl` for generating the token and the data-encryption master key (preinstalled on macOS).

## Configuration

All configuration is environment variables. Bare-metal scripts read `.env` in the repo root (`node --env-file-if-exists=.env`); `compose.yaml` loads the same file. Start from the template:

```bash
cp .env.example .env
chmod 600 .env
```

Or generate `.env` with a random token and data-encryption key already filled in (refuses to overwrite an existing `.env`):

```bash
pnpm init:env          # node scripts/init-env.mjs
```

| Variable | Default | Notes |
| --- | --- | --- |
| `WHATSAPP_MCP_TOKEN` | required, 32+ chars | Bearer token for `/mcp` and the stdio bridge. `serve` refuses to start without it. |
| `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` | required | Master key wrapping the random per-user data-encryption key (DEK) protecting `whatsapp.db` and `auth/` at rest. 32 random bytes as base64 or hex (`openssl rand -base64 32`). Missing/invalid fails startup; there is no plaintext fallback. Keep it only in `.env`/secret store and back it up separately from the data volume. |
| `WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID` | `1` | Key id stored in the `key.json` envelope (letters/digits/`._-`). Supports future master-key rotation; changing the configured id without re-wrapping user key files fails closed. |
| `WHATSAPP_MCP_MESSAGE_RETENTION_DAYS` | `30` | Maximum age of stored messages (1–3650 days). Expired messages are removed from the store and search index at startup, on the periodic sweep, and after writes. |
| `WHATSAPP_MCP_MAX_STORED_MESSAGES` | `10000` | Per-dataset message cap (1–1,000,000). Oldest messages are removed beyond the cap. |
| `WHATSAPP_MCP_RETENTION_SWEEP_INTERVAL_SECONDS` | `3600` | Periodic retention cleanup interval (1–604800 s); cleanup always also runs at startup and after writes. |
| `WHATSAPP_MCP_HOST` | `127.0.0.1` | Bind address. Compose forces `0.0.0.0` inside the container. |
| `WHATSAPP_MCP_PORT` | `8787` | Listen port. Compose also uses it as the published host port. |
| `WHATSAPP_MCP_ALLOWED_HOSTS` | empty | Extra `Host` header names, comma-separated. `localhost`, `127.0.0.1`, and `[::1]` are always allowed. Add tunnel hostnames here. |
| `WHATSAPP_MCP_TRANSPORT` | `baileys` | `baileys` links a real account; `fake` is an in-memory stand-in for development and smoke tests (already "paired", never touches WhatsApp). |
| `WHATSAPP_MCP_DATA_DIR` | `./data` | Session, database, and media. Compose forces `/data`. |
| `WHATSAPP_MCP_READ_ONLY` | `false` | `true` removes the send tools from the server entirely. |
| `WHATSAPP_MCP_MEDIA_MAX_BYTES` | `16777216` (16 MiB) | Largest file `whatsapp_send_media` accepts, from base64 or a URL (1024 to 104857600). The `/mcp` request body limit grows with it. |
| `WHATSAPP_MCP_URL` | `http://127.0.0.1:8787/mcp` | Used only by `whatsapp-mcp stdio` and `scripts/pair.mjs` (`pnpm pair`). |

### Generate the token and master key

```bash
openssl rand -hex 32       # WHATSAPP_MCP_TOKEN
openssl rand -base64 32    # WHATSAPP_MCP_DATA_ENCRYPTION_KEY
```

Put the outputs in `.env` as `WHATSAPP_MCP_TOKEN=...` and `WHATSAPP_MCP_DATA_ENCRYPTION_KEY=...` (file mode 600). Clients need the same value; the client examples read it from a `WHATSAPP_MCP_TOKEN` environment variable so it never lands in their config files. One way to keep it out of dotfiles on macOS is the login Keychain:

```bash
security add-generic-password -a "$USER" -s whatsapp-mcp -w "<token>"
# in ~/.zshrc
export WHATSAPP_MCP_TOKEN="$(security find-generic-password -a "$USER" -s whatsapp-mcp -w)"
```

**The token is the account.** Anyone holding it can read every synced chat, send messages as you, start pairing, and log the device out. Treat it like a password: never commit it, never paste it into chat, and rotate it (edit `.env`, restart, update clients) if it leaks.

## Run with Node (bare metal)

```bash
git clone https://github.com/reeyank/whatsapp-mcp.git && cd whatsapp-mcp
pnpm install --frozen-lockfile
pnpm build
pnpm init:env                            # generates .env (mode 600) with token + master key
# or: cp .env.example .env && chmod 600 .env, then fill in WHATSAPP_MCP_TOKEN and WHATSAPP_MCP_DATA_ENCRYPTION_KEY
pnpm start                               # node --env-file-if-exists=.env dist/cli.js serve
```

`pnpm dev` runs the same server from source with reload. The server logs to stderr, for example:

```text
[whatsapp-mcp] listening on http://127.0.0.1:8787 (mcp: /mcp, health: /healthz, transport: baileys, read-only: false)
[whatsapp-mcp] whatsapp: connecting
[whatsapp-mcp] whatsapp: awaiting_pairing
[whatsapp-mcp] whatsapp: not linked yet; call whatsapp_start_pairing or run scripts/pair.mjs
```

Connection state changes are logged; QR payloads and pairing codes never are.

Check it from another terminal:

```bash
curl http://127.0.0.1:8787/healthz
# {"ok":true,"name":"whatsapp-mcp","version":"0.1.0","transport":"baileys","whatsapp":"awaiting_pairing"}
curl -s -o /dev/null -w '%{http_code}
' -X POST http://127.0.0.1:8787/mcp   # 401 without a token
```

`whatsapp` in the health response is the connection state: `disconnected`, `connecting`, `awaiting_pairing`, `connected`, or `logged_out`. It never includes names, numbers, or counts. An unpaired server offers QR codes for about 2½ minutes after start, then settles in `disconnected` (no reconnect loop); `whatsapp_start_pairing` or `pnpm pair` starts a fresh pairing session at any time.

Bare metal resolves `WHATSAPP_MCP_DATA_DIR` against the directory you start in, so `pnpm start` from the repo root keeps state in `<repo>/data` (gitignored). Use an absolute path if you start the server from elsewhere. For a server that survives reboots and logouts, use Docker Compose below.

## Run with Docker Compose

`compose.yaml` builds the image from the `Dockerfile`, keeps state in a named volume, and restarts the container unless you stop it.

```bash
pnpm init:env                            # generates .env (mode 600) with token + master key
# or: cp .env.example .env && chmod 600 .env, then fill in WHATSAPP_MCP_TOKEN and WHATSAPP_MCP_DATA_ENCRYPTION_KEY
docker compose up -d --build
docker compose ps                        # STATUS shows (healthy) after the first check
docker compose logs -f
curl http://127.0.0.1:8787/healthz
```

What the compose file sets:

- **Port:** published as `127.0.0.1:${WHATSAPP_MCP_PORT:-8787}:8787`, so only this machine can connect. Inside the container the server binds `0.0.0.0`, which it must for Docker's port forwarding to reach it; the host-side `127.0.0.1` is what keeps it private. Do not change it to `8787:8787`, which listens on every interface.
- **Environment:** everything from `.env`, with `WHATSAPP_MCP_HOST=0.0.0.0`, `WHATSAPP_MCP_PORT=8787`, and `WHATSAPP_MCP_DATA_DIR=/data` forced so a bare-metal `.env` works unchanged. `WHATSAPP_MCP_TRANSPORT` defaults to `baileys` and `WHATSAPP_MCP_READ_ONLY` to `false`; set either in `.env` to change it.
- **State:** volume `whatsapp-mcp_whatsapp-data` mounted at `/data` and owned by the image's non-root `node` user.
- **Health:** `GET /healthz` every 30 seconds.
- **Hardening:** `restart: unless-stopped`, `no-new-privileges`, all capabilities dropped, logs capped at 3 × 10 MB.

Everyday commands:

```bash
docker compose restart                   # after editing .env
git pull && docker compose up -d --build # update
docker compose down                      # stop; the volume and the WhatsApp session stay
docker compose down -v                   # also DELETES the volume: session, messages, media
```

Without Compose:

```bash
docker build -t whatsapp-mcp .
docker run -d --name whatsapp-mcp --restart unless-stopped   --env-file .env -e WHATSAPP_MCP_HOST=0.0.0.0 -e WHATSAPP_MCP_PORT=8787 -e WHATSAPP_MCP_DATA_DIR=/data   -p 127.0.0.1:8787:8787 -v whatsapp-mcp-data:/data whatsapp-mcp
```

## Encryption at rest, retention, and migration

The self-hosted server uses the same envelope-encryption implementation as the hosted service (`src/security/`), with its data set identified as `self-hosted`:

- **Per-user key envelope.** On first start the server generates a random 32-byte data-encryption key (DEK), wraps it with AES-256-GCM under `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` and binds it with AAD to the dataset id, and writes `key.json` (`0600`, mode metadata only: format/key version, key id, wrapped DEK ciphertext, timestamp). Each encrypted value uses a fresh random 12-byte GCM nonce and AAD binding the dataset, file, purpose/row, and field; distinct HKDF subkeys separate store content, auth content, auth filenames, and blind indexes. Wrong keys, tampering, swapped rows/files, or missing key files fail with a clear error and never overwrite data.
- **Message store (`whatsapp.db`).** SQLite stores only AES-256-GCM ciphertext envelopes for chat and contact records and for message ids, senders, text, captions, media metadata, quoted ids, status, edited/deleted flags, and raw WAMessage payloads. Only HMAC blind indexes (chat/message/contact ids, keyed token hashes), integer row ids, and message timestamps are plaintext metadata; WAL, SHM, and temp files contain the same ciphertext.
- **Search without plaintext index.** Instead of an FTS5 table of plaintext text, each message's folded unique tokens are stored as keyed HMAC hashes. Exact queries intersect the token hashes and decrypt only candidates; phrase/prefix queries decrypt candidate/all rows (bounded by retention) and verify term/phrase/prefix/AND semantics in memory, building highlighted snippets from decrypted text. This leaks token equality/frequency and message counts/timestamps, not message content. It avoids a native SQLCipher dependency on Node 24/Docker (node:sqlite does not ship SQLCipher).
- **Linked-device credentials (`auth/`).** Baileys' multi-file auth state is replaced by an encrypted adapter: `creds.enc` and opaque `k-<hmac>.enc` entries under `auth/`, each an AES-256-GCM envelope with AAD bound to the dataset and filename. Key ids/JIDs do not appear in directory listings or plaintext files; creds and Signal keys survive restarts and reconnect without QR.
- **Media.** `whatsapp_download_media` can still write requested attachments larger than `maxInlineBytes` to `<dataDir>/media/` as plaintext files (existing standalone tool semantics). Those files are not encrypted by the app; protect/delete `media/` as needed. No temporary/cache media is written by the store or transport.
- **Bounded retention.** Defaults keep messages for at most 30 days and cap the store at 10,000 messages (`WHATSAPP_MCP_MESSAGE_RETENTION_DAYS`, `WHATSAPP_MCP_MAX_STORED_MESSAGES`, sweep interval `WHATSAPP_MCP_RETENTION_SWEEP_INTERVAL_SECONDS`). Cleanup runs at startup, periodically, and after write events. Deleting messages removes their search token rows, uses `PRAGMA secure_delete`/foreign-key cascade, and startup/periodic sweeps run `VACUUM` plus a WAL checkpoint when rows were removed. Chats/contacts metadata remains until overwritten or the data directory is wiped; "last 10 messages", listing, search, context, and quoted replies work across restarts within retention.
- **Automatic plaintext-to-encrypted migration.** On startup, an existing plaintext `whatsapp.db` and `auth/*.json` are migrated in place: load/create `key.json`, encrypt each legacy auth entry (with `.json.bak`/`.tmp` recovery and opaque names) and delete plaintext originals, read the legacy SQLite snapshot while checkpointing its WAL, build a new encrypted store in `whatsapp.db.migrating` applying retention, verify every encrypted value, remove legacy SQLite sidecars, atomically rename the verified encrypted database over `whatsapp.db`, and clean up temp files. The migration is idempotent and crash-resumable; a crash before the rename leaves the legacy database readable for retry. Credentials are preserved, so a linked session reconnects without QR; expired/over-cap messages are purged. Back up the data directory and master key before upgrading.
- **Fail closed.** Missing/invalid `WHATSAPP_MCP_DATA_ENCRYPTION_KEY`, a wrong key, a missing `key.json` over encrypted data, tampered ciphertext, unsupported schema/version, or unrecognized plaintext auth files abort startup before the server listens (`data protection error: ...`). Health is never served by a process that failed preflight.
- **What is and is not protected.** At rest, the volume and backups are useless without the environment master key (ciphertext only; metadata as listed above). Not protected: a compromised running host/process (it holds the decrypted DEK and message text in memory to answer tool calls), anyone who also obtains `WHATSAPP_MCP_DATA_ENCRYPTION_KEY`, transport after TLS termination, or plaintext `media/` files. WhatsApp's own end-to-end encryption covers messages to linked devices; the server is one such linked device, so there is no additional client-to-server E2E claim.
- **Master key handling and backup.** Store the key only in `.env` (mode 600) or your deployment secret manager, never inside `$WHATSAPP_MCP_DATA_DIR` or alongside the volume backup. Back it up separately (password manager/secret store) according to the same retention as the data. Losing the master key makes `key.json`, `whatsapp.db`, and `auth/` unrecoverable; losing the volume is recoverable from a data backup plus the key. Rotation design: `key.json` records format/key version and the configured key id (`WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID`), and value envelopes record the data-key version; changing the env key/id without re-wrapping existing `key.json` files fails closed (`key_mismatch`). A future rewrap can re-encrypt each wrapped DEK under the new key/id without touching data rows; keep the old key until rewrap and verification are complete.

## Where state lives

| Path | Written by | Contents |
| --- | --- | --- |
| `$WHATSAPP_MCP_DATA_DIR/key.json` | Encryption layer | Wrapped per-dataset DEK envelope (AES-256-GCM under `WHATSAPP_MCP_DATA_ENCRYPTION_KEY`) plus format/key-id/version metadata. No plaintext key. |
| `$WHATSAPP_MCP_DATA_DIR/auth/` | Encrypted Baileys auth adapter | `creds.enc` and opaque encrypted Signal-key entries (`k-<hmac>.enc`). Equivalent to a logged-in WhatsApp Web session; no plaintext JSON. |
| `$WHATSAPP_MCP_DATA_DIR/whatsapp.db` (plus encrypted `-wal`, `-shm`) | Encrypted SQLite store | AES-256-GCM ciphertext for chats, contacts, messages, media metadata, raw payloads, and keyed search token hashes. |
| `$WHATSAPP_MCP_DATA_DIR/media/` | `whatsapp_download_media` | Optional attachments larger than the call's `maxInlineBytes`, saved as plaintext `<chat>_<message>.<ext>` (owner-only files). Safe to delete; not encrypted by the app. |

This is the layout from [architecture.md](architecture.md#data-directory). The server creates the directory owner-only (0700), `key.json` and encrypted entries/database 0600. Legacy plaintext `auth/*.json` and `whatsapp.db` are migrated automatically at startup and removed. `$WHATSAPP_MCP_DATA_DIR` is `<repo>/data` for `pnpm start` from the repo root and `/data` (volume `whatsapp-mcp_whatsapp-data`) under Compose. `.gitignore` and `.dockerignore` exclude `data/`, `auth/`, databases, and QR files.

### Backups and restore

Treat the directory and master key as secret. Stop the server first so SQLite is consistent, back up the data directory or volume, and keep `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` separately (password manager or secret store—never only inside the same backup archive).

Bare metal, from the repo root (adjust `data` if `WHATSAPP_MCP_DATA_DIR` is elsewhere):

```bash
# Backup (server stopped)
tar czf ~/whatsapp-mcp-backup.tgz -C data .

# Restore into a fresh ./data (server stopped; same WHATSAPP_MCP_DATA_ENCRYPTION_KEY and key id)
rm -rf data && mkdir -m 700 data
tar xzf ~/whatsapp-mcp-backup.tgz -C data
```

Docker Compose, from the repo root (the volume name below assumes the default Compose project name `whatsapp-mcp`; if you use `-p <project>`, substitute `<project>_whatsapp-data`):

```bash
# Backup (service stopped)
docker compose stop
docker run --rm -v whatsapp-mcp_whatsapp-data:/data:ro -v "$HOME":/backup node:24-slim \
  tar czf /backup/whatsapp-mcp-backup.tgz -C /data .
docker compose start

# Restore into the stopped service (same WHATSAPP_MCP_DATA_ENCRYPTION_KEY and key id)
docker compose stop
docker run --rm -v whatsapp-mcp_whatsapp-data:/data -v "$HOME":/backup:ro node:24-slim \
  sh -c 'find /data -mindepth 1 -delete && tar xzf /backup/whatsapp-mcp-backup.tgz -C /data && chown -R node:node /data'
docker compose start
```

Restoring with the same `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` and key id (`WHATSAPP_MCP_DATA_ENCRYPTION_KEY_ID`, default `1`) decrypts the data; a different key fails closed and cannot decrypt it. A backup taken from a legacy plaintext deployment is still plaintext—handle and store it accordingly before the first encrypted startup migrates the live directory. Losing `auth/` (or the master key) means pairing again; losing `whatsapp.db` loses history that WhatsApp will not fully resend. Back up the master key separately from the backup archive.

## First-time pairing

This is a manual step with your phone, and it is the only thing that touches the real account. Automated tests never pair.

1. Start the server (`pnpm start` or `docker compose up -d --build`; `WHATSAPP_MCP_TRANSPORT` defaults to `baileys`). With no stored session `/healthz` reports `"whatsapp":"awaiting_pairing"` for the first couple of minutes and `disconnected` after that; either is fine.
2. Run the pairing helper from the repo checkout (it needs `pnpm install` for its MCP client and QR renderer, and works for Docker too because the port is published on the host):

   ```bash
   # Scan a QR code drawn in the terminal
   pnpm pair

   # Or link with an 8-character phone code: digits with country code, no +
   pnpm pair --phone <your-number>
   ```

   `pnpm pair` is `node --env-file-if-exists=.env scripts/pair.mjs`. The helper calls `whatsapp_get_status` and `whatsapp_start_pairing` over MCP with your token, shows the QR or code, redraws when WhatsApp rotates the QR, starts a fresh session if the old one expired, and waits up to 3 minutes (`PAIR_TIMEOUT_SECONDS`) for the phone. It writes nothing to disk.

   Any MCP client can pair too: `whatsapp_start_pairing` with `method: "qr"` returns the QR payload plus a rendered PNG as an MCP `image` content block (Claude Code and Claude Desktop show it inline), and `method: "phone_code"` with `phoneNumber` returns the code. Poll `whatsapp_get_status` until `connected`.
3. On the phone, open WhatsApp > **Linked devices** (Settings on iPhone, the ⋮ menu on Android) > **Link a device**. Scan the QR, or tap **Link with phone number instead** and type the 8-character code.
4. The helper prints `Connected` and `/healthz` reports `connected`. The session is now stored encrypted in `auth/` (`creds.enc`/`k-*.enc`) and survives restarts and container rebuilds; history sync fills the encrypted store over the next minutes. Check with `whatsapp_list_chats` from a client.

QR codes expire quickly (about 60 seconds for the first, 20 for each refresh); the helper redraws when the server publishes a new one. Never screenshot, save, or commit a QR code or pairing code.

### Logout and unlinking

- **From the server:** `whatsapp_logout` with `confirm: true` unlinks the device and deletes `auth/`. Stored encrypted messages in `whatsapp.db` and plaintext files in `media/` stay; delete them yourself if you want them gone.
- **From the phone:** Linked devices > tap the device > **Log out**. The adapter sees the logged-out close, moves to `logged_out`, and clears the session; pair again to reconnect.
- **Stopping the server or container** does not unlink. The device stays linked and resumes on the next start. WhatsApp itself logs out linked devices when the phone has been offline for about 14 days.
- **Deleting the data directory** forgets the session locally, but the phone still lists the device until you remove it there.

## Remote access

The server only listens on `127.0.0.1`. To reach it from another machine, put an HTTPS proxy in front of it and add the proxy's public hostname to `WHATSAPP_MCP_ALLOWED_HOSTS`. Both proxies below keep the original `Host` header, so without that entry every request gets `403` from the DNS-rebinding guard. The bearer token is still required on every request.

| Option | Reachable from | Works with |
| --- | --- | --- |
| Tailscale Serve (recommended) | Devices signed in to your tailnet | Claude Code, Codex, OpenCode, Claude Desktop's local bridge on other machines; Capy threads on machines in the tailnet |
| Tailscale Funnel or Cloudflare Tunnel | The public internet | Everything above, plus cloud-brokered clients: claude.ai custom connectors and Capy Streamable HTTP servers |

### Tailscale Serve (private, recommended)

Tailscale Serve proxies an HTTPS URL on your tailnet to the local port and handles certificates.

1. In the Tailscale admin console, enable MagicDNS and HTTPS certificates (DNS page).
2. Start Tailscale on the server machine and proxy the server:

   ```bash
   tailscale up
   tailscale serve --bg http://127.0.0.1:8787
   tailscale serve status
   ```

   `--bg` keeps the proxy configured across restarts. The URL is `https://<machine>.<tailnet>.ts.net`; `tailscale status --json | jq -r .Self.DNSName` prints the name (drop the trailing dot).
3. Allow that hostname and restart the server:

   ```bash
   # .env
   WHATSAPP_MCP_ALLOWED_HOSTS=<machine>.<tailnet>.ts.net
   ```

   Then `pnpm start` again, or `docker compose up -d` (recreates the container with the new environment).
4. Clients on the tailnet use `https://<machine>.<tailnet>.ts.net/mcp` with the same `Authorization: Bearer` header. Check from another tailnet device:

   ```bash
   curl https://<machine>.<tailnet>.ts.net/healthz
   ```

Stop serving with `tailscale serve --https=443 off` (or `tailscale serve reset` to clear all Serve config). Tailscale ACLs decide which tailnet devices can reach the server at all.

### Public HTTPS: Tailscale Funnel or Cloudflare Tunnel

Use a public URL only for clients that connect from their vendor's cloud, such as claude.ai custom connectors and Capy's Streamable HTTP servers. The endpoint is then on the internet and the bearer token is the only lock, so use a full 64-hex-character token and consider `WHATSAPP_MCP_READ_ONLY=true`.

**Tailscale Funnel** publishes the same `ts.net` hostname to the internet (ports 443, 8443, or 10000 only; claude.ai requires 443):

```bash
tailscale funnel --bg http://127.0.0.1:8787
tailscale funnel status
tailscale funnel reset      # stop
```

Funnel must be allowed for the device in the tailnet policy. A port cannot be Serve and Funnel at once; the last command wins.

**Cloudflare Tunnel** needs a domain on Cloudflare. Use a named tunnel so the hostname is stable:

```bash
brew install cloudflared
cloudflared tunnel login
cloudflared tunnel create whatsapp-mcp
cloudflared tunnel route dns whatsapp-mcp whatsapp-mcp.example.com
```

`~/.cloudflared/config.yml`:

```yaml
tunnel: <TUNNEL-UUID>
credentials-file: /Users/<you>/.cloudflared/<TUNNEL-UUID>.json
ingress:
  - hostname: whatsapp-mcp.example.com
    service: http://127.0.0.1:8787
  - service: http_status:404
```

```bash
cloudflared tunnel run whatsapp-mcp
```

Then set `WHATSAPP_MCP_ALLOWED_HOSTS=whatsapp-mcp.example.com` and restart the server. A quick tunnel (`cloudflared tunnel --url http://127.0.0.1:8787`) gets a random `trycloudflare.com` name on every run, so it suits a one-off test only. Cloudflare Access can sit in front for clients that can send extra headers, but claude.ai and Capy then need its service-token headers too.

## Local clients: HTTP or stdio

- **HTTP (preferred):** point the client at `http://127.0.0.1:8787/mcp` with header `Authorization: Bearer <token>`. Claude Code, Codex, and OpenCode all support this; see [clients.md](clients.md).
- **stdio:** for clients that can only launch a command, run the bridge. It reads `WHATSAPP_MCP_URL` and `WHATSAPP_MCP_TOKEN` and relays JSON-RPC to the running server; it opens no WhatsApp connection of its own, so it fails if the server is down.

  ```bash
  # absolute paths, token kept in .env instead of the client's config (verified with an empty environment)
  /opt/homebrew/bin/node --env-file=/ABSOLUTE/PATH/TO/whatsapp-mcp/.env /ABSOLUTE/PATH/TO/whatsapp-mcp/dist/cli.js stdio

  # or through pnpm; --silent matters, because pnpm's script banner on stdout corrupts the MCP stream
  pnpm --silent --dir /ABSOLUTE/PATH/TO/whatsapp-mcp stdio
  ```

  Variables already set in the environment win over `--env-file`. GUI apps do not inherit your shell's `PATH`, so use the absolute `node` path (`which node`; `/opt/homebrew/bin/node` with Homebrew on Apple silicon). Plain `pnpm stdio` is fine for poking at the bridge by hand but not as a client's launch command.

## Security checklist

- Keep the server on `127.0.0.1` (bare metal) or `127.0.0.1:8787:8787` (Docker). Remote access goes through Tailscale or Cloudflare, never a router port-forward or a `0.0.0.0` host bind.
- Set a random `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` (`openssl rand -base64 32`), keep it in `.env` (mode 600)/secret manager only, back it up separately from the data volume, and never commit it. The app encrypts message stores and credentials at rest, but the running process (and anyone with the master key) can decrypt them; this is not client-to-server end-to-end encryption.
- Use a 64-hex-character token from `openssl rand -hex 32`, keep `.env` at mode 600, and rotate the token if it might have leaked.
- `WHATSAPP_MCP_READ_ONLY=true` hides `whatsapp_send_text` and `whatsapp_send_media` from every client. Pairing and logout stay available to token holders.
- `/healthz` needs no token and reveals only name, version, transport, and connection state.
- Baileys is an unofficial WhatsApp Web client. WhatsApp can ban numbers that use it, especially for bulk or automated messaging. Keep sending human-paced and confirmed by you.
- There is no OAuth and no multi-user model: one owner, one token, one WhatsApp account.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `config error: WHATSAPP_MCP_TOKEN must be at least 32 characters` | The token is empty or short. Set it in `.env`. Under Compose the container restarts in a loop until you do. |
| `config error: WHATSAPP_MCP_DATA_ENCRYPTION_KEY is required` / `must decode to exactly 32 bytes` | Missing or malformed master key. Set 32 random bytes (base64 or hex) in `.env`; the server refuses to run without it. |
| `data protection error: Could not unlock user data ...` / `master encryption key is wrong` | `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` (or key id) does not match the existing `key.json`. Restore the original key from your separate backup; do not delete `key.json` over existing data. |
| `data protection error: ... key.json is missing` | The key file was removed from an encrypted data directory. Restore `key.json` from backup; generating a new key cannot recover existing data. |
| `/healthz` says `disconnected` with no session | The unpaired QR session timed out. Run `pnpm pair` (or `whatsapp_start_pairing`) to start a new one. |
| `whatsapp_get_status` shows `lastError` "Another client opened this WhatsApp session" | A second server (or a copied `auth/`) took over the session. Stop the other one, then call `whatsapp_start_pairing` or restart to reconnect. |
| Tool errors `not_connected:` / `not_paired:` | The account is not linked or the socket is down; check `whatsapp_get_status` and pair if needed. |
| `media_unavailable:` from `whatsapp_download_media` | WhatsApp no longer serves that file (old media expires) or the message has no stored payload. |
| `blocked_url:` from `whatsapp_send_media` | URL media is fetched only from public http(s) hosts; loopback, private, link-local, and metadata addresses are refused. Send the bytes as `base64` instead. |
| `401` from `/mcp` | Missing or wrong token. `WWW-Authenticate` carries `error="invalid_token"` when one was sent. |
| `403` through a tunnel | The tunnel hostname is not in `WHATSAPP_MCP_ALLOWED_HOSTS`, or the server was not restarted after adding it. |
| `EADDRINUSE` | Another process has port 8787, often the other run mode. Stop it or change `WHATSAPP_MCP_PORT` (and `WHATSAPP_MCP_URL`). |
| Bridge reports `Bridge: ...` errors | The HTTP server is not running or `WHATSAPP_MCP_URL` points elsewhere. |
