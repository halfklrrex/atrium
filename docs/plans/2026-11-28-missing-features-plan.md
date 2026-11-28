# Missing features plan (2026-11-28)

Written by an Opus planner from the Roadmap's not-started items and the owner's priorities, checked against `main` at `5092cb2` and, for backups, against read-only `gcloud` output. Planning only: no code, no deploys, no monday edits.

Full specs written with this plan: `docs/specs/OPS5-backup-and-restore.md`, `docs/specs/CAL-1-ics-feed.md`, `docs/specs/IMPORT-1-csv-excel-and-monday.md`. The other epics have a spec skeleton below.

## Already in progress or stale (not re-planned)

- **GDPR G1 and G2** (download my data, delete my account) have a full spec, `docs/specs/GDPR-2-export-and-deletion.md`, with a 2026-11-28 addendum; nothing is built yet. Not re-planned here. Two new collections from this plan must join its lists: `calendarFeeds` and `calendarFeedIndex` (CAL-1) and `importJobs` (IMPORT-1). Each spec says so.
- **Stale Roadmap rows.** According to `HANDOFF.md`, these are live but may still show as not started on the Roadmap: the Docs editor (P7 PRs 1 to 6, merged 2026-11-17, owner signed off), Teams and profiles (merged and signed off 2026-11-17), and the MCP items (hosted connector live since 2026-11-11, batch 2 complete 2026-11-18, 88 hosted tools). The lead should set them to Done. This planner did not read the Roadmap board, so which rows exactly are stale is **not verified**.

## Design first (applies to every epic below)

Design first: every epic that adds or changes a screen gets a design canvas (an Artifact of type Design: Artifact tool, action quickstart with intent design) before the build spec is final: each theme (light, dark), each width (phone, tablet, desktop), and the empty, loading and error states; owner approves, the build follows the canvas; no helper text under controls, fix the design instead.

The canvases use Vibe (`@vibe/core`) components and Atrium tokens, match `docs/reference/monday-ui-reference.md`, are private by default and use fictional people only (Avery Quinn, `avery@example.com`). The canvas link goes in the spec and on the monday item, with Actionable = Yes for the owner's review. Backend-only epics skip it. The queue is in "Design canvas queue" below.

## How every epic is built

Plan the milestone (spec, canvas, owner decisions), build in small chunks that each carry their own tests, then a separate review pass by a different Sonnet agent before Opus reads the diff and merges. That order is repeated in each epic's PR split.

## Ranked list

| #   | Epic                                                          | Size | Owner decisions needed                                                                                          | Hot-spot files                                                                                         | Depends on                         | Main risks                                                                 | Canvas                |
| --- | ------------------------------------------------------------- | ---- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------------------- | --------------------- |
| 1   | **OPS5** backups, restore, runbook, drill                     | M    | Delete protection, PITR, soft delete 30 days, Storage copy, monthly export, drill cadence (all project changes) | none (scripts, docs, one workflow file)                                                                | none                               | A restore tool touching the live database; settings lost on a new database | no                    |
| 2   | **IMPORT-1** CSV, Excel, monday Excel export, then monday API | L    | Phase B (monday token at run time), automations on imports, people matching, limits                             | `firestore.rules`, `tests/rules`, `packages/shared`, indexes, baselines                                | OPS5 owner steps (O1, O2) first    | Wrong conversions of real data; load from thousands of items               | yes                   |
| 3   | **CAL-1** ICS subscription feeds                              | M    | Secret URL as credential, event content, done items                                                             | `firestore.rules`, `tests/rules`, `packages/shared`, indexes, `functions/.env.atrium-board`, baselines | none                               | A leaked feed URL; feed polling load                                       | yes                   |
| 4   | **MAIL-1** email notifications and digests                    | L    | **STOP:** provider, sending domain, secret, cost                                                                | `packages/shared` (prefs), `firestore.rules` (prefs keys), baselines                                   | none to start; provider to finish  | Deliverability; personal data at a new processor                           | yes                   |
| 5   | **PERF-1** big-board performance pass                         | M    | Target sizes; paging above a threshold                                                                          | maybe `firestore.indexes.json`; baselines if UI changes                                                | IMPORT-1 (real big boards to test) | Regressions in the table's memoization; no `minInstances` ever             | no (unless paging UI) |
| 6   | **A11Y-1** accessibility and keyboard shortcuts               | M    | Shortcut set; WCAG 2.1 AA as the target                                                                         | `apps/web/src/theme/tokens.css` (focus tokens), baselines                                              | none                               | Vibe components we can't change; visual baseline churn                     | yes                   |
| 7   | **MOB-2** mobile and tablet polish (M2 to M4)                 | M    | When (the owner said on 2026-11-17 the full phone pass waits until the app is more complete)                    | `tokens.css` maybe, `tests/visual/**`, baselines                                                       | IMPORT-1 and CAL-1 screens exist   | Real iPhone behavior not reproducible in CI                                | yes                   |
| 8   | **GCAL-2** Google Calendar sync and the integration framework | L    | **STOP:** Google OAuth sensitive scope, consent screen, token storage (IAM, verification)                       | `firestore.rules`, `packages/shared`, functions count                                                  | CAL-1 in use                       | Google app verification; refresh tokens are secrets                        | yes                   |

