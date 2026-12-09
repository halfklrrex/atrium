# FRIENDS-1: befriend people to invite them to boards

Author: Ada (Claude) · Roadmap: "Feature request: befriend people to invite them to boards more easily" (Bugs group) · Branch `claude/friends` · Status: **spec waiting for the owner; build starts after PROFILE-1 ships**

Owner-approved exception to the feature freeze (2026-12-08). Touches who can see whom, so it needs a separate read-only security review before merge.

## What

- A person can **add a friend by email**. The other person gets a request (bell notification plus a Friends card in Settings) and **accepts or declines**. Nothing is shared until they accept (owner recommendation).
- **Friends list** in Settings, with Remove.
- In the invite and share dialogs (Members, Share board), a **Friends section** lists friends who are not yet in that workspace or board; one click invites them with the normal invite flow (same roles, same approval rules). Typing an email still works.
- Removing a friend: **either side can remove, silently** (no notice sent). Removing a friend changes nothing on boards they already share (decision recommended; the owner left this open).

## Privacy design (the part that matters)

- **No account lookup.** "Add friend" accepts an email and always answers "Request sent if that person has an account" so nobody can probe who uses Atrium. A request to an unknown or non-approved email is dropped: the sender sees the same message and nothing is stored.
- What a friend sees about you after accepting: your display name, picture and email (the invite flow needs the email). The privacy notice says so.
- Declined requests are silent: the sender sees "Pending" for 14 days, then it expires. Re-sending to the same person is limited to once every 7 days after a decline.
- Limits: 100 friends, 20 outgoing pending requests, 10 new requests per hour per user.
- No blocking in v1 (declining silently plus the rate limit covers family and friends). Logged as a later item.

## Data

- `users/{uid}/friends/{friendUid}`: `{ displayName, photoURL, email, since }`, written only by Cloud Functions (clients can read their own).
- `friendRequests/{requestId}`: `{ fromUid, toUid, fromName, fromPhotoURL, status: 'pending' | 'accepted', createdAt, expiresAt }` (never `declined`: the sender reads it, so a decline leaves it untouched); each party reads only the requests that include them; **only Functions write**. TTL policy on `expiresAt` (create it and say so in `docs/DEPLOY.md`).
- A decline is recorded in `users/{toUid}/friendRequestStates/{requestId}` (`{ state: 'declined', expiresAt }`, readable only by the recipient, whose list hides the request) and in the server-only `friendRequestCooldowns/{requestId}` (7-day resend cooldown). Both have a TTL on `expiresAt`. Canceling a request removes the request and the marker but not the cooldown.
- Friend names and photos refresh when the friend changes their identity (PROFILE-1 `syncMemberProfiles` also updates the friend docs on both sides, limit 100).
- Account deletion removes the person's friend docs on both sides and their requests (add to the deletion job; data export lists friends and requests). Privacy notice updated.

## Callables (approved accounts only)

`sendFriendRequest({ email })`, `respondFriendRequest({ requestId, accept })`, `removeFriend({ friendUid })`, `listFriendSuggestions` is not needed (the web reads `users/{uid}/friends` directly). Inviting a friend reuses the existing invite callable unchanged.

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
