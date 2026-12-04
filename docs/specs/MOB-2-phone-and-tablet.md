# MOB-2: the phone and tablet pass

Author: Ophelia · Implementers: Sonnet 5.5 (medium effort) · Status: spec and design canvas awaiting the owner's approval, nothing built

- **Measured state:** `docs/plans/2026-12-04-mob2-current-state.md` (72 screenshots, 36 screens at 390x844 and 768x1024). M0 and M1 (`docs/plans/2026-11-09-mobile-audit.md`) already fixed overflow, dialogs, scroll lock, 16 px fields and safe areas; this pass is about usability, not overflow.
- **Design canvas (private):** https://claude.ai/artifact/EGHK2wtZiZxsfhjE4cwM7Z. Six artboards: board table with the bulk bar, the header options sheet, Timeline, the item view with a pinned composer, the tablet table, and the empty, loading and error states. Each has a Dark tweak. It shows fictional names only.

## Goals

1. After selecting a row on a phone, the bulk bar is visible (today it renders at y=1553 on an 844 px screen).
2. A board table shows the item name and its Status on one row on a phone, with one more column as a small second line.
3. Every control a thumb has to hit is at least 44 px, without changing the desktop look.
4. Timeline, Gantt and Workload leave most of the width to the chart.
5. The permanent sidebar becomes the drawer on a portrait tablet.

## Decisions (one recommendation each)

| Decision                                                | Recommendation                                                                                                                                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which second column shows under the name on a phone row | The first People column, then the first Date column, joined by " · ". The owner can change this later in the column menu (not in this pass).                               |
| Tap targets                                             | A `--tap-target: 44px` token in `theme/tokens.css`, applied with `@media (pointer: coarse)` as extra hit area (padding or a pseudo-element), so desktop pixels don't move. |
| Phone popovers (Group by, Hide, board options)          | A bottom sheet below 768 px, anchored popover above.                                                                                                                       |
| Tablet breakpoint for the drawer                        | Below 900 px wide.                                                                                                                                                         |
| Pinned composer                                         | A "Write an update…" bar at the bottom of the item view that opens the existing editor.                                                                                    |

## Chunks (each small, with its own tests, one commit; at most three agents at once)

| #   | Chunk                                                                                                                                 | Size | Depends on | Main files                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------------------- | ---- | ---------- | --------------------------------------------------------------------- |
| 1   | Bulk bar pinned to the bottom, safe-area aware                                                                                        | S    | none       | `board-table/BatchBar.tsx` and CSS                                    |
| 2   | Tap-target token and coarse-pointer hit areas                                                                                         | M    | none       | `theme/tokens.css`, board-table, AppShell, dashboard CSS              |
| 3   | Tablet drawer below 900 px                                                                                                            | S    | none       | `AppShell.tsx`, `AppShell.module.css`, `ui-store.ts`                  |
| 4   | Board table phone row (Item, Status, one meta line)                                                                                   | L    | 2          | `ItemRow.tsx`, `HeaderRow.tsx`, `GroupBlock.tsx`, CSS                 |
| 5   | Board header collapse and the options bottom sheet (also Group by, Hide)                                                              | M    | 2          | `BoardPage.tsx`, `AnchoredPopup.tsx`, board header                    |
| 6   | Timeline, Gantt and Workload phone layout                                                                                             | L    | 2, 5       | `board-timeline`, `board-gantt`, `board-workload`, `board-date-views` |
| 7   | Item view: collapsed subitems, pinned composer                                                                                        | M    | 2          | `item-view/*`, `item-card/*`                                          |
| 8   | Calendar month on a phone (dots, day list)                                                                                            | M    | 2          | `board-calendar/*`                                                    |
| 9   | Dashboard on a phone                                                                                                                  | M    | 2          | `dashboard/*`                                                         |
| 10  | Small text to 12 px minimum and the spelling fix "Text colour and highlight" to "Text color and highlight" (`DescriptionToolbar.tsx`) | S    | none       | `item-view/DescriptionToolbar.tsx`, CSS                               |

Each chunk updates its visual baselines with the "Update visual baselines" workflow, extends `tests/visual/src/mobile-screens.ts` where it adds a phone state, and keeps `mobile-known-defects.json` empty.

## Risks

- Playwright WebKit has no real Safari toolbars, keyboard, swipes or long-press, so drag and resize on a phone are not verified by tests.
- The table row change (chunk 4) is the biggest and touches hot files; it merges alone.
- A tap on a table cell opens the side panel on a phone, so inline pickers on a phone were not surveyed.

## Not verifiable without the owner

Real iPhone checks in Safari and as the installed app: bulk bar position with the toolbar collapsing, the pinned composer with the keyboard open, bottom sheets with the home indicator, and swipe feel on the table and Timeline.