**Re-ranking against the brief (1 backups, 2 ICS, 3 import):** import moves above ICS. The owner may move real boards from monday soon, which is the largest single gain in value, and it makes backups more urgent, not less (real data arrives). ICS is smaller and touches different files, so it runs in parallel with import in wave 2; its rank only matters if there is one builder at a time. Performance moves after import because imported real boards are the right test data.

## Recommended order (waves)

- **Wave 1, now.** OPS5: the owner's one-liners O1 (delete protection), O2 (PITR) and O4 (soft delete 30 days); PRs 1 to 3 (runbook, verify and copy scripts); then the first drill. In parallel, the pure PRs with no hot spot or only `packages/shared`: IMPORT-1 PR 1 (parsers), CAL-1 PR 1 (ICS writer). The lead makes the canvases for the import wizard and the calendar feed settings and asks the owner (Actionable = Yes). The owner exports one monday board with fictional content to Excel (IMPORT-1 open question 1).
- **Wave 2.** IMPORT-1 PRs 2 to 5 and CAL-1 PRs 2 to 5. The `firestore.rules` PRs merge one at a time, in this order: GDPR's rules PR if it is open, then CAL-1 PR 2, then IMPORT-1 PR 2; each later one rebases and re-runs the checks. OPS5 PR 4 (backup check workflow) once the owner has done O5 and O6.
- **Wave 3.** PERF-1 (measure with imported boards, then fix), MAIL-1 up to the provider STOP, A11Y-1 audit and the first fixes. IMPORT-1 Phase B only after the owner's yes.
- **Wave 4.** MOB-2 (M2 to M4) when the owner says the app is complete enough, GCAL-2 only after the owner's decisions, then the lower-priority items the owner chooses.

## Safe to build unattended vs. where an agent must stop

| Safe for an agent (normal PR flow)                                                            | Stop and ask the owner (monday, Actionable = Yes)                                                                                                     |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure modules in `packages/shared` (parsers, ICS writer, digest builder, inference) with tests | Any `gcloud` change to the project: delete protection, PITR, soft delete, buckets, transfer jobs, exports, TTL policies, restore databases, IAM roles |
| Callables, routes and triggers behind a kill switch deployed `false`                          | Flipping a kill switch to `true` in production (the enable PR waits for the smoke test and the lead)                                                  |
| Rules and rules tests (merged in order with other hot-spot PRs)                               | Any secret: an email provider API key, a monday API token kept anywhere, Google OAuth client secrets, refresh-token encryption keys                   |
| Web screens **after** the owner approved the canvas                                           | Any paid provider or plan: email service, a sending domain, map tiles with a key, an LLM API, the Apple Developer Program                             |
| Docs, runbooks, specs, the `/developers` page                                                 | Legal and privacy wording beyond a factual sentence: a new processor in the privacy notice, the consent screen text Google reviews                    |
| Scripts that are dry run by default (restore, migrations), run against the emulator           | Running any script with `--apply` against production, and the restore drill                                                                           |
| Workflow files are code, but this machine's GitHub token lacks the `workflow` scope           | Pushing a workflow file: the owner runs `gh auth refresh -s workflow` or edits on GitHub                                                              |

