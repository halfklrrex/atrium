# PERF-1 baseline: big-board performance, measured 2026-11-30

Part of PERF-1 PR 1 (measure only, no fixes). Plan: `docs/plans/2026-11-28-missing-features-plan.md` section 5.

## How to run it

```bash
pnpm test:perf                       # emulators + production bundle + 1,000 / 5,000 / 8,000-item boards
PERF_SIZES=1000 PERF_RUNS=1 pnpm test:perf   # quick smoke
PERF_TARGET=dev pnpm test:perf       # the Vite dev server instead of the production bundle
pnpm perf:seed                       # dry-run of the seed (add --apply against a running emulator)
pnpm perf:bundle                     # bundle report of apps/web/dist/perf (or dist)
```

Needs Java (the emulators) and a free port block (`ATRIUM_PORT_OFFSET`). The run writes JSON and a Markdown table to `tests/visual/perf-results/` (gitignored). It is never part of CI or `pnpm test:visual`: it has its own config (`tests/visual/playwright.perf.config.ts`, files `*.perf.ts`). A manually dispatched workflow is not added yet (follow-up; it needs the Java setup of the visual workflow).

What it does: `scripts/perf/seed-big-board.mjs` writes fictional boards (`perfBoard1000`, `5000`, `8000`, `10000`) into the emulator only (the guard refuses any non-loopback host, in dry-run too; tested). Each board has 9 columns (2 status, people, date, numbers, dropdown, text, checkbox, formula), 5 groups, every tenth item with 2 subitems, and a Kanban and a Calendar view. `serve-build.mjs` builds the app against the emulators into `apps/web/dist/perf` and serves it with `vite preview`. The spec opens each board cold (new browser profile) three times, then reloads it warm, scrolls the whole table, searches, edits a cell, and switches to Kanban and Calendar, with a long-task observer in the page and Chromium's own counters (script, layout, heap, DOM nodes) through DevTools.

## Machine and conditions (read before comparing numbers)

- Apple M1, 8 cores, 8 GB, macOS, Chromium 156 headless, 1440x900, one worker, median of 3 cold opens.
- **Firestore is the local emulator**, so network latency and server time are near zero. Real opens add network time and, on a phone, a slower CPU. Treat the numbers as the client-side floor, comparable run to run on the same machine only.
- Emulator Functions triggers are switched off during the run (otherwise seeding fires the item triggers for every document, about a second each).
- Firestore reads are counted as `documentChange` entries in the Listen stream (the emulator has no read counter). This is what a cold open is billed for; it is not a billing statement.

## Results

| Metric                                   | 1,000 items | 5,000 items | 8,000 items |
| ---------------------------------------- | ----------- | ----------- | ----------- |
| Documents on the board (with subitems)   | 1,203       | 6,003       | 9,603       |
| Cold open: board shown (ms)              | 1,162       | 2,572       | 3,740       |
| Cold open: long tasks (count)            | 3           | 12          | 15          |
| Cold open: long task time (ms)           | 242         | 1,522       | 2,519       |
| Cold open: longest task (ms)             | 104         | 294         | 472         |
| Cold open: script time (ms)              | 543         | 1,316       | 1,980       |
| Cold open: layout + style time (ms)      | 51          | 47          | 49          |
| Firestore documents received on open     | 1,238       | 6,040       | 9,642       |
| Firestore data received on open (KB)     | 2,072       | 10,071      | 16,080      |
| DOM nodes after open                     | 6,691       | 6,718       | 6,706       |
| JS heap after open (MB)                  | 29.5        | 42.5        | 52.4        |
| Warm reopen: board shown (ms)            | 580         | 1,213       | 1,720       |
| Warm reopen: documents received          | 1,238       | 6,039       | 9,641       |
| Scroll whole table: frame p50 / p95 (ms) | 19.5 / 28.1 | 19.3 / 25.4 | 20.3 / 26.8 |
| Scroll: slow frames / long task time     | 1 / 0       | 2 / 0       | 4 / 0       |
| Search "garden": rows updated (ms)       | 139         | 214         | 270         |
| Search cleared: rows updated (ms)        | 159         | 156         | 219         |
| Cell edit: shown in the cell (ms)        | 56          | 912         | 3,218       |
| Cell edit: visible in the database (ms)  | 122         | 969         | 3,285       |
| Switch to Kanban: cards drawn (ms)       | 391         | 3,240       | 6,341       |
| Switch to Kanban: long task time (ms)    | 0           | 818         | 1,561       |
| Switch to Calendar: items drawn (ms)     | 347         | 6,836       | 14,912      |
| Switch to Calendar: long task time (ms)  | 0           | 1,451       | 2,759       |
| JS heap at the end of the session (MB)   | 22.9        | 55.8        | 78.6        |

The "board shown" time equals "first rows" in every run: rows appear only when the whole snapshot has arrived, so there is no progressive rendering to measure.

### Bundle (production build, gzip)

Total 1,228 KB gzip (JS 1,169 KB, CSS 60 KB); **1,064 KB gzip loaded up front** by `index.html`. Biggest chunks: `index` (the whole app) 550 KB, `firebase` 186 KB, `dist` (Vibe and its dependencies) 99 KB, CSS 53 KB, `jsx-runtime` (React) 41 KB, `editor-images` 39 KB. Lazy chunks are only the editor (`editor-extensions` 57 KB, `emoji-data` 72 KB), the item view and a few small ones. `apps/web/src/App.tsx` has no `lazy` route, so Admin, Developers, Docs, Dashboards, Automations and the rest all ship in the first load.

