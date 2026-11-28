# CAL-1: calendar subscription feeds (ICS)

Author: Ophelia (Opus 5.5) · Implementers: Sonnet 5.5 (medium effort) · Plan: `docs/plans/2026-11-28-missing-features-plan.md` (rank 3) · Roadmap: the "Google Calendar / calendar sync" integration item (the lead links it) · Status: spec, nothing built

## Goal

A person can see their Atrium dates in the calendar app they already use (Google Calendar, Apple Calendar on iPhone and Mac, Outlook) by subscribing to a private URL. Read-only, one way: Atrium to the calendar. Two kinds of feed:

- **My work:** every active item assigned to me (directly or through one of my teams) that has a date or a timeline, across every board I can read. The same set as the My Work page.
- **One board:** every active item of one board that has a value in the chosen date or timeline columns.

Two-way Google Calendar sync is a later epic (`GCAL-2` in the plan); this feed is the cheap 80 percent and needs no Google OAuth scope, no secret and no paid service.

## Owner decisions needed (recommended defaults)

| #   | Question                                      | Recommended default                                                                                                                                                                                                 |
| --- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Is a secret URL acceptable as the credential? | **Yes.** Calendar apps can't send headers or sign in, so every product does it this way (monday too). Anyone with the URL can read that feed until it is reset, so the dialog says so in one line and offers Reset. |
| Q2  | What goes into an event?                      | **Item name, board name, group, status label, a link to the item.** No people names, emails, descriptions or updates.                                                                                               |
| Q3  | Items in a "done" status                      | **Left out by default**, with a switch per feed to include them.                                                                                                                                                    |
| Q4  | Feeds per person                              | **At most 10.**                                                                                                                                                                                                     |
| Q5  | Where the feeds are managed                   | **Settings → Account → Calendar feeds** (next to API tokens) for both kinds, plus **Subscribe to calendar** in the board's Calendar view menu, which opens the same create dialog with the board filled in.         |
| Q6  | Time zone for items with a time               | **The person's time zone from Settings** (`users/{uid}.timezone`), the same zone My Work uses for "today".                                                                                                          |
| Q7  | Feed URLs never expire                        | **Yes**, until reset or deleted; a feed unused for 180 days is switched off automatically (it shows "Paused, open to resume").                                                                                      |

## Technical decisions

- **D1. Served by the existing `api` function**, as `GET /api/calendar/{feedId}.{secret}.ics`, mounted before bearer authentication exactly like incoming hooks (`functions/src/api/hooks.ts`). No new HTTPS function, no Hosting change (`/api/**` is already rewritten to `api`), so the deploy CPU peak doesn't grow.
- **D2. The secret is stored as a hash only.** `calendarFeedIndex/{sha256(feedId.secret)}` maps to `{ uid, feedId }` (Functions only), like `incomingHookIndex`. The URL is shown once when created or reset. The settings card shows the feed's name, kind, prefix and last fetch, never the URL again.
- **D3. The feed acts as its owner at fetch time.** Each request builds the `@atrium/mcp-core` service as the feed's uid (the API's `createService` path) and reads through it, so board access, private boards, removed members and blocked accounts are enforced on every fetch. A board the person lost access to disappears from the feed on the next refresh. No item data is copied anywhere.
- **D4. The ICS writer is a pure module in `packages/shared`** (`calendar/ics.ts`), RFC 5545: CRLF line ends, lines folded at 75 octets, text escaped (`\\`, `\;`, `\,`, `\n`), `PRODID:-//Atrium//Calendar feed//EN`, `VERSION:2.0`, `CALSCALE:GREGORIAN`, `METHOD:PUBLISH`, `X-WR-CALNAME`, `REFRESH-INTERVAL;VALUE=DURATION:PT1H` and `X-PUBLISHED-TTL:PT1H`. No dependency.
- **D5. Event shapes.** One `VEVENT` per (item, column) pair: `UID:<itemId>-<columnId>@atrium-workboards.web.app` (stable, so edits update the same event). A `date` value without time is an all-day event (`DTSTART;VALUE=DATE`, `DTEND` the next day). A `date` with time becomes a 30-minute event in UTC (`...Z`), converted from the wall clock in the person's time zone with the existing `wallClockToUtc` in `packages/shared/src/automation-schedule.ts` (exported for this). A `timeline` value is an all-day event from `from` to `to` plus one day. `SUMMARY` is the item name (in a My work feed, `Item name · Board name`). `DESCRIPTION` holds the group and status label. `URL` is the item's canonical link. `DTSTAMP` and `LAST-MODIFIED` come from the item's `updatedAt`. `STATUS:CANCELLED` is never used; removed items simply disappear.
- **D6. Limits.** At most 1,000 events per feed (nearest dates first: from 60 days ago to 18 months ahead; older and later items are left out). The person's own feed requests are limited to 60 a minute and 2,000 a day per feed, with `429` and `Retry-After`. Responses are `text/calendar; charset=utf-8`, `Cache-Control: private, max-age=300`. An unknown, reset, deleted or paused feed, or a blocked account, answers the same `404` (no oracle).
- **D7. Kill switch** `CALENDAR_FEEDS_ENABLED` in `functions/.env.atrium-board` (added to `ALLOWED_KEYS` in `scripts/functions-env.test.mjs`), deployed `false`, flipped in its own PR after the smoke test. `false` makes the route answer `503` and the callables refuse.
- **D8. One callable with actions**, `manageCalendarFeed({ action: 'create' | 'reset' | 'update' | 'delete', ... })`, to keep the function count down (`docs/specs/BUG-deploy-cpu-quota.md`). Approved accounts only (`actorFromRequest`).