Standing rules that apply to all of it: no `minInstances` on any function (owner decision 2026-11-16), merge through PRs with rebase, no deploys from a working copy, Vibe and tokens only, American English, fictional names in tests and fixtures.

## Design canvas queue

The lead makes these before the build specs' UI PRs are final. Every canvas shows light and dark, phone (390 px), tablet (768 px) and desktop (1440 px), and the empty, loading and error states, plus the states listed.

| Epic     | Canvas                           | Screens and states it must show                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IMPORT-1 | Import wizard and report         | Entry points (workspace "+", board menu, Home empty state); source picker; drop zone (empty, dragging over, refused file with reason, parsing a 5,000-row file); sheet picker; mapping table (guessed types, changed type, skipped column, name and group column picked, existing-board mapping); preview with converted and refused cells; progress with cancel; report (verified, mismatch, failed, undone) with the problems list and Undo; the activity row "imported N items". Phone: full-screen sheet and stacked mapping list. Phase B adds a token step (later canvas). |
| CAL-1    | Calendar feeds                   | Settings → Account → Calendar feeds card (no feeds, several feeds, a paused feed); create dialog (My work, One board with column checkboxes, include done); the "copy once" state with Subscribe and the three app links; reset confirmation; delete confirmation; the Calendar view menu entry.                                                                                                                                                                                                                                                                                 |
| MAIL-1   | Email preferences and the digest | Settings → Notifications email section (off, daily, weekly; per-kind instant emails; send time); the digest email itself in a light and a dark mail client and at phone width (an email template, not an app screen); the unsubscribe landing page (signed out); the "provider not set up yet" state the app shows until the owner finishes the setup.                                                                                                                                                                                                                           |
| A11Y-1   | Focus and shortcuts              | Focus rings on every control type (button, menu item, table cell, cell editor, tab, card, dialog close) in light, dark and black; the keyboard shortcuts dialog ("?"); skip link; the table's active cell vs. focused cell; high-contrast checks of status label text.                                                                                                                                                                                                                                                                                                           |
| MOB-2    | Phone and tablet layouts         | Board table on a phone (frozen name column, horizontal scroll), Kanban lanes swiping, Calendar month and agenda, Timeline, the item view and update composer with the keyboard open, automations builder, dashboards, Docs, Settings API tokens, the Integrations dialog, the Files gallery; tablet portrait and landscape.                                                                                                                                                                                                                                                      |
| GCAL-2   | Google Calendar connection       | Connect flow (consent explanation, connected, error, revoked by Google), per-board sync settings, conflict and sync status. Only after the owner's decisions.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| OPS5     | none                             | Backend and ops only (an in-app backup status page is out of scope).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| PERF-1   | none unless paging is chosen     | If a "Load more items" or paging state is added to the table, it needs a small canvas (loading more, all loaded).                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Epics

### 1. OPS5: backups and disaster recovery (full spec)

- **Goal:** every important copy exists, a restore has been tested, a runbook says what to run.
- **What exists today (checked with read-only `gcloud`, 2026-11-28):** a daily backup schedule on `atrium-1` with 98-day retention and 36 READY backups since 2026-10-24; PITR **disabled**; delete protection **disabled**; the files bucket (`europe-west1`, about 4 MB) has 7-day soft delete, no versioning and **no copy anywhere**; no restore has ever been run; no runbook; Auth is not in any backup. The in-app Trash keeps deleted records 30 days (`purgeTrash`).
- **Approach:** owner one-liners for protection, PITR and soft delete; a Storage Transfer Service daily copy to a backup bucket in another EU region; a monthly Firestore export; restore always into a scratch database, then a copy script or a cutover; a nightly GitHub Actions check.
- **PR split:** plan the milestone, build in small chunks with their own tests, then a separate review pass. Runbook, verify script, copy script, backup-check workflow, first drill (spec table).
- **Tests:** emulator tests of both scripts with two databases (spec).
- **Owner checks:** the settings applied, the first transfer run, the drill report.
- **Can't be verified without the owner's account:** the project changes, PITR billing, GitHub's failure email reaching the owner.
- **Open questions (defaults):** in the spec, O1 to O9.

### 2. IMPORT-1: CSV, Excel and monday.com import (full spec)

