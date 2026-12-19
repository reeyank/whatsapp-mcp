# Client setup

Copy-paste configuration for connecting MCP clients to WhatsApp MCP: first the hosted service at [whatsapp.reeyan.md](https://whatsapp.reeyan.md) (OAuth), then a self-hosted server (static bearer token).

## Hosted service

The hosted service uses [email/password accounts](https://whatsapp.reeyan.md/sign-up) and OAuth 2.1 for MCP clients. There are no API keys or `Authorization` headers to create: each client registers itself through Client ID Metadata Documents or Dynamic Client Registration, gets a scoped grant you can revoke in the dashboard, and signs in through the browser consent screen. Endpoint: `https://whatsapp.reeyan.md/mcp`. Sending is off by default; turn on **Allow sending** in Dashboard → Permissions and grant `whatsapp:send` to send.

| Client | Hosted setup | Sign-in |
| --- | --- | --- |
| [Claude Code](#hosted-claude-code) | `claude mcp add --transport http --scope user whatsapp https://whatsapp.reeyan.md/mcp` | `/mcp` → whatsapp → Authenticate |
| [Claude (web, desktop, mobile)](#hosted-claude) | [Add to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=WhatsApp%20MCP&connectorUrl=https%3A%2F%2Fwhatsapp.reeyan.md%2Fmcp), or Settings → Connectors → Add custom connector with URL `https://whatsapp.reeyan.md/mcp` | Connect / approve in browser |
| [Codex](#hosted-codex) | `codex mcp add whatsapp --url https://whatsapp.reeyan.md/mcp` then `codex mcp login whatsapp` | Browser login |
| [OpenCode](#hosted-opencode) | Remote server entry below, then `opencode mcp auth whatsapp` | OAuth on connect |
| [Capy](#hosted-capy) | Settings → MCP & plugins → MCP server: Streamable HTTP, URL `https://whatsapp.reeyan.md/mcp`, key `whatsapp`, Authentication OAuth, Owner **Only you** | Connect / approve in browser |
| [Other clients](#hosted-other-clients) | Endpoint and OAuth discovery metadata below; stdio-only clients need an HTTP-to-stdio bridge such as `mcp-remote` | OAuth 2.1 |

### Hosted: Claude Code

```bash
claude mcp add --transport http --scope user whatsapp https://whatsapp.reeyan.md/mcp
```

Run `/mcp` inside Claude Code, select **whatsapp**, and choose **Authenticate** (some versions also provide `claude mcp login whatsapp`). Approve the scopes in the browser.

### Hosted: Claude

On claude.ai, Claude Desktop, and the Claude mobile apps, use **Add to Claude** above or **Settings → Connectors → Add custom connector**: name it `WhatsApp MCP`, URL `https://whatsapp.reeyan.md/mcp`, leave OAuth client fields empty (Claude registers itself), then connect and approve. Cloud connectors need a public HTTPS URL on port 443. Menu labels and plan limits vary by Claude release.

### Hosted: Codex

```bash
codex mcp add whatsapp --url https://whatsapp.reeyan.md/mcp
codex mcp login whatsapp
```

If your Codex version does not provide `codex mcp login`, start a session and follow the sign-in prompt. That writes:

```toml
[mcp_servers.whatsapp]
url = "https://whatsapp.reeyan.md/mcp"
```

### Hosted: OpenCode

Add the remote server to `opencode.json` (project) or `~/.config/opencode/opencode.json` (all projects):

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

Then run `opencode mcp auth whatsapp` (or let OpenCode trigger OAuth on first connect) and check with `/mcps` in the TUI. Older OpenCode releases nest servers directly under `mcp`.

### Hosted: Capy

In Capy, open **Settings → MCP & plugins** and add an **MCP server**:

- Transport: **Streamable HTTP**
- URL: `https://whatsapp.reeyan.md/mcp`
- Key: `whatsapp` (tools appear as `whatsapp__whatsapp_send_text`)
- Authentication: **OAuth** — choose Connect and approve in the browser
- Owner: **Only you**; an organization-owned server would give every member access to your WhatsApp

Choose **Test**; **Connected** means Capy listed the tools.

### Hosted: other clients

- Endpoint: `https://whatsapp.reeyan.md/mcp` (Streamable HTTP, stateless)
- Protected resource metadata: `https://whatsapp.reeyan.md/.well-known/oauth-protected-resource` (also served under `/mcp`)
- Authorization server metadata: `https://whatsapp.reeyan.md/.well-known/oauth-authorization-server`
- Client registration: Client ID Metadata Documents, or Dynamic Client Registration as a fallback
- Grant: authorization code with PKCE (S256), resource `https://whatsapp.reeyan.md/mcp`, refresh tokens issued
- Scopes: `whatsapp:read` (required), `whatsapp:send` (optional; also requires Allow sending)

An unauthenticated request returns `401` with a `WWW-Authenticate` header pointing at the resource metadata, which starts the flow automatically in compliant clients. Stdio-only clients need an HTTP-to-stdio bridge such as `mcp-remote`. Full hosted steps and troubleshooting: [whatsapp.reeyan.md/docs#clients](https://whatsapp.reeyan.md/docs#clients).

## Self-hosted server

The rest of this page covers connecting clients to a self-hosted server with a static bearer token. Start the server first ([hosting.md](hosting.md)).

Every example assumes:

- The server is at `http://127.0.0.1:8787/mcp`. For a remote client, swap in your tunnel URL, such as `https://<machine>.<tailnet>.ts.net/mcp`, and add that hostname to `WHATSAPP_MCP_ALLOWED_HOSTS` on the server.
- The token is in a `WHATSAPP_MCP_TOKEN` environment variable in the shell or app that launches the client (see [Generate the token and master key](hosting.md#generate-the-token-and-master-key)). Where a client can read environment variables, the config holds only a reference, never the token.
- `/ABSOLUTE/PATH/TO/whatsapp-mcp` is your checkout, built with `pnpm build`, for the stdio bridge.

Formats were checked against each vendor's documentation on 2026-12-18 (sources at the end). Claude Code, Codex, and the stdio bridge were also run against a local server with the fake transport (see [Verification](#verification)).

| Client | Recommended route | Token handling |
| --- | --- | --- |
| [Claude Code](#claude-code) | Streamable HTTP | `${WHATSAPP_MCP_TOKEN}` expanded from the environment |
| [Claude Desktop](#claude-desktop) | Local stdio bridge | Read from `.env` by `node --env-file` |
| [Claude apps (claude.ai, mobile)](#claudeai-and-the-claude-apps-custom-connector) | Custom connector, API key sign-in | Stored encrypted by Anthropic; needs a public HTTPS URL |
| [Codex](#codex-cli-and-ide-extension) | Streamable HTTP | `bearer_token_env_var` |
| [OpenCode](#opencode) | Remote server | `{env:WHATSAPP_MCP_TOKEN}` |
| [Capy](#capy) | Streamable HTTP via public URL, or stdio on device threads | Stored encrypted by Capy; no variable expansion |
| [Anything stdio-only](#any-stdio-only-client) | `whatsapp-mcp stdio` | Environment or `.env` |

## Claude Code

Add the server for all your projects (user scope, stored in `~/.claude.json`). Single quotes keep the shell from expanding the reference, so Claude Code stores `${WHATSAPP_MCP_TOKEN}` and expands it at startup:

```bash
claude mcp add --transport http --scope user whatsapp http://127.0.0.1:8787/mcp \
  --header 'Authorization: Bearer ${WHATSAPP_MCP_TOKEN}'
```

Or the same thing as JSON:

```bash
claude mcp add-json --scope user whatsapp \
  '{"type":"http","url":"http://127.0.0.1:8787/mcp","headers":{"Authorization":"Bearer ${WHATSAPP_MCP_TOKEN}"}}'
```

To share it with a project instead, commit a `.mcp.json` at the project root. Claude Code asks you to approve project servers the first time:

```json
{
  "mcpServers": {
    "whatsapp": {
      "type": "http",
      "url": "${WHATSAPP_MCP_URL:-http://127.0.0.1:8787/mcp}",
      "headers": {
        "Authorization": "Bearer ${WHATSAPP_MCP_TOKEN}"
      }
    }
  }
}
```

Check it with `claude mcp get whatsapp` or `/mcp` inside a session. A wrong or unset token shows `Failed to connect — Server rejected the configured Authorization header (HTTP 401)`; an unset variable also prints `Missing environment variables: WHATSAPP_MCP_TOKEN`.

Notes:

- `"type": "http"` is required; an entry with a `url` and no `type` is treated as stdio and skipped.
- Claude Code deliberately reads credential-like variables such as `ANTHROPIC_API_KEY` as empty in remote headers. `WHATSAPP_MCP_TOKEN` is not on that list.
- Remove with `claude mcp remove whatsapp -s user`.

## Claude Desktop

Claude Desktop has two separate mechanisms:

- **Local MCP servers** in `claude_desktop_config.json` run on your Mac and use its network. This is the route for a server on `127.0.0.1`. They launch a command, so use the stdio bridge.
- **Custom connectors** are configured in your Claude account and connect from Anthropic's cloud, not from your Mac, even inside Claude Desktop. They need a public URL; see [the next section](#claudeai-and-the-claude-apps-custom-connector).

For the local route, open Claude Desktop > Settings > Developer > **Edit Config**, which opens `~/Library/Application Support/Claude/claude_desktop_config.json`, and add:

```json
{
  "mcpServers": {
    "whatsapp": {
      "command": "/opt/homebrew/bin/node",
      "args": [
        "--env-file=/ABSOLUTE/PATH/TO/whatsapp-mcp/.env",
        "/ABSOLUTE/PATH/TO/whatsapp-mcp/dist/cli.js",
        "stdio"
      ]
    }
  }
}
```

Restart Claude Desktop. The bridge reads `WHATSAPP_MCP_TOKEN` and `WHATSAPP_MCP_URL` from the server's `.env`, so the token never appears in Claude's config. Use absolute paths everywhere: the app does not inherit your shell `PATH` (`which node` shows yours). If you would rather not point at `.env`, drop the `--env-file` argument and add `"env": { "WHATSAPP_MCP_URL": "http://127.0.0.1:8787/mcp", "WHATSAPP_MCP_TOKEN": "<token>" }`, which puts the token in that file.

## claude.ai and the Claude apps (custom connector)

Custom connectors work on claude.ai, Claude Desktop, Cowork, and the mobile apps, on Free (one connector), Pro, Max, Team, and Enterprise plans. As of 2026-12-18 they offer three sign-in methods: OAuth, **API key**, and no sign-in. The API key method sends a fixed `Authorization: Bearer` header, which is exactly what this server expects, so OAuth is not required.

The catch is reachability. Anthropic's cloud makes the connection, so the server must be on the public internet over HTTPS on port 443. Tailscale Serve (tailnet only) and `127.0.0.1` do not work; Tailscale Funnel or a Cloudflare Tunnel does ([hosting.md](hosting.md#public-https-tailscale-funnel-or-cloudflare-tunnel)).

1. Publish the server, for example `tailscale funnel --bg http://127.0.0.1:8787`, and add the hostname to `WHATSAPP_MCP_ALLOWED_HOSTS`.
2. Pro or Max: open the connectors page in Claude's settings > **+ Add** > **Add custom connector**. Team or Enterprise: an Owner adds it under Organization settings > Connectors.
3. URL: `https://<machine>.<tailnet>.ts.net/mcp` (or your Cloudflare hostname).
4. Sign-in method: **API key**. Paste the token, and under **Send as** choose **Authorization: Bearer** (Claude adds the `Bearer ` prefix).
5. Enable it per conversation from the **+** menu > Connectors.

To change the token later, remove the connector and add it again. On a Team or Enterprise plan everyone who uses the connector shares that one token, and with it your WhatsApp account; keep it a personal connector. This route is documented but not yet verified end to end against a self-hosted public URL.

Without a public URL, use Claude Code or the Claude Desktop local config above.

## Codex (CLI and IDE extension)

Codex keeps MCP servers in `~/.codex/config.toml` (or a trusted project's `.codex/config.toml`). The CLI, the IDE extension, and the ChatGPT desktop app on the same Codex host share it.

```bash
codex mcp add whatsapp --url http://127.0.0.1:8787/mcp --bearer-token-env-var WHATSAPP_MCP_TOKEN
```

That writes:

```toml
[mcp_servers.whatsapp]
url = "http://127.0.0.1:8787/mcp"
bearer_token_env_var = "WHATSAPP_MCP_TOKEN"
```

Codex reads `WHATSAPP_MCP_TOKEN` when it starts and sends `Authorization: Bearer <value>`. `codex mcp list` shows the entry; `/mcp` in the TUI shows its tools. Optional keys from the reference: `startup_timeout_sec`, `tool_timeout_sec`, `enabled_tools` / `disabled_tools` (for example `disabled_tools = ["whatsapp_send_text", "whatsapp_send_media"]` for a read-only client), and `default_tools_approval_mode`.

stdio alternative, forwarding the two variables from Codex's environment:

```toml
[mcp_servers.whatsapp]
command = "node"
args = ["/ABSOLUTE/PATH/TO/whatsapp-mcp/dist/cli.js", "stdio"]
env_vars = ["WHATSAPP_MCP_TOKEN", "WHATSAPP_MCP_URL"]
```

## OpenCode

OpenCode reads `opencode.json` (or `.jsonc`) in the project, or `~/.config/opencode/opencode.json` for every project. Current OpenCode nests servers under `mcp.servers`:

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

`{env:NAME}` is OpenCode's substitution syntax; `$NAME` is not expanded in JSON strings. `"oauth": false` stops OpenCode from trying OAuth discovery, which it does by default for remote servers. The CLI equivalent (add `--global` for the user config, and add `"oauth": false` by hand afterwards):

```bash
opencode mcp add whatsapp --url http://127.0.0.1:8787/mcp --header 'Authorization=Bearer {env:WHATSAPP_MCP_TOKEN}'
```

Local (stdio) alternative:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "whatsapp": {
        "type": "local",
        "command": ["node", "/ABSOLUTE/PATH/TO/whatsapp-mcp/dist/cli.js", "stdio"],
        "environment": {
          "WHATSAPP_MCP_URL": "http://127.0.0.1:8787/mcp",
          "WHATSAPP_MCP_TOKEN": "{env:WHATSAPP_MCP_TOKEN}"
        }
      }
    }
  }
}
```

Older OpenCode releases put servers directly under `mcp` (`"mcp": { "whatsapp": { "type": "remote", ... } }`); the schema still accepts that form as deprecated. On OpenCode 2.5.1, `opencode mcp add` wrote the `mcp.servers` entry above, but `opencode mcp list` printed `No MCP servers configured` for every project config tried, including one with no headers, so the connection is not verified from the OpenCode CLI yet. Check with `/mcps` in the TUI.

## Capy

Capy manages MCP servers in **Settings → MCP & plugins** (**Yours** for personal servers, **Organization** for shared ones). Add one with the **MCP server** form:

**Streamable HTTP** (works for cloud and device threads):

- URL: a public HTTPS URL, such as `https://<machine>.<tailnet>.ts.net/mcp` from Tailscale Funnel or a Cloudflare Tunnel hostname. Capy connects from its cloud, so `127.0.0.1` and tailnet-only Serve URLs do not work.
- Key: `whatsapp`. Capy prefixes tool names with it, so tools appear as `whatsapp__whatsapp_send_text`.
- Owner: **Only you**, and the whatsapp-mcp project if you want to limit it. An organization server would give every member your WhatsApp account.
- Authentication: **API key**. Under **Headers** add `Authorization` = `Bearer <token>`. Capy encrypts the value and sends it only to this server. Capy does not expand variables, so a value of `Bearer $WHATSAPP_MCP_TOKEN` or `${WHATSAPP_MCP_TOKEN}` fails; paste the real token into the form, never into chat.
- Click **Test**. **Connected** means Capy listed the tools.

**STDIO** (runs on each thread's machine, so it suits threads on a paired device such as the Mac that runs the server):

- Command to launch: `/opt/homebrew/bin/node`
- Arguments: `--env-file=/ABSOLUTE/PATH/TO/whatsapp-mcp/.env`, `/ABSOLUTE/PATH/TO/whatsapp-mcp/dist/cli.js`, `stdio`
- Or leave out `--env-file` and set Variables `WHATSAPP_MCP_URL=http://127.0.0.1:8787/mcp` and `WHATSAPP_MCP_TOKEN=<token>`.

The STDIO command must exist on every machine the thread runs on; Capy cloud machines do not have your checkout or a route to `127.0.0.1` on your Mac. For cloud threads without a public URL, Capy's Tailscale integration can put project machines on your tailnet, after which a STDIO bridge built in the project's setup can use the Tailscale Serve URL. The **Advanced** import in the add form accepts the Claude Code JSON or Codex TOML above, but does not import `${...}` secret references; enter the token on the review screen.

## Any stdio-only client

Use the bridge as the launch command. It relays to the running HTTP server and holds no WhatsApp session, so the server must be up.

```bash
WHATSAPP_MCP_URL=http://127.0.0.1:8787/mcp WHATSAPP_MCP_TOKEN=... node /ABSOLUTE/PATH/TO/whatsapp-mcp/dist/cli.js stdio
# or let node read both from the server's .env
node --env-file=/ABSOLUTE/PATH/TO/whatsapp-mcp/.env /ABSOLUTE/PATH/TO/whatsapp-mcp/dist/cli.js stdio
```

`whatsapp-mcp stdio` is the same command through the package's `bin` entry. If you launch it through pnpm, use `pnpm --silent --dir /ABSOLUTE/PATH/TO/whatsapp-mcp stdio`: without `--silent`, pnpm prints its script banner on stdout and the client sees invalid JSON. Bridge errors go to stderr prefixed `[whatsapp-mcp] bridge:`, and a failed request comes back to the client as a JSON-RPC error.

## Verification

Verified on 2026-12-18 against `node dist/cli.js serve` on port 18787 with `WHATSAPP_MCP_TRANSPORT=fake` and a throwaway token, with each client pointed at an isolated config directory:

| Client | Version | Result |
| --- | --- | --- |
| Claude Code, `claude mcp add-json` and `claude mcp add --header` (user scope) | 2.1.341 | `claude mcp list`: Connected with the token; HTTP 401 failure with a wrong or unset token |
| Codex, `codex mcp add --url --bearer-token-env-var` | 0.162.1 | App-server `mcpServerStatus/list`: 11 tools; "Auth required" with a wrong token |
| Codex, stdio bridge with `env_vars` | 0.162.1 | 11 tools |
| Claude Desktop's command (`/opt/homebrew/bin/node --env-file=... dist/cli.js stdio`) run with an empty environment | Node 26.11 | `initialize` plus `tools/list`: 11 tools |
| `pnpm --silent --dir ... stdio` | pnpm 9.15.9 | 11 tools; plain `pnpm stdio` breaks the stream |
| OpenCode | 2.5.1 | Config accepted (`opencode debug config`); `opencode mcp list` showed no servers, so not verified |
| claude.ai connector, Capy | n/a | Self-hosted public-URL route not verified end to end (both need a public HTTPS URL); see [Hosted service](#hosted-service) for the hosted OAuth route |

## Sources

Checked 2026-12-18:

- Claude Code MCP: https://code.claude.com/docs/en/mcp
- Claude custom connectors (remote MCP, API key sign-in, network requirements): https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp
- Claude Desktop local MCP servers: https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop and https://modelcontextprotocol.io/docs/develop/connect-local-servers
- Codex MCP: https://developers.openai.com/codex/mcp (redirects to learn.chatgpt.com) and https://developers.openai.com/codex/config-reference
- OpenCode MCP servers and config: https://opencode.ai/docs/mcp-servers/ and https://opencode.ai/docs/config/
- Capy MCP servers: https://docs.capy.ai/integrations/mcp
- Tailscale Serve and Funnel: https://tailscale.com/kb/1312/serve, https://tailscale.com/kb/1242/tailscale-serve, https://tailscale.com/kb/1223/funnel
- Cloudflare Tunnel (locally managed): https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/
