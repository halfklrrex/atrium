# For the future (parked features)

Owner decision, 2026-11-30: Atrium is a one-person, approval-gated app, so it is treated as feature-complete once the "Freeze scope" in `docs/plans/2026-11-30-feature-freeze.md` is done. These items are parked, not dropped. Nothing here is built unless the owner asks. Bugs are always fixed.

Full details for each item: `docs/plans/2026-11-28-missing-features-plan.md`.

| Parked item                                 | Why it waits                                                                                    | Spec or plan                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------- |
| IMPORT-1 CSV, Excel and monday import       | The owner doesn't need it now. Fully specified, nothing built.                                  | `docs/specs/IMPORT-1-csv-excel-and-monday.md` |
| MAIL-1 email notifications and digests      | Needs a paid provider, a sending domain and a secret. Push notifications cover it.              | Missing-features plan, epic 4                 |
| GCAL-2 Google Calendar two-way sync         | Needs a Google sensitive scope and encrypted token storage.                                     | Missing-features plan, epic 8                 |
| A11Y-1 accessibility and keyboard shortcuts | No other users. Worth doing if the owner wants shortcuts.                                       | Missing-features plan, epic 6                 |
| Map view                                    | Needs a tile source decision (a key and a processor).                                           | Missing-features plan, lower priority         |
| Doc column                                  | Nice filler: link an item to a workspace doc.                                                   | Missing-features plan, lower priority         |
| Slack and Discord payload format            | Small option on outgoing webhooks, only if asked.                                               | Missing-features plan, lower priority         |
| GitHub, Apple Shortcuts and Reminders       | Recipes on `/developers` instead of code.                                                       | Missing-features plan, lower priority         |
| Gmail and Drive integrations                | Restricted Google scopes and a security assessment.                                             | Missing-features plan, lower priority         |
| Sign in with Apple                          | Needs the paid Apple Developer Program and a rotating key. Everyone uses Google.                | Missing-features plan, lower priority         |
| In-app AI features                          | Needs a paid LLM key. The MCP connector already gives Claude full access.                       | Missing-features plan, lower priority         |
| Aggregation service for dashboards          | Only if PERF-1 measures slow dashboards.                                                        | Missing-features plan, lower priority         |
| MCP: images in docs, button columns, etc.   | See "Not yet possible" in `docs/mcp-connector.md`; the freeze plan decides which ones to close. | `docs/mcp-connector.md`                       |