- **Goal:** move real boards in, with a report that proves nothing was lost.
- **What exists today (checked):** only export: CSV (`packages/shared/src/columns/csv.ts`) and the designed `.xlsx` (`packages/shared/src/workbook/board-workbook.ts`, zipped with `fflate`). No import code anywhere. The column-type change already converts text into any type and creates labels (`createValueConverter` in `convert.ts`). MCP `createItems` is capped at 50 per call. Item numbers come from a single global counter document (`onItemCreated`).
- **Approach:** parse in the browser without a new dependency, write through one callable in chunks with item numbers reserved in blocks, one activity entry per import, a server-side recount, Undo for 7 days. Phase B (monday API) after the owner tries Phase A on a real export.
- **PR split:** plan the milestone, build in small chunks with their own tests, then a separate review pass. Parsers, data and rules, callable, wizard, report, Phase B (spec table).
- **Tests:** parsers with fixture files including an Atrium round trip, conversion across chunks, idempotent chunks, number allocation under a parallel create, verification, no automation or webhook firing (spec).
- **Owner checks:** one real monday board via Excel export, then Undo.
- **Can't be verified without the owner's account:** the real monday export layout of the owner's boards and how the owner's real data converts; Phase B on the owner's monday plan.
- **Open questions (defaults):** in the spec, Q1 to Q8 and two open questions.

### 3. CAL-1: calendar subscription feeds (full spec)

- **Goal:** Atrium dates in Google, Apple and Outlook calendars through a private URL.
- **What exists today (checked):** date and timeline values with no stored time zone; `users/{uid}.timezone`; `dateKeys` for date columns only; server-side My Work in mcp-core; the incoming-hook pattern (secret in the path, hash index, same 404) and the `/api/**` rewrite. No ICS code.
- **Approach:** a route in the existing `api` function, a pure ICS writer in `packages/shared`, feeds read as their owner at fetch time, one callable with actions, a kill switch.
- **PR split:** plan the milestone, build in small chunks with their own tests, then a separate review pass. Writer, data and rules, route, UI, enable (spec table).
- **Tests:** golden ICS, folding, escaping, DST, the same 404 for every bad token, access loss, nothing logged (spec).
- **Owner checks:** subscribe in Google Calendar and on the iPhone; reset.
- **Can't be verified without the owner's device:** how often the calendar apps refresh, the `webcal://` flow on an iPhone.
- **Open questions (defaults):** in the spec, Q1 to Q7.

### 4. MAIL-1: email notifications and digests (skeleton; full spec next)

- **Goal:** people who don't keep Atrium open learn what needs them: an optional daily or weekly digest of their notifications and due items, and optional instant emails for chosen kinds (mentions, assignments).
- **What exists today (checked):** the notifications inbox (`users/{uid}/notifications`), per-kind switches in `users/{uid}.notificationPrefs` (`assigned`, `reply`, `mention`, `button`, `automation`, plus `push`; the rules allow exactly these keys) and web push with its own per-kind switches (PWA-2 to PWA-4). The daily `purgeOldNotifications` job. **No email code and no provider.** The app runs on `web.app` without its own domain.
- **Owner decisions (STOP before choosing):** (1) the provider (a transactional email service with an EU region and a free tier, or SMTP through a mailbox the owner controls); (2) the **sending domain**: a provider needs a domain with SPF and DKIM records, and `web.app` can't carry them, so this likely means buying a domain (cost, an owner step); (3) storing the provider key in Secret Manager (needs the `defineSecret` setup and an IAM grant); (4) the privacy notice naming the new processor. Recommended default: a provider with an EU data region and a free tier, a small domain bought by the owner, digests off by default, instant emails only for mentions and assignments, opt-in.
- **Approach (agents can build up to the STOP):** prefs schema `notificationPrefs.email = { digest: 'off' | 'daily' | 'weekly', sendHour, instant: { mention, assigned } }` (rules key list grows), a pure digest builder in `packages/shared` (notifications since the last digest, items due today and overdue from My Work), an HTML and plain-text template with tokens-derived colors, an `emailOutbox/{id}` queue (Functions only, TTL 14 days), a sender behind an `EmailTransport` interface with a fake transport for tests, signed unsubscribe links (`/unsubscribe/{token}`, public page), a kill switch `EMAIL_ENABLED` deployed `false`. The sender runs inside the existing hourly or daily schedules where possible (function count).
- **PR split:** plan the milestone, build in small chunks with their own tests, then a separate review pass. 1 prefs and rules; 2 digest builder and template; 3 outbox, fake transport and the scheduled sender; 4 Settings UI and the unsubscribe page (after the canvas); **STOP**; 5 the real transport with the owner's provider and secret; 6 enable.
- **Tests:** digest content and grouping, time zones and send hour, unsubscribe token tamper checks, no email to blocked or pending accounts, rate cap per person per day, outbox idempotency.
- **Owner checks:** a real digest in Gmail on the web and the iPhone mail app, light and dark; unsubscribe works signed out.
- **Can't be verified without the owner's account:** deliverability (spam folder or not), the domain's DNS records, the provider's dashboard.
- **Open questions:** provider, domain, default on or off (default: off), which kinds may email instantly (default: mention and assigned).
- **Full spec next:** yes, written as soon as the owner answers the provider and domain questions; the pre-STOP part could be specified now.

