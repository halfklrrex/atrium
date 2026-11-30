# 2026-11-30: scope freeze, MCP robustness, OPS5, GDPR build, CAL-1, PERF-1

What was done (all merged to `main`, see HANDOFF CURRENT STATE for the live picture):

- Scope freeze and `docs/FUTURE.md` (parked epics); monday group "For the Future".
- MCP: audit (#365), bulk tools and reads (#367), safety, limits and kill switch (#368), `requestId` idempotency (#370), parity test (#371, #372), untrusted-content sentence (#373). Live verification of the new tools still needs the owner to reconnect the connector.
- OPS5: runbook and scripts (#363, #364, #366). The owner ran O1 to O3. O5 and O6 wait for the owner's go.
- GDPR: deletion engine (#359, #369, #375), callables (#374), dialogs (#378). All off. The privacy sentence and the flip wait for the owner and the last ultrareview.
- CAL-1: writer (#376), data (#380), callable and route (#381), UI (#386). All off.
- PERF-1: harness (#382), fix 1 (#384). The slow edit on big boards is the Firestore persistent cache.

Gotchas for the next agent:

- Merge one PR at a time and wait until `gh pr checks` lists every job as passed. An empty list means CI has not started.
- Rebase-merge needs linear history: a PR with a merge commit cannot merge. Force-push is blocked, so redo it on a `-2` branch with cherry-picks.
- The baselines workflow's push does not trigger CI: push an empty commit afterwards.
- A new Cloud Functions export needs an exclusion in `packages/mcp-core/src/feature-coverage.json`.
- Playwright selectors: scope menus to `getByRole('main')` when the sidebar repeats a name; hover then click with a delay on Vibe menu items.
- Java for emulators is at `/opt/homebrew/opt/openjdk@21`; each `pnpm test:perf` run can leave an orphan Firestore emulator process.
