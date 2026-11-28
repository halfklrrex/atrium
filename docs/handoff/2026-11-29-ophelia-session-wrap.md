# 2026-11-28 and 2026-11-29: Ophelia, session wrap

## What was done

- P8 switched on (#349) after checking invokers, scheduler job and indexes; created the missing TTL policies (`mcpTokens`, `mcpAuthRequests`, `mcpClients`, `entries`, `apiTokenIndex`, `apiUsage`, `apiIdempotency`, `webhookDeliveries`).
- monday cleanup and owner test steps posted on every pending item; stale Roadmap rows fixed.
- The owner's app-playbook integrated into `AGENTS.md`, `CLAUDE.md` and HANDOFF (#352).
- GDPR: spec addendum (#351, #355), PR 2 shared schemas, deny-all rules, indexes and seal tests (#353), PR 3 `exportMyData` and the Settings button (#357); PR 4 deletion engine open as #359.
- Missing-features plan and specs for OPS5, CAL-1 and IMPORT-1 (#354); design canvases for the import wizard and the calendar feeds.
- CI sped up (#360): parallel jobs, docs-only changes skip CI and deploy; "Fast merges" rules in `AGENTS.md`.

## Gotchas

- CI and deploy run on GitHub, not the owner's Mac. Docs-only PRs now merge without waiting.
- `gh pr checks --watch` right after a push can say "no checks reported": wait a few seconds and retry.
- A deploy that adds a function takes longer (up to about 17 minutes); verify the public invoker afterward with `gcloud run services get-iam-policy <lowercased-function-name> --region=europe-west1`.
- Field overrides in `firestore.indexes.json` rebuild for a few minutes after a deploy; wait for READY before merging code that queries them.
- Never write absolute machine paths into the repo (public). The classifier blocks it.
- Canvases are Artifacts of type Design; the type's rules say write one file, publish it, then the next, and don't render or verify unless asked.
- zsh doesn't word-split a variable holding several flags; write them out.

## Open / next

See HANDOFF "CURRENT STATE" (start here, pending on the owner, pending on the agents).
