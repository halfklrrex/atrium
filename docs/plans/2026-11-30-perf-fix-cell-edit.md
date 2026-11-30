# PERF-1 fix 1: cell edit on big boards (profile and result), 2026-11-30

Follows `docs/plans/2026-11-30-perf-baseline.md`. Same machine (Apple M1, 8 GB), local emulator, production bundle unless noted. Numbers are comparable on this machine only.

## What the baseline guessed, and what the profile says

The baseline guessed that `buildGroupModels` plus the visible-id push after each snapshot caused the 912 ms (5,000 items) and 3,218 ms (8,000 items) cell edit. **The profile disproves that.**

Method: `PERF_PROFILE=1 PERF_TARGET=dev PERF_SIZES=5000 PERF_RUNS=1 pnpm test:perf` starts a Chromium CPU profile (200 us sampling) right before Enter and stops 1.5 s after the cell shows the value (the profile is written to `tests/visual/perf-results/cell-edit-<board>.cpuprofile`). The dev build is used only so function names are readable; the shape matches the production numbers.

Over the whole edit (about 2 s of busy time on a 5,000-item board):

| Where the time goes                                                                                                                                       | Time (ms)   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| Firestore SDK, after the server acknowledges the write (`onWatchStreamChange`, sorted-map inserts, `populateDocumentChangeBuffer`, IndexedDB `onsuccess`) | about 1,000 |
| Firestore SDK, local write path before the cell updates (IndexedDB reads of the listened documents, `applyDocChanges`, `syncEngineWrite`)                 | about 450   |
| React, all components together (`SummaryCell` 55, `ColumnMenu` in the header 48, `countEmptyCells` 21, rows 13, everything else small)                    | about 250   |
| `buildGroupModels`                                                                                                                                        | **1.8**     |
| `BoardTable` itself, `useItems`, the visible-id store                                                                                                     | **under 3** |

So roughly 85 percent of the edit is inside the Firestore SDK, and the group model rebuild is noise.

Control experiments (5,000 items, dev build, same harness):

| Firestore cache                       | Cell edit shown (ms) |
| ------------------------------------- | -------------------- |
| persistent, multi-tab (the app today) | 1,522 (profiler on)  |
| persistent, single-tab manager        | 1,124                |
| memory                                | 272                  |

Production bundle, memory cache, before any code change: 70 / 134 / 198 ms at 1,000 / 5,000 / 8,000 items (persistent: 56 / 912 / 3,218).

**Cause:** with `persistentLocalCache` the SDK has to re-read every document of the listened query from IndexedDB for each local write, and again when the server acknowledges it. That work grows with the number of listened documents, which is why 5 times the items cost 16 times the time. It is not in Atrium's code, and the multi-tab manager is only part of it.

## What changed

1. **`shareModelIdentity`** (`board-table/table-model.ts`, used in `BoardTable.tsx`). `buildGroupModels` made fresh arrays and fresh model objects for every group on every snapshot, so every memoised `GroupBlock`, header row and footer summary re-rendered and re-aggregated all items (including the formula column) after a one-cell edit. Now an edit changes only the model of the group that holds the item; the other groups, the shared subitem map and its per-parent lists keep their identity, and the visible-id store is only rewritten when something it shows changed. Unit tests: `share-model-identity.test.ts`.
2. **Opt-in memory cache** (`lib/firestore-cache-pref.ts`, read in `lib/firebase.ts`). `localStorage.setItem('atrium:firestore-cache', 'memory')` makes the next load of that browser use the memory cache. **Off by default; nothing changes for anyone until the owner decides.** The harness gets `PERF_CACHE=memory` to measure it and `PERF_PROFILE=1` to write the CPU profile.

## Results (production bundle, median of 3 cold opens)

| Metric                             | Baseline (PR 382) 1k / 5k / 8k | This PR, default (persistent) 1k / 5k / 8k | This PR, memory cache 1k / 5k / 8k   |
| ---------------------------------- | ------------------------------ | ------------------------------------------ | ------------------------------------ |
| Cell edit shown (ms)               | 56 / 912 / 3,218               | 46 / 909 / 3,126                           | **42 / 80 / 120**                    |
| Cell edit in the database (ms)     | 122 / 969 / 3,285              | 102 / 984 / 3,185                          | 156 / 105 / 138                      |
| Cold open: board shown (ms)        | 1,162 / 2,572 / 3,740          | 1,007 / 2,580 / 3,869                      | 1,797 / 3,047 / 3,819 (machine busy) |
| Scroll: frame p50 (ms)             | 19.5 / 19.3 / 20.3             | 19.3 / 20.3 / 20.0                         | 24.7 / 22.6 / 24.2 (machine busy)    |
| Search "garden": rows updated (ms) | 139 / 214 / 270                | 136 / 226 / 260                            | 237 / 226 / 312 (machine busy)       |

The memory-cache column was measured while other agents' test suites were running (load average 20 to 60, against about 10 for the other two columns), so only its cell edit rows are meaningful: they are measured in the page after load and are far larger than the noise. A memory-cache run before the identity change gave 70 / 134 / 198, so the identity change saves about 30 to 80 ms of React work per edit.

## Verdict

- **Target (under 100 ms at 5,000 items): reached only with the memory cache (80 ms), not with the default persistent cache (909 ms, unchanged).** The identity change is correct and worth keeping (it removes about 30 to 80 ms of React work and avoids re-rendering every group), but it cannot fix a cost that sits inside the SDK's IndexedDB layer.
- Making the memory cache the default gives up the offline write queue and the faster warm reopen (578 vs 1,162 ms at 1,000 items, 1,248 vs 2,572 ms at 5,000). That is the owner's decision, not a performance detail. Options: keep the persistent cache and accept slow edits above about 3,000 items; switch big-board users to the memory cache (the flag above could be set from a setting); or keep persistence and shrink what is listened to (paging, which is a larger change).
- The warm-reopen saving is an emulator number (every document is resent); how much persistence saves in production is not measured.

## Not verified

- Real Firestore, real network, a phone, Safari. The persistent-cache cost might differ in Safari's IndexedDB.
- `pnpm test:visual` was not run: the change does not touch markup or CSS, and no pixels should move.
- The memory-cache column was measured on a busy machine (see above).
- Whether a memory-only session behaves acceptably when offline: not exercised.
