# Security Policy

## Supported versions

Security fixes are made on the latest `main` and included in the next release. The hosted reference deployment at [https://whatsapp.reeyan.md](https://whatsapp.reeyan.md) tracks `main`.

## Reporting a vulnerability

**Do not open a public issue for a security vulnerability.** Report it privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability** ([github.com/reeyank/whatsapp-mcp/security/advisories/new](https://github.com/reeyank/whatsapp-mcp/security/advisories/new)).

Never include live tokens, `.env` contents, QR codes, phone numbers, real chat contents or media, other users' data, OAuth secrets, or database dumps in a report. Use test accounts, test data, or the fake transport (`WHATSAPP_MCP_TRANSPORT=fake` or `HOSTED_TRANSPORT=fake`) where possible.

Helpful details:

- Summary, impact, and affected component (standalone server, hosted app, dashboard API, auth/OAuth, encryption/retention, Docker setup, or docs).
- Steps to reproduce against a local instance or the hosted service using a test account, plus version/commit.
- Suggested fix or mitigation, if you have one.

We will acknowledge reports on a best-effort basis and coordinate a fix and disclosure timeline with you. Please keep the finding private until a fix is released or we agree on disclosure.

## Scope

In scope:

- The hosted service at [https://whatsapp.reeyan.md](https://whatsapp.reeyan.md): account auth, OAuth 2.1/consent/scopes, tenant isolation, `/mcp`, dashboard API, headers/origin/host checks, media fetching, encryption/retention, and deployment defaults.
- The self-hosted code in this repository: auth, MCP tools, store/encryption/migration, SSRF protections, default Docker/Compose and Node configuration, and setup scripts.

Testing rules:

- Use only your own account and test data. Do not access other users' data or send messages to real contacts; use the fake transport or a test account with minimal test data, and stop once you confirm a finding.
- Do not run denial-of-service, spam, bulk messaging, or resource-exhaustion tests. Do not test against infrastructure outside the service.
- No social engineering or physical attacks.

Out of scope:

- The known risks of Baileys as an unofficial WhatsApp Web client, including account restriction or bans from WhatsApp. See the README and limitations docs.
- Attacks that require a compromised device, a compromised host, or the `HOSTED_DATA_ENCRYPTION_KEY` / `WHATSAPP_MCP_DATA_ENCRYPTION_KEY` master key. The running process decrypts data in memory to answer tool calls; see the security model below.
- Automated scanner output without a demonstrated impact, missing best-practice headers with no exploit path, and rate limits that work as designed.
- Findings in third-party dependencies without a reproduction in this application (report those upstream, and let us know if an upgrade is needed).

## Security model

- **Encryption at rest:** both paths share `src/security/` envelope encryption. Each hosted user (or the single self-hosted dataset) has a random data-encryption key wrapped with AES-256-GCM under the environment master key in `key.json`. Message-store content and Baileys credentials are ciphertext; search uses keyed HMAC token hashes/blind indexes. Missing or invalid keys fail startup; a wrong key, tampered data, or missing `key.json` fails closed. Back up the master key separately from the data volume.
- **Not end-to-end from clients:** the server must decrypt and index messages to answer tool calls. A compromised running process, or someone holding the master key plus the volume/backups, can read the data. Hosted never persists downloaded media; self-hosted `media/` files are plaintext. No independent security audit or penetration test has been completed.
- **Hosted accounts and clients:** account auth is email/password only, with no GitHub/Google social sign-in. OAuth 2.1 (authorization code + PKCE, CIMD with DCR fallback) issues resource-bound JWT access tokens (15-minute default TTL) and rotating refresh tokens. Scopes are `whatsapp:read` and `whatsapp:send`; sending is off by default. Revoking a client removes its consent and refresh tokens, but already-issued access tokens can last until the TTL expires. There is no admin scope (`whatsapp_start_pairing` and `whatsapp_logout` work with `whatsapp:read`), no MFA, and no admin/support console.
- **Self-hosted:** one static bearer token (`WHATSAPP_MCP_TOKEN`) controls the linked account. The server binds `127.0.0.1` by default; remote access should use a tunnel plus `WHATSAPP_MCP_ALLOWED_HOSTS`. `WHATSAPP_MCP_READ_ONLY=true` hides send tools.
- **Retention:** both paths default to 30 days and 10,000 stored messages per user/dataset, with cleanup at startup, periodic sweeps, and after writes. Hosted unlink/account deletion wipes the user's directory; self-hosted logout deletes `auth/` but keeps stored messages until retention or manual deletion.
- **Unofficial protocol:** Baileys is not affiliated with or endorsed by WhatsApp or Meta. Bulk or automated sending increases account-restriction risk.

Details: [README security section](README.md#security-privacy-and-retention), [docs/hosting.md](docs/hosting.md#encryption-at-rest-retention-and-migration), and [docs/hosted-architecture.md](docs/hosted-architecture.md#tenancy-and-safety).