### 5. PERF-1: big-board performance pass (skeleton)

- **Goal:** a board of 5,000 items (and a workspace of 50 boards) opens, scrolls, filters and edits smoothly on a mid-range laptop and an iPhone, with no `minInstances` (owner decision 2026-11-16: never propose it).
- **What exists today (checked):** `useItems` keeps one listener on all active items of a board and reuses unchanged item objects so memoized rows skip rendering (the code comment claims 1,000 items smooth); the table virtualizes rows per group (`GroupBlock.tsx` uses `@tanstack/react-virtual`) and Kanban per lane (`KanbanLane.tsx`); Mirror cells read linked items once per session; functions run at 0.5 vCPU, concurrency 1 (`BUG-deploy-cpu-quota.md`), and the API function loads Firestore lazily. Not measured: board open time at 5,000 items, bundle size per route, cold-start times.
- **Approach:** measure first: a seed script for 1k, 5k and 10k-item boards in the emulator (fictional data), a Playwright performance spec that records board open, scroll, filter and cell edit timings and long tasks, a bundle report from the Vite build, and the Firestore reads per board open. Then fix what the numbers show: likely candidates are per-row derived computations, group footers recomputed on every snapshot, Mirror and formula cells, filters running on the main thread, and large route chunks. Cold starts: trim top-level imports in the functions bundle (lazy imports like `api`), never `minInstances`. Paging above a threshold only if the numbers demand it (owner decision, and then a canvas).
- **PR split:** plan the milestone, build in small chunks with their own tests, then a separate review pass. 1 seed and measurement harness plus a baseline report in `docs/plans/`; 2 to N one fix per PR, each with the before and after numbers.
- **Tests:** the performance spec as a non-blocking CI job with recorded numbers (flaky as a gate), unit tests per fix, the existing visual baselines unchanged.
- **Owner checks:** open the biggest real board on the iPhone and the laptop and say whether it feels fast.
- **Can't be verified without the owner's device:** feel on the owner's iPhone and network; real board sizes until the owner imports.
- **Open questions:** target sizes (default 5,000 items per board), paging (default: no, unless measured need).

### 6. A11Y-1: accessibility and keyboard shortcuts (skeleton)

