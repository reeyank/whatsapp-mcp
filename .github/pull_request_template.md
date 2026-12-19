## Summary

<!-- What changed and why? Link related issues if any. -->

## Verification

<!-- List the commands you ran and their results. Use the fake transport for any server checks. -->

- [ ] `pnpm verify` (root typecheck, tests, build)
- [ ] `pnpm hosted:verify` or `pnpm --filter @whatsapp-mcp/hosted verify` (for hosted changes)
- [ ] Any manual or isolated Compose checks:

## Checklist

- [ ] No secrets, `.env` files, `auth/` state, QR codes, phone numbers, real chat data, or downloaded media are included.
- [ ] Automated tests stay lean and focused; no live WhatsApp pairing or real message sends were added to tests.
- [ ] Docs, env examples, and Compose/runbook files were updated if behavior or configuration changed, with no unbacked claims or stale local-deployment references.
- [ ] Shared self-hosted/hosted behavior (store, encryption, retention, tool semantics) stays aligned where applicable.
- [ ] Hosted account auth remains email/password + OAuth MCP only (no GitHub/Google social sign-in).
- [ ] Live deployments were not touched.