## What could not be measured

- **A 10,000-item board does not load in the emulator.** The Firestore emulator aborts the Listen stream when more than 10,000 messages queue up ("too many pending messagings in the back channel (10001)" in `firestore-debug.log`); the SDK retries forever and the board shows "No items". 8,000 items (9,603 documents) is the largest that works, hence the 8,000 column. Whether production behaves differently with a 12,000-document listener is **not verified**. The seed still writes `perfBoard10000` (`PERF_SIZES=10000`) so this can be re-checked.
- **Real network, real Firestore, phones.** Not measured: opening over a real connection, the iPhone, Safari, throttled CPU.
- **Warm reopen read savings.** After a reload the SDK's persistent cache is used, yet the emulator resent every document (reads 1,238 = cold). Production uses resume tokens and may send far fewer. The faster warm open (580 vs 1,162 ms) is real but the read count is not representative.
- **Mirror cells and board-to-board links.** Not in the seed (they need linked boards); formula column included.
- **Cold starts of Functions.** Not in scope of this harness.
- **The Advanced Filter popover.** "Filter" is measured through the board search box (text match over all columns); the rule-based filter and Group by are not.
- Run-to-run noise was small here (the earlier 1,000-item runs gave 1,028 to 1,279 ms cold open), but only one machine and one session were measured.

## Bottlenecks the numbers support

1. **Everything past the first screen scales worse than linearly with the item count.** Cold open grows about linearly (0.3 to 0.5 ms per item, mostly script time; layout stays flat at about 50 ms because rows are virtualized). A cell edit goes from 56 ms (1,000) to 912 ms (5,000) to 3,218 ms (8,000): 5 times the items cost 16 times, 8 times cost 57 times. Kanban (391, 3,240, 6,341 ms) and Calendar (347, 6,836, 14,912 ms) behave the same way. Scrolling and search stay fine at every size (frames about 20 ms, search under 300 ms). So virtualization works; the cost is in what runs on every items snapshot or view change.
2. **A single cell edit re-runs work over all items.** Evidence: the edit time tracks the item count while the DOM stays at about 6,700 nodes. Code read, not profiled yet: after each snapshot `BoardTable` rebuilds `buildGroupModels` over every item (`apps/web/src/components/board-table/BoardTable.tsx`, `useMemo` on `items`) and pushes all visible ids to `useItemViewStore`; `useItems` also creates a new array each snapshot. Which of these dominates is **a guess until profiled**.
3. **Kanban and Calendar render without a cap.** Kanban virtualizes a lane only after 100 cards; the Calendar probably draws every dated item of the shown month (not counted in this run; the seed spreads due dates over 120 days), which would fit its 15 s.
4. **Bundle: one 550 KB gzip chunk plus Firebase.** 1.06 MB gzip is downloaded before the first screen, on every route. On a phone this likely dominates cold start; it is not visible in these numbers (local server, no throttling).
5. **Reads: a cold open reads every item once** (about 1 document per item, 6,000 for a 5,000-item board). A paged or lazy load would cut that, but only matters for billing at family scale if boards are opened very often; production read savings from the cache are unmeasured.

## Ranked fix candidates (one fix per PR)

| #   | Fix                                                                                                                                                                                        | Expected impact                                                                                        | Confidence                                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| 1   | Profile the cell edit (Chromium CPU profile) and make a single-item change cheap: update only the changed row in the group model instead of rebuilding all groups and the visible-id store | Edit from 912 ms to under 100 ms at 5,000 items; likely also helps drag and bulk edits                 | High that it is the biggest win, medium on the cause                                           |
| 2   | Calendar: only build entries for the visible range and cap the entries per day cell ("+N more")                                                                                            | 15 s to well under 1 s at 8,000 items                                                                  | High                                                                                           |
| 3   | Kanban: build cards lazily per lane (virtualize lanes from a lower threshold, memoize card models)                                                                                         | 6.3 s to about 1 s at 8,000 items                                                                      | Medium                                                                                         |
| 4   | Route-level code splitting (`React.lazy` for Admin, Developers, Docs, Dashboards, Automations, Integrations) and loading Firebase modules per feature                                      | Up-front JS from about 1,064 KB gzip to roughly half; better phone cold start                          | High on size, impact on speed unmeasured (needs throttled run)                                 |
| 5   | Cold open: build group models once per snapshot off the critical path (`useDeferredValue` or chunked), keep object identity for unchanged items                                            | Cold open long task time (1.5 s at 5,000) down by a third to half                                      | Medium                                                                                         |
| 6   | Reads: investigate resume-token behavior in production with the real project, then decide on paging above a threshold                                                                      | Possibly fewer billed reads on reopen; paging only if the 10,000-document listener fails in production | Low until measured on production (owner decision and a canvas if a "Load more" state is added) |

Out of scope and not proposed: `minInstances` (owner decision), moving the formula or summaries to the server, an aggregation service (no measured need: dashboards were not part of this baseline).

## Open questions for the owner

- Is 5,000 items per board still the target? The table is fine to 8,000 for scroll and search; edits and the other views are not.
- Re-run on the owner's real device and network after fix 1 and 2 (the plan's "owner checks").