- **Goal:** WCAG 2.1 AA on the main flows and a documented, discoverable set of keyboard shortcuts.
- **What exists today (checked):** the board table has arrow-key navigation of the active cell (`board-table/table-keyboard.ts`, `moveActiveCell`, `isTypingTarget`); about 60 non-test web files handle key events and about 220 use `aria-` attributes; Vibe components bring their own focus handling. **No automated accessibility check** (no axe in any `package.json`), no shortcut list, no "?" dialog. Not checked: color contrast of white text on light status labels, screen-reader semantics of the table.
- **Approach:** an axe-core run in the Playwright visual project over the screens of `tests/visual` (light and dark), with a known-issues list that may only shrink (like `mobile-known-defects.json`); a manual keyboard pass per screen; fixes in batches by kind (names on icon buttons, focus rings from tokens, focus return after dialogs, table semantics, label text contrast); a shortcuts map (open search, new item, next and previous item in the item view, open the item card, close panels) and a "?" dialog, matched to monday's shortcuts where they exist. Add the dependency only after `pnpm licenses:check` passes (axe-core is MPL-2.0; check it is accepted as a dev dependency).
- **PR split:** plan the milestone, build in small chunks with their own tests, then a separate review pass. 1 axe harness and the known-issues list; 2 to N fixes by kind; then shortcuts and the dialog (after the canvas).
- **Tests:** axe on every visual screen, keyboard e2e for each shortcut, focus-return tests for dialogs.
- **Owner checks:** VoiceOver on the iPhone and the Mac on the board and item view (only the owner has the devices); the shortcuts feel right.
- **Can't be verified without the owner's device:** VoiceOver and real screen-reader use, iOS keyboard behavior.
- **Open questions:** WCAG level (default AA), shortcut set (default: monday's where they exist), whether to use the `design:accessibility-review` skill on the canvas first (default yes).

### 7. MOB-2: mobile and tablet polish (skeleton)

- **Goal:** the M2 to M4 steps of `docs/plans/2026-11-09-mobile-audit.md`: real phone layouts for board views, the item view and editors, then automations, dashboards, admin and forms, plus every screen added since (Docs, Teams, Settings API tokens and calendar feeds, the Integrations dialog, the Files gallery, the import wizard).
- **What exists today (checked):** M0 and M1 are done: the WebKit audit harness (`tests/visual/src/mobile-audit.spec.ts`, `mobile-screens.ts`) and all 61 listed defects fixed on 2026-11-09 (scroll lock, safe areas, phone dialogs, 16 px fields on touch screens). The owner said on 2026-11-17 that the full phone pass waits until the app is more complete.
- **Approach:** add the missing screens to the audit, then per area a canvas and a fix PR. Tablet gets its own checks at 768 and 1024 wide, portrait and landscape.
- **PR split:** plan the milestone, build in small chunks with their own tests, then a separate review pass. 1 audit extension; then one PR per area (board views, item view and editors, automations and dashboards, the rest).
- **Tests:** the audit's known-defects list empty again after each PR; mobile baselines updated through the workflow.
- **Owner checks:** each area on the real iPhone, in Safari and as the installed app.
- **Can't be verified without the owner's device:** Safari's collapsing toolbars, the on-screen keyboard, rubber-band scrolling, the installed app (WebKit on Linux is not iOS Safari, per the audit's caveats).
- **Open questions:** start date (default: after IMPORT-1 and CAL-1 UI land).

### 8. GCAL-2: Google Calendar two-way sync and the integration framework (skeleton)

- **Goal:** items with dates appear as events in a chosen Google calendar, and moving the event moves the date in Atrium.
- **What exists today (checked):** sign-in with Google only for identity; no Google API scopes; P8 webhooks and the Firestore queue plus Cloud Scheduler delivery pattern (`deliverWebhooks`); no integration framework.
- **Owner decisions (STOP):** the Calendar scope is a sensitive scope: the OAuth consent screen must list it, and Google's verification applies (or the app stays in testing with a list of up to 100 test users, which fits a family app; recommended default); refresh tokens must be stored encrypted (Secret Manager or a KMS key, both IAM steps); push notifications from Google need a public HTTPS endpoint (the `api` function can host it; whether domain verification is still required is **not verified**).
- **Approach:** CAL-1 first. Then one-way push (Atrium to a dedicated "Atrium" Google calendar) as step 1, two-way as step 2 with conflict rules (last write wins with a visible log). A small integration framework only when a second integration is approved: `users/{uid}/integrations/{id}` (provider, scopes, status, cursor), a connector interface (authorize, sync, map, revoke), the queue-and-sweep worker, and per-integration kill switches.
- **PR split:** plan the milestone, build in small chunks with their own tests, then a separate review pass; split after the owner's decisions.
- **Can't be verified without the owner's account:** the consent screen, Google's verification, the sync on the owner's real calendar.
- **Full spec next:** only after CAL-1 is in use and the owner decides on the scope.

## Lower priority (one paragraph each, with a recommendation)

