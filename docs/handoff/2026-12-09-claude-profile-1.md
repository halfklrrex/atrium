# 2026-12-09 Claude: PROFILE-1 (display name and profile picture), FRIENDS-1 spec

## Done

- Specs `PROFILE-1-display-name-and-picture.md` and `FRIENDS-1-befriend-people.md` (#433), design canvas for both (private artifact, light and dark, phone, tablet, desktop, saving, error, empty and loading states). The owner approved the canvas and every default on 2026-12-09.
- PROFILE-1 built in five chunks and live (#434): shared schemas, `updateMyIdentity` callable, public `avatar` function behind a Hosting rewrite, editable Settings card, Site Admin edit of the AI account, then a read-only security review and a fixer pass.
- Pictures live at `avatars/{uid}/{photoVersion}.webp` (Storage rules stay deny-all). Member docs, posts, MCP posts, presence (through the members store), export, deletion and the privacy notice follow the chosen identity.

## Next

- Owner checks (Roadmap item, In review): phone and desktop run-through; decide whether the phone Settings index shows the card read-only.
- If the nightly `visual` run flags the Settings card, run "Update visual baselines" on `main`'s branch workflow.
- FRIENDS-1 chunks 1 to 5; the security review is mandatory.

## Gotchas

- Hosting header `regex` is RE2: no lookahead. The catch-all no-cache rule excludes `/avatar/` with an explicit alternation; `scripts/avatar-hosting.test.mjs` pins it.
- Presence rules force Google name and photo; the UI resolves from the members store instead.
- Accepted lows: three Storage calls per avatar request; valid WebP can carry extra chunks; stale AI name on a later admin-list page; admin inbox messages use the Google name; local builds load avatars from production.
- A stale process held ports for `ATRIUM_PORT_OFFSET=10`; tests ran with 40.
