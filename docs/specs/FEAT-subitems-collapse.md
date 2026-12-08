# FEAT: collapse the Subitems list on the item page

Author: Ophelia (Opus 5.5) · Roadmap: "Feature: collapse the Subitems list on the item page" (Bugs group) · Branch `claude/subitems-collapse` · Status: **design preview waiting for the owner; not built**

Owner-approved exception to the feature freeze (2026-12-08).

## Owner decisions (2026-12-08)

1. The list **starts collapsed** at every width (phone, tablet, desktop).
2. The person's choice (open or closed) is **remembered on the device** and applies to every item page.
3. The collapsed row shows the **done count**, as the phone row does today.

## What

Today the phone shows the Subitems section as one row ("3 subitems", "1 done", a chevron) and tablet and desktop show a plain heading "Subitems (3)" with the list always open. Make the heading a show/hide toggle at every width, reusing the phone row's pattern:

- Collapsed: chevron right, "Subitems (3)" on tablet and desktop ("3 subitems" on a phone, unchanged), then the done count ("1 done") in secondary text. Nothing else.
- Expanded: chevron down, the same label, then today's list and "+ Add subitem".
- No subitems: the row says "No subitems" with no count; expanding shows only "+ Add subitem" (editors) or nothing more (viewers).
- The whole row is one button with `aria-expanded` and `aria-controls` pointing at the list. Enter and Space toggle it.
- A deep link to the Subitems section (`defaultExpanded`, used by the phone "Back to parent" and the Subitems shortcut) still opens it, without changing the remembered choice.
- After "+ Add subitem" from a collapsed state (not possible: the add row lives inside the list), nothing else changes.

## Files

- `apps/web/src/components/item-view/ItemSubitems.tsx`: one toggle for every width; the remembered state; the tablet and desktop label.
- `apps/web/src/components/item-view/ItemSubitems.module.css` (or the existing item-view stylesheet): the row at tablet and desktop sizes, tokens only, hover with `--primary-background-hover-color`, the chevron rotation by `transform` with `prefers-reduced-motion` respected.
- `apps/web/src/components/item-view/phone-item.ts`: label helpers, if the desktop label needs one.
- A small `useLocalPreference('atrium:subitems-expanded', false)` helper if none exists (check `apps/web/src/lib/` first; reuse one if it does). The stored value is a boolean; a missing or broken value means collapsed.

No data model, rules, Functions or MCP change.

## Risks

- **Visual baselines move**: every item-view screenshot that shows subitems on tablet or desktop changes (the list is now hidden). Regenerate with the "Update visual baselines" workflow and review the diffs.
- Existing tests that expect the list to be visible on desktop will fail; open the section first in those tests.
- `localStorage` can throw (Safari private mode, quota): wrap reads and writes and fall back to collapsed.
- Two item pages open in two tabs: the second tab picks up the new choice on its next mount only (no `storage` event sync; acceptable).

## Test plan

- Vitest: collapsed by default at phone, tablet and desktop widths; toggling shows and hides the list; the choice persists across a remount (mocked `localStorage`); a broken stored value reads as collapsed; `defaultExpanded` opens it without writing the preference; "No subitems" with no done count; `aria-expanded` follows the state; the done count matches `subitemSummary`.
- Run the new tests 10 times.
- Visual: baselines for item view (light, dark) at the three widths, collapsed and expanded.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`.

## Not verifiable without the owner

How the remembered choice feels on the owner's real iPhone and iPad (Safari storage), and whether "starts collapsed" is right once used every day.

## Design

The shared design canvas for this item and "edit your own updates and replies" is linked on both monday items (private artifact).