## Facts checked in code (main at `5092cb2`)

- Date values are `{ date: 'YYYY-MM-DD', time?: 'HH:MM:SS' }` and timeline values `{ from, to }` (`packages/shared/src/columns/date.ts`, `timeline.ts`). The web shows dates as local wall-clock dates (`apps/web/src/columns/format.ts`), with no stored time zone.
- `dateKeys` (`"<columnId>:<date>"`, date columns only, timelines not indexed) is maintained on items by `onItemPeopleAssigned` (`functions/src/lib/item-index.ts`) and queried per board with `array-contains` (`functions/src/lib/admin-scheduler.ts`). The feed does **not** rely on it, because timelines aren't indexed; it reads the board's active items through the service.
- My Work on the server is `service.myWork()` in `packages/mcp-core/src/service/mywork.mjs`: it lists readable boards (capped by `MY_WORK_BOARD_CAP`), queries `assigneeUids` and `assigneeTeamIds` per board, drops inactive items and re-checks the hint against current columns, and reads the person's `timezone` from `users/{uid}`. The feed reuses it (adding a `withDates: true` option that returns every date and timeline cell instead of one `dateColumn`).
- The incoming-hook pattern to copy: `functions/src/api/hooks.ts` (route, 404 on anything wrong, per-hook limits, never logging the path), `functions/src/webhooks/incoming.ts` (`hashIncomingHookToken`, URL helpers), `packages/shared/src/incoming-hooks.ts` (constants and schemas).
- `users/{uid}.timezone` exists (`packages/shared/src/schemas/user.ts`, max 64 characters).
- The Calendar view lives in `apps/web/src/components/board-calendar/`; Settings → Account is `apps/web/src/pages/settings/AccountTab.tsx` with `ApiTokensCard.tsx` as the card to mirror.

## Data (database `atrium-1`; schemas in `packages/shared/src/calendar-feeds.ts`)

```
users/{uid}/calendarFeeds/{feedId}
  name            string 1..60
  kind            'my_work' | 'board'
  boardId         string | null           // kind 'board'
  workspaceId     string | null           // kind 'board' (for display); 'my_work' may restrict to one workspace, else null
  columnIds       string[] | null         // kind 'board': date/timeline columns to include, null = all of them
  includeDone     boolean                 // default false
  prefix          string (first 6 chars of the secret, for display)
  createdAt, updatedAt
  lastFetchedAt   timestamp | null        // written at most once an hour
  pausedAt        timestamp | null        // set by the purge job after 180 days without a fetch

calendarFeedIndex/{sha256hex}             // Functions only
  uid, feedId, createdAt
```

The secret is 32 random bytes in base64url (43 characters), like `INCOMING_HOOK_SECRET_LENGTH`. `feedId` is a 20-character random id.

