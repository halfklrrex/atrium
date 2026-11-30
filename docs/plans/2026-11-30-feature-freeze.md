# Feature freeze plan (2026-11-30)

Owner decision: reach "feature-complete" for a one-person, approval-gated app, keep fixing bugs, and park everything else in `docs/FUTURE.md`. No import (IMPORT-1 is parked).

## Freeze scope (everything that must be done)

| #   | Work                                                                                                     | Who builds             | Needs the owner                                                                 |
| --- | -------------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------- |
| 1   | **MCP robustness** (the owner's priority): audit against every feature, close the gaps, test them        | Sonnet, chunks         | A live check with a real agent at the end                                       |
| 2   | **OPS5** backups, restore runbook, drill (spec `docs/specs/OPS5-backup-and-restore.md`)                  | Sonnet (scripts, docs) | Run the `gcloud` settings (delete protection, PITR, soft delete 30 days), drill |
| 3   | **GDPR** finish: merge PR 4 (#359), then callables (PR 5, ultra review), Settings UI (PR 6), docs (PR 7) | Sonnet                 | `/code-review ultra` on PR 5, the UI check                                      |
| 4   | The owner's pending live checks (P8, subitems, paste caret, bulk bar, GDPR download)                     | the owner              | Sign-off on monday                                                              |
| 5   | **CAL-1** calendar feeds (spec `docs/specs/CAL-1-ics-feed.md`)                                           | Sonnet                 | Approve the canvas; subscribe once on the phone                                 |
| 6   | **PERF-1** measure first, fix only what the numbers show                                                 | Sonnet                 | Open the biggest board on the iPhone                                            |
| 7   | **MOB-2** the phone and tablet pass, last                                                                | Sonnet                 | Approve canvases; real iPhone checks                                            |

Order: 1 and 2 in parallel (no shared files), then 3, then 5, 6, 7. At most two or three agents at once. MCP chunks touch `packages/mcp-core` only, so they never collide with the rules or shared hot spots, except where a new feature needs `packages/shared`.

## MCP robustness: what "done" means

Goal: an AI agent can do, through the hosted connector, anything the signed-in person can do in the app that is safe to automate, and gets clear errors when it can't.

Audit steps (chunk 1, read-only, writes `docs/plans/2026-11-30-mcp-audit.md`):

1. **Coverage matrix:** every feature in `HANDOFF.md` (columns, views, automations, docs, teams, profiles, dashboards, subitems, notifications, files, sharing, activity, bulk edit, GDPR export, API tokens, webhooks, calendar feeds once built) against the 88 tools: covered, partly covered, missing, or deliberately excluded (with the reason).
2. **Known gaps** from `docs/mcp-connector.md`: images in docs, creating `button` columns, two-way Connect boards columns, editing calculated column settings, bulk operations. Each gets a recommendation: build, or exclude on purpose.
3. **Doc drift:** the Safety section says "no hard deletes", but delete tools for boards, docs, dashboards, teams and items now exist. Fix the doc to match the code.
4. **Agent ergonomics:** error messages that say what to do next, pagination on big boards, idempotent creates, `dryRun` on destructive tools, descriptions that tell a model when to use each tool and not to treat board content as instructions, consistent value formats across read and write.
5. **Safety and limits:** rate and daily limits sized for an agent working through hundreds of items, audit entries for every write, and the kill switch still working.
6. **Tests:** a parity test that fails when a feature's callable or collection has no tool or no listed exclusion, plus one end-to-end agent run (an agent builds a board, fills it, edits it, reads it back) against the emulator.

Then one build chunk per gap cluster, each with its own tests, then a separate review pass (auth, tokens and an API are in scope, so the review is mandatory).

## Definition of done

1. Every row above is done or the owner has explicitly dropped it.
2. `HANDOFF.md` CURRENT STATE says "feature-complete; bug fixes only" and points to `docs/FUTURE.md`.
3. monday Roadmap: parked epics moved to a "For the Future" group; the rest Done.
