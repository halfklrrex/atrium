# 2026-11-28: Ophelia, P8 enable and cleanup

## What was done

- Reviewed the project state: no open PRs, `main` current, HANDOFF stale after 2026-11-26.
- monday cleanup: "Rate limiting & API docs", "Public API design" and "Privacy notice and Inbox category" moved from Building to In review (all their PRs are merged), Actionable = No.
- P8 enable (PR #349): verified public invokers, scheduler job and both `webhookDeliveries` indexes; created the missing TTL policies; flipped `API_ENABLED` and `WEBHOOKS_ENABLED`; smoke-tested after the deploy.
- HANDOFF: new "Open work (2026-11-28)" section, older sections marked superseded.

## Gotchas

- Production had no TTL policy for `mcpTokens`, `mcpAuthRequests`, `mcpClients` or `entries`, although `docs/DEPLOY.md` says they were created on 2026-11-11. Always run `gcloud firestore fields ttls list` instead of trusting the doc.
- In zsh, a `$P` variable holding several flags is not word-split; write the flags out.
- New TTL policies show CREATING for a few minutes before ACTIVE.

## Open / next

- Owner checks that need a signed-in session: token `curl` returning 200, an outgoing webhook Test ping, an incoming hook POST, the Integrations dialog on a phone in light and dark.
- GDPR G1/G2, email digests (stop before the provider), Map view (needs a spec).
- `update-visual-baselines.yml` timeout (30 minutes) is still too short; needs the `workflow` token scope or a manual edit.