## Rules (`firestore.rules`)

```
match /users/{userId}/calendarFeeds/{feedId} {
  allow read: if signedIn() && uid() == userId;
  allow write: if false;          // manageCalendarFeed only
}
match /calendarFeedIndex/{hash} {
  allow read, write: if false;
}
```

No index needed: the card lists the person's own subcollection, and the server reads the index by id.

**GDPR-2:** add both collections to the G1 export (name, kind, board, created, last fetched; never the secret or the hash) and to the G2 deletion list (delete the index rows by `uid` first, in the lock step, so the feeds stop at once). Tell the GDPR implementer through the spec's addendum; this spec doesn't change GDPR code.

## Behavior

- **Create** (`action: 'create'`, `{ name, kind, boardId?, workspaceId?, columnIds?, includeDone }`): checks the person can read the board (kind `board`) and that each `columnId` is a `date` or `timeline` column on it; at most 10 feeds; writes the feed and the index row in one transaction; returns `{ feedId, url, webcalUrl }` once (`webcal://` is the same URL with the scheme swapped, for one-click subscribe on Apple devices).
- **Reset** (`'reset'`, `{ feedId }`): new secret, old index row deleted, new one written, `pausedAt` cleared; returns the new URLs once.
- **Update** (`'update'`): name, `columnIds`, `includeDone`, and resume a paused feed. Never changes kind or board.
- **Delete** (`'delete'`): removes the feed and its index row.
- **Fetch:** hash, index row, feed (not paused), account approved (the same check the API's verifier does), then build events: kind `board` reads the board with `loadBoard(boardId, 'read')` and its active items; kind `my_work` calls `myWork({ withDates: true })`. Status labels marked `isDone` are dropped unless `includeDone`. Writes `lastFetchedAt` when it is over an hour old.
- **Pause:** `purgeOldNotifications` (daily) also sets `pausedAt` on feeds with `lastFetchedAt` (or `createdAt`) older than 180 days, so no new function is needed. It needs a collection-group query on `calendarFeeds` by `lastFetchedAt`: add a `fieldOverrides` entry (collection-group ascending, keeping the collection-scope defaults).
- **Audit:** create, reset, delete and refused fetches go to `system/apiAudit/entries` (feed id, uid, status; never the token or the path).

## Web

- **Settings → Account → Calendar feeds** card: list (name, kind, board, "Last updated by your calendar 2 hours ago" or "Not used yet", Paused), **New feed**, and per row Reset, Edit and Delete with confirmation.
- **Create dialog:** kind (My work / One board), board picker (kind board), columns (checkboxes of the board's date and timeline columns, all on), include done items, name (prefilled). After create: the URL in a read-only field with Copy, a **Subscribe** button (the `webcal://` link) and three short links "Google Calendar", "Apple Calendar", "Outlook" opening the provider's add-by-URL page or instructions on `/developers#calendar`.
- **Calendar view menu:** "Subscribe to calendar" opens the dialog with kind board and this board.
- Vibe components and tokens only; light, dark and phone. Needs the design canvas before PR 4 is final (see the plan's "Design canvas queue").

## PR split

Order: plan the milestone (this spec plus the canvas), build in small chunks with their own tests, then a separate review pass by a different Sonnet agent before Opus reads the diff.

| PR  | Content                                                                                                                                                                                      | Branch                   | Hot spots                                                    | Review                | Depends on      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------ | --------------------- | --------------- |
| 1   | `packages/shared/src/calendar/ics.ts` and `calendar/events.ts` (items plus columns to events, done filter, window and cap); export `wallClockToUtc`; unit tests. Pure, no Firebase.          | `claude/cal1-ics-writer` | `packages/shared`                                            | Sonnet reviewer, Opus | none            |
| 2   | Schemas `calendar-feeds.ts`, rules, rules tests, the `manageCalendarFeed` callable and its tests, the index override, GDPR addendum note.                                                    | `claude/cal1-feeds-data` | `firestore.rules`, `tests/rules`, `packages/shared`, indexes | Sonnet reviewer, Opus | PR 1            |
| 3   | The `/api/calendar/:token` route in `api`, limits, audit, `myWork({ withDates })` in mcp-core, the pause in the daily purge, kill switch deployed `false`; route tests with the fake client. | `claude/cal1-feed-route` | `functions/.env.atrium-board`                                | Sonnet reviewer, Opus | PR 2            |
| 4   | The Settings card, create dialog and Calendar view menu entry; web wrappers in `callables.ts`; visual baselines through the workflow; `/developers#calendar` section.                        | `claude/cal1-feeds-ui`   | baselines                                                    | Sonnet reviewer, Opus | PR 2, canvas OK |
| 5   | Enable: `CALENDAR_FEEDS_ENABLED=true` after the smoke test; `docs/DEPLOY.md` section; privacy notice sentence (feeds, what they contain, reset).                                             | `claude/cal1-enable`     | `functions/.env.atrium-board`                                | Opus                  | PRs 3, 4 live   |

PRs 1 and 2 can run in parallel with other epics; PR 2 merges in order with any other PR that touches `firestore.rules` (GDPR, IMPORT-1).

## Tests that must exist

- **ICS writer:** a golden file for a small calendar; line folding at exactly 75 octets with multi-byte characters (emoji in an item name); escaping of `,`, `;`, `\` and new lines; CRLF everywhere; all-day `DTEND` is the next day; a timeline from Dec 31 to Jan 1 crosses the year correctly; a time in `Europe/Paris` on the DST change day converts to the right UTC instant; an output parsed by a small RFC 5545 reader in the test round-trips (no new dependency: a 30-line parser in the test).
- **Events:** done items excluded and included by the switch; derived and unknown column types ignored; invalid cell values skipped; the 1,000 cap keeps the nearest dates; the window edges.
- **Callable:** create refuses a non-date column, a board the person can't read, an 11th feed, a pending or blocked account; reset invalidates the old URL; delete removes the index row; update can't change kind.
- **Route:** an unknown token, a reset token, a deleted feed, a paused feed and a blocked owner each give the same `404`; a board the owner lost access to gives an empty calendar (kind my_work) or `404` (kind board); a private board of someone else never appears; `503` when the flag is off; `429` after the minute limit; nothing logged contains the token (assert on the logger mock).
- **Rules:** `calendarFeeds` self-read only, no client write; `calendarFeedIndex` denied for everyone.
- **Web:** the card lists, creates (URL shown once, copy works), resets and deletes; the dialog prefilled from the Calendar view.

## Owner checks

- Subscribe to a My work feed in Google Calendar on the web and in Apple Calendar on the iPhone; an item with a date, one with a time and one with a timeline show on the right days and times; edit a date in Atrium and see it move after the calendar's next refresh (Google can take several hours; Apple follows the refresh interval).
- Reset the feed and see the old subscription stop updating.
- The settings card and dialog in light, dark and on the phone.

## What can't be verified without the owner's real device or account

How often Google Calendar and Apple Calendar really refresh a subscribed feed (Google decides on its own, often 8 to 24 hours), the `webcal://` one-click flow on an iPhone, and how Outlook shows all-day timelines. Agents test the file format, not the apps.

## Out of scope

Two-way sync, writing events into a Google calendar (GCAL-2), per-event reminders (`VALARM`), subitems as separate events (subitems are included only if assigned to the person in My work, as on the page), dashboards and workload as feeds, a feed shared with people outside Atrium by design.

## Risks

- **A leaked URL exposes item names and dates** of that feed. Mitigated by Reset, the short content (D5), the 180-day pause and the audit entries.
- **Load:** a calendar app polls each feed every few minutes to hours; a My work feed reads every readable board. At family scale this is a few hundred reads per fetch; the `max-age=300` cache and per-feed limits cap it. Watch Firestore reads for a week after enabling.
- **Time zones:** wall-clock times without a stored zone are interpreted in the feed owner's zone; a family member in another zone sees the owner's interpretation only in a board feed they create themselves (each person's feed uses their own zone).

## Acceptance checks

- All tests above pass; `pnpm lint`, `typecheck`, `test`, `test:rules` and `build` are green.
- With the flag on in production: a feed URL returns a valid calendar (checked with an online validator by the lead, using a scratch board with fictional items only, and the feed is reset afterwards), the owner's checks above pass, and the audit shows no token.
