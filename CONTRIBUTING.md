# Contributing

Thanks for considering a contribution to WhatsApp MCP. Bug reports, documentation fixes, and focused pull requests are welcome.

## Prerequisites

- Node.js 24 or newer and pnpm 9 (`corepack enable` picks up the pinned `pnpm@9.15.9`).
- Docker with Compose v2.24+ if you want to test the container path (optional for most changes).

## Setup and checks

```bash
git clone https://github.com/reeyank/whatsapp-mcp.git
cd whatsapp-mcp
pnpm install --frozen-lockfile
pnpm verify                 # root: typecheck + tests + build
pnpm hosted:verify          # hosted: builds root, then hosted typecheck + tests + build
```

- `pnpm test` runs the lean vitest suite; `pnpm dev` runs the standalone server from source; `pnpm start` runs the built server; `pnpm pair` links a server to WhatsApp.
- For hosted development, see [docs/hosted-architecture.md#development](docs/hosted-architecture.md#development) (`cd hosted`, copy `.env.example` to `.env`, set `APP_URL=http://localhost:3000`, `DATABASE_URL`, `HOSTED_TRANSPORT=fake`, and `HOSTED_DATA_ENCRYPTION_KEY`).
- CI runs both root and hosted verification on Node 24 via [.github/workflows/ci.yml](.github/workflows/ci.yml).

## Project layout

| Path | Role |
| --- | --- |
| `src/` | Standalone self-hosted server, CLI, Baileys/fake transports, store, MCP tools, and the shared `src/security/` envelope encryption, retention, and migration code used by both paths |
| `hosted/` | Multi-tenant hosted package: Better Auth accounts + OAuth 2.1, Postgres, per-user sessions, dashboard API, Next.js landing/docs/auth/consent/dashboard UI |
| `scripts/` | Pairing helper (`pair.mjs`) and environment generator (`init-env.mjs`) |
| `docs/` | Hosting, clients, architecture, tool contract, and hosted architecture/deployment runbooks |
| `test/`, `hosted/test/` | Vitest suites using the fake transport / mocked socket and in-process PGlite; no network or real WhatsApp |

## Guidelines

- Keep changes focused and match the surrounding style. Prefer fixing root causes over adding complexity or dependencies.
- **Never commit secrets or private data:** `.env`, tokens, keys, Baileys `auth/` state, QR codes, session data, phone numbers, message databases, media from real chats, or backup archives. Use placeholders in `.env.example` and `hosted/.env.example`. Never include real user data in issues, pull requests, or screenshots.
- **Automated tests never contact WhatsApp or send real messages.** Use the fake transport or a mocked Baileys socket. Live pairing and sends are manual steps only.
- **Keep tests lean:** add basic, focused tests for changed behavior; avoid exhaustive permutations, duplicate fixtures, and bloated new test suites. Preserve existing tests unless replacing them with leaner equivalents.
- **Keep the two paths aligned:** when changing shared store, encryption, retention, or tool semantics, update both self-hosted and hosted behavior and docs. Hosted account auth is email/password + OAuth MCP only; do not add GitHub/Google social sign-in.
- **Keep docs and configuration truthful:** update the README, `docs/`, env examples, and Compose/runbook files when behavior or configuration changes. Do not include unbacked product claims or stale local-deployment details.
- Do not touch live deployments or include deployment secrets, and never use a real phone number or live account in automated validation.
- Open a pull request using the repository template with what changed, how you verified it, and any manual steps. Branch from `main`; do not push directly to `main`.

## Reporting security issues

Do not open a public issue for a vulnerability. Follow [SECURITY.md](SECURITY.md) to report it privately.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
