# PROFILE-1: change your display name and profile picture

Author: Ada (Claude) · Roadmap: "Feature request: change your display name and profile picture in the app" (Bugs group) · Branch `claude/profile-identity` · Status: **spec and design canvas waiting for the owner; not built**

Owner-approved exception to the feature freeze (2026-12-08, confirmed 2026-12-09).

## What

In Settings, the Identity card becomes editable:

- **Display name:** 1 to 60 characters, trimmed, no line breaks. **Reset to Google name** removes the override.
- **Profile picture:** upload a JPEG, PNG or WebP (up to 5 MB in, shrunk in the browser to 256 x 256 WebP, about 20 KB out). **Remove picture** goes back to the Google picture.
- Both show everywhere a person shows: members, People cells, updates, mentions, presence, notifications, activity, the profile card.
- The AI account's name and picture are changed the same way, by a Site Admin from the Accounts tab (today it shows "AI Agent Use").

## Data

- `users/{uid}`: new fields `displayNameOverride: string | null` and `photoVersion: number | null` (null means "use Google"). **Clients never write them** (rules unchanged: the `affectedKeys` list stays as it is); only the callable does. This matches `displayNameOverride`, which the data export already reserves (always `null` today).
- Picture bytes: Cloud Storage `avatars/{uid}/{photoVersion}.webp`, one object per version (Storage rules stay deny-all).
- **Stable public URL:** member docs and `photoURL` fields need a URL that doesn't expire, and signed URLs do. New Hosting rewrite `/avatar/{uid}` to a small `avatar` HTTP function that streams the object with `Cache-Control: public, max-age=31536000, immutable`, so the stored `photoURL` is `https://atrium-workboards.web.app/avatar/{uid}?v={photoVersion}` (the `v` bumps on every change, so caches never go stale). It serves only a 256 px WebP, nothing else.
- Member docs (`workspaces/{id}/members/{uid}`) carry `displayName` and `photoURL` copies today, filled from the Google token by `syncMemberProfiles` at sign-in. Change: `actorProfile` takes the override first, then Google. The new callable runs the same sync immediately (limit 20 workspaces, as today), so a rename shows up without signing in again. Names stored in old updates, replies, activity and notifications are not rewritten; instead the web app resolves the name and picture live from the workspace members store by the author's or actor's uid (`useResolvePerson`), and falls back to the stored copy only for people who are no longer in the store. A name change is therefore retroactive in history (owner decision, 2026-12-12).
- Notification docs outside the active workspace's store would keep a stale name, so `updateMyIdentity` also rewrites the sender copies on notifications the person sent (`syncNotifications`: collection group `notifications` by `actorId`, only `actorName` and `actorPhotoURL`, 400 per page and batch, at most 5000 docs, best effort like the friend sync). The one-off `scripts/ops/sync-notification-actors.mjs` (dry run by default, `--yes` to write) backfills renames made before this shipped.

## Callables (europe-west1, approved accounts only, App Check as the others)

- `updateMyIdentity({ displayName?: string | null, picture?: { dataBase64 } | null })`:
  - validates with zod (`packages/shared`), the name length, and for a picture: base64 decodes to at most 64 KB, magic bytes are WebP, dimensions 256 x 256 (parsed from the header; no image library on the server);
  - writes `users/{uid}` fields, uploads `avatars/{uid}/{photoVersion}.webp` first, then commits `photoVersion` in Firestore, then deletes older objects (best effort) and runs `syncMemberProfiles`;
  - rate limit: 10 changes per hour per user.
- `updateAiIdentity` is not a new callable: the same one with `targetUid`, allowed only for a Site Admin and only when the target is the AI account.
- Why the browser shrinks the picture: no server image library, small payload, and the result is predictable. The server still refuses anything that isn't a 256 x 256 WebP, so a hand-made request can't store something else.

## Rules and security

- No Firestore or Storage rules loosened. Rules tests: a client can't write `displayNameOverride` or `photoVersion` (extend `tests/rules`).
- The name is plain text everywhere it renders (React escapes it); check the places that build HTML or CSV (export, ICS feed, email text) still treat it as data.
- Impersonation: a name may equal another member's name. Accepted for a family-and-friends app; the member list always shows the email next to the name.
- Privacy notice (`privacy-content.ts`) gets a line: the name and picture you set are shown to people you share workspaces with, and stored until you remove them; data export fills `displayNameOverride` and the picture; removing the picture and account deletion delete everything under `avatars/{uid}/` (add to the deletion job and its test).

## Chunks

| #   | Chunk                                                                                                                            | Size | Depends on         | Deploy |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ---- | ------------------ | ------ |
| 1   | Shared schemas and `actorProfile` override, sync uses it; tests                                                                  | S    |                    | no     |
| 2   | `avatar` function, Hosting rewrite, `updateMyIdentity` callable, deletion and export changes; tests                              | M    | 1                  | yes    |
| 3   | Settings Identity card UI: name field, picture upload with crop-to-square and shrink, reset and remove, loading and error states | M    | 2, design approved | no     |
| 4   | Site Admin edit of the AI account's identity (Accounts tab)                                                                      | S    | 2, 3               | no     |
| 5   | Security review (read-only), fixer pass, visual baselines, docs, privacy notice                                                  | S    | 1 to 4             | no     |

Each chunk ends in one commit with only its own files; new tests run 10 times.

## Recommendations (owner decisions, defaults chosen)

1. **Name limit 60, picture 256 px WebP, 5 MB upload ceiling:** recommended.
2. **Crop:** a simple square center crop with a zoom slider; no free-form editor.
3. **History keeps old names:** recommended (matches monday).
4. **Google picture changes later:** shown again only after "Remove picture".

## Risks

- A cached old photo on a device: solved by the `?v=` version.
- Member docs sync at most 20 workspaces; a person in more than 20 keeps the old name in the rest until the next sign-in (same limit as today).
- The `avatar` function is public by design (an avatar is shown to other members, who need no extra sign-in for an `<img>`); the URL contains only the uid, which members already see. Security review must confirm nothing else is served.

## Test plan

Vitest (schema, override order, sync, UI states), emulator tests for the callable, rules tests, 10x flake runs for new tests, visual baselines in light and dark, `pnpm lint`, `typecheck`, `test`, `test:rules`, `build`.

## Not verifiable without the owner

Picking a photo from an iPhone camera roll (HEIC conversion by Safari), how the crop feels on a phone, and a rename appearing on a second signed-in device.
