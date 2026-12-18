# Hosting

How to run the whatsapp-mcp server on your own Mac, keep it private, pair it with WhatsApp, and reach it from other machines. Client configuration is in [clients.md](clients.md).

One process, `whatsapp-mcp serve`, holds the single WhatsApp linked-device session. It serves MCP over Streamable HTTP at `http://127.0.0.1:8787/mcp` (bearer token required) and an unauthenticated health check at `/healthz`. Clients that only speak stdio use `whatsapp-mcp stdio`, a relay to that HTTP server. Never run a second server against the same data directory.

Everything on this page is implemented: the Baileys transport, the SQLite store, and all 11 MCP tools. Live pairing, history sync, and media transfer against a real account are manual steps (see [First-time pairing](#first-time-pairing)); automated tests use a fake transport and a mocked Baileys socket. Auth is one static bearer token; there is no OAuth.

## Requirements

- Node.js 24 or newer and pnpm 9 (`corepack enable` picks up the pinned `pnpm@9.15.9`), for bare-metal runs and the helper scripts.
- Docker with Compose v2.24 or newer (Docker Desktop, OrbStack, or Colima), for the container route.
- `openssl` for generating the token (preinstalled on macOS).

## Configuration

All configuration is environment variables. Bare-metal scripts read `.env` in the repo root (`node --env-file-if-exists=.env`); `compose.yaml` loads the same file. Start from the template:

```bash
cp .env.example .env
chmod 600 .env
```

| Variable | Default | Notes |
| --- | --- | --- |
| `WHATSAPP_MCP_TOKEN` | required, 32+ chars | Bearer token for `/mcp` and the stdio bridge. `serve` refuses to start without it. |
| `WHATSAPP_MCP_HOST` | `127.0.0.1` | Bind address. Compose forces `0.0.0.0` inside the container. |
| `WHATSAPP_MCP_PORT` | `8787` | Listen port. Compose also uses it as the published host port. |
| `WHATSAPP_MCP_ALLOWED_HOSTS` | empty | Extra `Host` header names, comma-separated. `localhost`, `127.0.0.1`, and `[::1]` are always allowed. Add tunnel hostnames here. |
| `WHATSAPP_MCP_TRANSPORT` | `baileys` | `baileys` links a real account; `fake` is an in-memory stand-in for development and smoke tests (already "paired", never touches WhatsApp). |
| `WHATSAPP_MCP_DATA_DIR` | `./data` | Session, database, and media. Compose forces `/data`. |
| `WHATSAPP_MCP_READ_ONLY` | `false` | `true` removes the send tools from the server entirely. |
| `WHATSAPP_MCP_MEDIA_MAX_BYTES` | `16777216` (16 MiB) | Largest file `whatsapp_send_media` accepts, from base64 or a URL (1024 to 104857600). The `/mcp` request body limit grows with it. |
| `WHATSAPP_MCP_URL` | `http://127.0.0.1:8787/mcp` | Used only by `whatsapp-mcp stdio` and `scripts/pair.mjs` (`pnpm pair`). |

### Generate the token

```bash
openssl rand -hex 32
```

Put the output in `.env` as `WHATSAPP_MCP_TOKEN=...`. Clients need the same value; the client examples read it from a `WHATSAPP_MCP_TOKEN` environment variable so it never lands in their config files. One way to keep it out of dotfiles on macOS is the login Keychain:

```bash
security add-generic-password -a "$USER" -s whatsapp-mcp -w "<token>"
# in ~/.zshrc
export WHATSAPP_MCP_TOKEN="$(security find-generic-password -a "$USER" -s whatsapp-mcp -w)"
```

**The token is the account.** Anyone holding it can read every synced chat, send messages as you, start pairing, and log the device out. Treat it like a password: never commit it, never paste it into chat, and rotate it (edit `.env`, restart, update clients) if it leaks.

## Run on the Mac (bare metal)

```bash
git clone https://github.com/reeyank/whatsapp-mcp.git && cd whatsapp-mcp
pnpm install --frozen-lockfile
pnpm build
cp .env.example .env && chmod 600 .env   # then set WHATSAPP_MCP_TOKEN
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
cp .env.example .env && chmod 600 .env   # set WHATSAPP_MCP_TOKEN
docker compose up -d --build
docker compose ps                        # STATUS shows (healthy) after the first check
docker compose logs -f
curl http://127.0.0.1:8787/healthz
```

What the compose file sets:

- **Port:** published as `127.0.0.1:${WHATSAPP_MCP_PORT:-8787}:8787`, so only this Mac can connect. Inside the container the server binds `0.0.0.0`, which it must for Docker's port forwarding to reach it; the host-side `127.0.0.1` is what keeps it private. Do not change it to `8787:8787`, which listens on every interface.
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

## Where state lives

| Path | Written by | Contents |
| --- | --- | --- |
| `$WHATSAPP_MCP_DATA_DIR/auth/` | Baileys adapter | Linked-device credentials and Signal keys. Equivalent to a logged-in WhatsApp Web session. |
| `$WHATSAPP_MCP_DATA_DIR/whatsapp.db` (plus `-wal`, `-shm`) | SQLite store | Synced chats, contacts, and message history, including full-text search. |
| `$WHATSAPP_MCP_DATA_DIR/media/` | `whatsapp_download_media` | Attachments larger than the call's `maxInlineBytes`, saved as `<chat>_<message>.<ext>` (owner-only files). Safe to delete. |

This is the layout from [architecture.md](architecture.md#data-directory). The server creates the directory owner-only (0700) and the database file 0600. `$WHATSAPP_MCP_DATA_DIR` is `<repo>/data` for `pnpm start` from the repo root and `/data` (volume `whatsapp-mcp_whatsapp-data`) under Compose. `.gitignore` and `.dockerignore` exclude `data/`, `auth/`, databases, and QR files.

All of it is secret: `auth/` lets anyone impersonate the linked device, and the database is your message history. Back it up only to encrypted storage. Stop the server first so SQLite is consistent:

```bash
# Bare metal
tar czf ~/whatsapp-mcp-backup.tgz -C data .

# Docker Compose
docker compose stop
docker run --rm -v whatsapp-mcp_whatsapp-data:/data:ro -v "$HOME":/backup node:24-slim   tar czf /backup/whatsapp-mcp-backup.tgz -C /data .
docker compose start
```

Losing `auth/` only means pairing again. Losing `whatsapp.db` loses history that WhatsApp will not fully resend.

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
4. The helper prints `Connected` and `/healthz` reports `connected`. The session is now in `auth/` and survives restarts and container rebuilds; history sync fills the store over the next minutes. Check with `whatsapp_list_chats` from a client.

QR codes expire quickly (about 60 seconds for the first, 20 for each refresh); the helper redraws when the server publishes a new one. Never screenshot, save, or commit a QR code or pairing code.

### Logout and unlinking

- **From the server:** `whatsapp_logout` with `confirm: true` unlinks the device and deletes `auth/`. Stored messages in `whatsapp.db` and files in `media/` stay; delete them yourself if you want them gone.
- **From the phone:** Linked devices > tap the device > **Log out**. The adapter sees the logged-out close, moves to `logged_out`, and clears the session; pair again to reconnect.
- **Stopping the server or container** does not unlink. The device stays linked and resumes on the next start. WhatsApp itself logs out linked devices when the phone has been offline for about 14 days.
- **Deleting the data directory** forgets the session locally, but the phone still lists the device until you remove it there.

## Remote access

The server only listens on `127.0.0.1`. To reach it from another machine, put an HTTPS proxy in front of it and add the proxy's public hostname to `WHATSAPP_MCP_ALLOWED_HOSTS`. Both proxies below keep the original `Host` header, so without that entry every request gets `403` from the DNS-rebinding guard. The bearer token is still required on every request.

| Option | Reachable from | Works with |
| --- | --- | --- |
| Tailscale Serve (recommended) | Devices signed in to your tailnet | Claude Code, Codex, OpenCode, Claude Desktop's local bridge on other Macs; Capy threads on machines in the tailnet |
| Tailscale Funnel or Cloudflare Tunnel | The public internet | Everything above, plus cloud-brokered clients: claude.ai custom connectors and Capy Streamable HTTP servers |

### Tailscale Serve (private, recommended)

Tailscale Serve proxies an HTTPS URL on your tailnet to the local port and handles certificates.

1. In the Tailscale admin console, enable MagicDNS and HTTPS certificates (DNS page).
2. Start Tailscale on the Mac and proxy the server:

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

Stop serving with `tailscale serve --https=443 off` (or `tailscale serve reset` to clear all Serve config). Tailscale ACLs decide which tailnet devices can reach the Mac at all.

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
- Use a 64-hex-character token from `openssl rand -hex 32`, keep `.env` at mode 600, and rotate the token if it might have leaked.
- `WHATSAPP_MCP_READ_ONLY=true` hides `whatsapp_send_text` and `whatsapp_send_media` from every client. Pairing and logout stay available to token holders.
- `/healthz` needs no token and reveals only name, version, transport, and connection state.
- Baileys is an unofficial WhatsApp Web client. WhatsApp can ban numbers that use it, especially for bulk or automated messaging. Keep sending human-paced and confirmed by you.
- There is no OAuth and no multi-user model: one owner, one token, one WhatsApp account.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `config error: WHATSAPP_MCP_TOKEN must be at least 32 characters` | The token is empty or short. Set it in `.env`. Under Compose the container restarts in a loop until you do. |
| `/healthz` says `disconnected` with no session | The unpaired QR session timed out. Run `pnpm pair` (or `whatsapp_start_pairing`) to start a new one. |
| `whatsapp_get_status` shows `lastError` "Another client opened this WhatsApp session" | A second server (or a copied `auth/`) took over the session. Stop the other one, then call `whatsapp_start_pairing` or restart to reconnect. |
| Tool errors `not_connected:` / `not_paired:` | The account is not linked or the socket is down; check `whatsapp_get_status` and pair if needed. |
| `media_unavailable:` from `whatsapp_download_media` | WhatsApp no longer serves that file (old media expires) or the message has no stored payload. |
| `blocked_url:` from `whatsapp_send_media` | URL media is fetched only from public http(s) hosts; loopback, private, link-local, and metadata addresses are refused. Send the bytes as `base64` instead. |
| `401` from `/mcp` | Missing or wrong token. `WWW-Authenticate` carries `error="invalid_token"` when one was sent. |
| `403` through a tunnel | The tunnel hostname is not in `WHATSAPP_MCP_ALLOWED_HOSTS`, or the server was not restarted after adding it. |
| `EADDRINUSE` | Another process has port 8787, often the other run mode. Stop it or change `WHATSAPP_MCP_PORT` (and `WHATSAPP_MCP_URL`). |
| Bridge reports `Bridge: ...` errors | The HTTP server is not running or `WHATSAPP_MCP_URL` points elsewhere. |