- **GitHub integration: drop as a native feature, document a recipe.** A GitHub Action or webhook can already create items through an incoming hook or the API with a personal token (P8). One section on `/developers` ("Create an item from a GitHub issue") covers the family-scale need without OAuth apps or secrets.
- **Gmail and Drive: defer.** Both need sensitive or restricted Google scopes (Gmail's are restricted and need a security assessment for production use), the same token storage questions as GCAL-2, and the Drive picker. Files can already be uploaded. Revisit after GCAL-2 if the integration framework exists.
- **Apple Shortcuts and Reminders: build as documentation (S).** Shortcuts can call the API with a personal token and post to incoming hooks today; Reminders has no server API, so a Shortcut is the only bridge. Ship two or three ready-made Shortcut recipes on `/developers`. Calendar is covered by CAL-1.
- **Slack and Discord: defer, then small.** Outgoing webhooks send Atrium's JSON, which Slack and Discord incoming webhooks don't accept as is. A "payload format: Slack / Discord" option on outgoing webhooks (a message text built from the event) is a small PR when someone asks; no app, no OAuth.
- **Sign in with Apple: drop unless needed.** It needs the paid Apple Developer Program, a key that must be rotated (a secret) and an email relay setup. Every current user signs in with Google. Revisit only if a family member can't use Google.
- **Map view: build after import (M), with an owner decision on tiles.** The Location column exists (`packages/shared/src/columns/location.ts`, web cell `apps/web/src/columns/location.tsx`); HANDOFF lists the Map view as "needs a spec". A map needs a tile source: OpenStreetMap's public tiles have a usage policy unsuited to apps, so either a provider with a free tier and a key (a secret and a processor) or self-hosted vector tiles. Needs a canvas. Recommend: spec after IMPORT-1, owner picks the tile source.
- **Doc column: build later (S to M).** Workspace docs exist (P7). A column linking an item to a doc (or creating one from the item) reuses the doc access model. Needs a canvas. Good filler once waves 1 and 2 are done.
- **In-app AI features: defer.** They need a paid LLM API key (a secret and a processor in the privacy notice). The hosted MCP connector already gives Claude full access to boards with the person's own account, which covers most of the use. Revisit if the owner wants AI inside the app itself.
- **Aggregation service: defer until PERF-1 shows a need.** Dashboards read live from up to 50 boards (`docs/architecture.md` 5.6). Precomputed aggregates (a Functions-maintained summary document per board) only pay off if PERF-1 measures slow dashboards on real data.

## Decisions for the owner (summary, with recommended defaults)

1. OPS5: delete protection on, PITR on, soft delete 30 days, a Storage Transfer copy to another EU region, a monthly export, no Auth export in v1, a quarterly drill by the lead after asking. **Default: yes to each.**
2. IMPORT-1: Phase A first and Phase B (monday API, token pasted per import and never stored) after trying A. **Default: yes.** Imports don't fire automations or webhooks. **Default: yes.** Limits 5,000 rows, 100 columns, 10 MB. Undo for 7 days.
3. CAL-1: a secret URL per feed; events carry item name, board, group, status and a link only; done items off by default; 10 feeds per person; times in the person's zone. **Default: yes to each.**
4. MAIL-1: provider and sending domain (likely a domain purchase), Secret Manager for the key. **No default chosen: the owner decides; agents stop before it.**
5. PERF-1: target 5,000 items per board; paging only if measured. A11Y-1: WCAG 2.1 AA; monday's shortcuts. MOB-2: start after IMPORT-1 and CAL-1 UIs.
6. GCAL-2: wait for CAL-1 use; keep the Google app in testing mode with test users if it goes ahead.
7. Lower priority: drop GitHub (recipe instead), defer Gmail and Drive, Shortcuts as docs, defer Slack and Discord, drop Sign in with Apple, Map view after import with a tile decision, Doc column later, defer in-app AI and the aggregation service.

## Not verified by this planner

- Which Roadmap rows are stale (the monday board was not read).
- Whether a deleted Firestore database id can be reused at once for a restore, the exact role for listing backups from GitHub Actions, and PITR pricing on this database (OPS5 PR 1 checks the docs).
- monday's Excel export layout (from memory of the format; IMPORT-1 asks for a fictional sample).
- Whether Google Calendar push notifications still need domain verification (GCAL-2).
- Real performance numbers (PERF-1 measures first).
