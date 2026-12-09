# FRIENDS-1: befriend people to invite them to boards

Author: Ada (Claude) · Roadmap: "Feature request: befriend people to invite them to boards more easily" (Bugs group) · Branch `claude/friends` · Status: **spec waiting for the owner; build starts after PROFILE-1 ships**

Owner-approved exception to the feature freeze (2026-12-08). Touches who can see whom, so it needs a separate read-only security review before merge.

## What

- A person can **add a friend by email**. The other person gets a request (bell notification plus a Friends card in Settings) and **accepts or declines**. Nothing is shared until they accept (owner recommendation).
- **Friends list** in Settings, with Remove.
- In the invite and share dialogs (Members, Share board), a **Friends section** lists friends who are not yet in that workspace or board; one click invites them with the normal invite flow (same roles, same approval rules). Typing an email still works.
- Removing a friend: **either side can remove, silently** (no notice sent). Removing a friend changes nothing on boards they already share (decision recommended; the owner left this open).

## Privacy design (the part that matters)

- **No account lookup, by data or by time.** "Add friend" accepts an email and always answers the same neutral text. Nothing the sender can read or time may depend on whether the email has an account: the callable only validates, applies the caller's limits, writes the sender's own outbox row and queues a server-only job, then returns at once (no padding). A trigger does the lookup and delivery later. The delivered `friendRequests` doc is readable only by the recipient, so the sender has no way to see whether one exists. A review found the earlier design (sender-readable requests with `toEmail`, a 1.2 s floor) leaked account existence; this is the fix.
- What a friend sees about you after accepting: your display name, picture and email (the invite flow needs the email). The privacy notice says so.
- Declined requests are silent: the sender's Sent list shows "Pending" for 14 days, then it expires. After a decline the same sender is blocked until the original request would have expired (up to 14 days; delivery only, the outbox row is still written). The recipient is notified at most once per sender per 14 days, even through cancel and resend. If the person who declined later asks the other one, it is treated as an accept.
- Limits: 100 friends, 20 outgoing pending requests, 10 new requests per hour per user.
- No blocking in v1 (declining silently plus the rate limit covers family and friends). Logged as a later item.

## Data

- `users/{uid}/friends/{friendUid}`: `{ displayName, photoURL, email, since }`, written only by Cloud Functions (clients can read their own).
- `users/{fromUid}/sentFriendRequests/{sha256(trimmed lower-case email)}`: `{ toEmail, status: 'pending', createdAt, expiresAt }`, the sender's outbox. One row for every valid email except the caller's own and an existing friend's, whether or not it has an account. Owner read only, Functions write, TTL on `expiresAt`. Asking again while a row is live keeps its original times. The trigger delivers nothing when the row is gone (canceled). Account deletion does not touch other senders' rows that name the person: they expire alone, and a vanishing row would reveal an account. The 20 waiting limit counts these rows. The id is the cancel key.
- `friendRequestJobs/{autoId}`: `{ fromUid, email, createdAt, expiresAt }`, server-only (rules deny all client access). Created with the outbox row; the Firestore trigger `onFriendRequestJobCreated` (database `atrium-1`) looks the email up, checks the cooldown, creates the request, rings the bell once per pair per 14 days, auto-accepts a request that goes both ways, and deletes the job. TTL on `expiresAt` is only a safety net.
- `friendRequests/{requestId}`: `{ fromUid, toUid, fromName, fromPhotoURL, outboxKey, status: 'pending' | 'accepted', createdAt, expiresAt }` (never `declined`, never the typed email); **readable only by the recipient**, only Functions write. TTL policy on `expiresAt`.
- A decline is recorded in `users/{toUid}/friendRequestStates/{requestId}` (`{ state: 'declined', expiresAt }`, readable only by the recipient, whose list hides the request) and in the server-only `friendRequestCooldowns/{requestId}` (`{ fromUid, toUid, cooldownUntil, lastNotifiedAt, expiresAt }`: the block after a decline and the 14-day bell limit). Both have a TTL on `expiresAt`. `cancelFriendRequest({ key })` deletes the outbox row and any pending request and marker for that key, but not the cooldown.
- Friend names and photos refresh when the friend changes their identity (PROFILE-1 `syncMemberProfiles` also updates the friend docs on both sides, limit 100).
- Account deletion removes the person's friend docs on both sides and their requests (add to the deletion job; data export lists friends and requests). Privacy notice updated.

## Callables (approved accounts only)

`sendFriendRequest({ email })` (queues, answers `{ ok: true }` at once), `respondFriendRequest({ requestId, accept })`, `cancelFriendRequest({ key })`, `removeFriend({ friendUid })`, `listFriendSuggestions` is not needed (the web reads `users/{uid}/friends` directly). Inviting a friend reuses the existing invite callable unchanged.

## Chunks

| #   | Chunk                                                                                        | Size | Depends on         | Deploy |
| --- | -------------------------------------------------------------------------------------------- | ---- | ------------------ | ------ |
| 1   | Shared schemas, rules and rules tests for `friends` and `friendRequests`                     | S    |                    | no     |
| 2   | The three callables, limits, notifications, TTL, deletion and export changes; emulator tests | M    | 1                  | yes    |
| 3   | Settings Friends card (add, requests in and out, list, remove)                               | M    | 2, design approved | no     |
| 4   | Friends section in the Members and Share dialogs                                             | S    | 2, 3               | no     |
| 5   | Separate security review, fixer pass, visual baselines, privacy notice, docs                 | M    | 1 to 4             | no     |

## Risks

- Abuse: a stranger who knows an email can send requests. Mitigated by the per-hour limit, silent decline, 14-day expiry; a recipient only sees the sender's name and photo.
- Friends see each other's email. Said plainly in the UI before sending ("Your name, picture and email are shared if they accept").
- Race: both people send a request to each other at once. The callable treats the second as an accept.

## Decisions for the owner (defaults chosen)

1. **Requests must be accepted:** recommended (you chose this).
2. **Remove is silent, either side, boards unchanged:** recommended.
3. **No blocking in v1:** recommended.
4. **Email lookup never reveals whether an account exists:** recommended.

## Test plan

Vitest, emulator and rules tests (a stranger can't read someone's friends or requests; clients can't write; limits; races; accept creates both friend docs atomically), 10x flake runs, visual baselines, all standard checks.

## Not verifiable without the owner

A real request between two real accounts on two devices, and the bell notification on a phone.
