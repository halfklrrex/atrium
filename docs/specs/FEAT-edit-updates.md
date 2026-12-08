# FEAT: edit your own updates and replies

Author: Ophelia (Opus 5.5) · Roadmap: "Feature: edit your own updates and replies" (Bugs group) · Branch `claude/edit-updates` · Status: **design preview waiting for the owner; not built**

Owner-approved exception to the feature freeze (2026-12-08).

## Owner decisions (2026-12-08)

1. Only the **author** can edit a post in the app (board owners can delete others' posts as today, but not edit them, even though the rules would allow it).
2. People newly @mentioned during an edit are **not notified** in v1.

## What

- A pencil button ("Edit update" / "Edit reply") next to the existing Delete button, on the author's own posts only (`authorId === uid` and not an automation actor).
- Pressing it swaps the post's body for the same rich-text composer (`UpdateComposer`) filled with the current `contentDoc` (or the plain `content` for old posts without one), with **Save** (primary) and **Cancel** (tertiary). Escape cancels; Mod+Enter saves.
- Save is disabled while the text is empty or unchanged. While saving, the Save button shows its loading state and the editor is read-only. On success the post shows the new text and an **"Edited"** label after the time (tooltip: the edit time). On failure the editor stays open with the text kept and an inline error ("Could not save. Check your connection and try again."), no helper text under the controls.
- One post in edit mode at a time per feed; opening another asks nothing and closes the first only when it has no changes (otherwise the first stays open).
- Attachments stay as they are (not editable here). Inline images can be removed or added in the editor like in a new post; a removed image's file stays in `descriptionImages` (as today when a post is deleted).
- Mentions: chips can be typed while editing, but the stored `mentions` list is left unchanged (the rules refuse changing it) and nobody is notified.

## Data and rules

- Write: `updateDoc(ref, { content, contentDoc, updatedAt: serverTimestamp() })` on the update or reply. The rules already allow exactly this for the author (`changed.hasOnly(['content', 'contentDoc', 'likes', 'updatedAt'])`, both content fields together, `updatedAt == request.time`). **No rules change.**
- "Edited" = `updatedAt` later than `createdAt` (likes do not touch `updatedAt`; the MCP `edited` flag already uses this).
- `onUpdateCreated` and `onReplyCreated` are create-only triggers, so an edit sends no notification and no activity entry (accepted for v1).

## Files

- `apps/web/src/data/updates.ts`: `editUpdate` and `editReply` (field writes only).
- `apps/web/src/components/item-card/UpdateComposer.tsx`: an `initialDoc` prop, `submitLabel`, an `onCancel`, and an edit mode without the "Write an update" placeholder chrome.
- `apps/web/src/components/item-card/UpdatesFeed.tsx`, `UpdateReplies.tsx`: the pencil, the edit state and the "Edited" label (with their CSS modules, tokens only).
- Tests next to each.

## Risks

- The composer is shared by the new-update box, replies and the pinned phone bar: the edit mode must not change their behavior (regression tests).
- An edit racing a delete by a board owner: the write fails with not-found; show the error, then the post disappears from the live list.
- A long post in edit mode on a phone with the keyboard open: keep Save visible (the pinned composer work from MOB-2 applies).
- Old posts without `contentDoc`: the editor builds a doc from the plain text; mention spans become plain text (accepted).

## Test plan

- Vitest: the pencil shows only on your own posts (not on others', not for board owners on others' posts, not on automation posts); edit, change, Save writes `content`, `contentDoc` and `updatedAt` only; Cancel and Escape restore the view; empty and unchanged disable Save; a failed save keeps the text and shows the error; "Edited" appears only when `updatedAt > createdAt`; replies behave the same.
- Rules tests (already present, extend if missing): the author may edit content; another editor may not; `mentions` cannot change.
- Run the new tests 10 times. Visual baselines for the edit state, light and dark.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:rules`, `pnpm build`.

## Not verifiable without the owner

Editing on the owner's real phone (keyboard, pinned bar) and whether the "Edited" label placement reads well next to monday's.

## Design

The shared design canvas for this item and "collapse the Subitems list" is linked on both monday items (private artifact).
