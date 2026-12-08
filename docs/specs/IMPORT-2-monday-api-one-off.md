# IMPORT-2: one-off import of the planning boards from monday.com

Author: Ophelia (Opus 5.5, who also wrote the code at the owner's request) · Related: `docs/specs/IMPORT-1-csv-excel-and-monday.md` (the in-app importer; this is not it) · Status: built, emulator-verified, not yet run against monday or production

## Goal

Move the two planning boards (Roadmap, and Decisions & Questions) from monday.com into the existing "Atrium Workboards" workspace once, with their groups, columns, status labels, items, subitems, posts, replies and inline pictures, and keep monday untouched. After the move, the agents keep the planning boards in Atrium.

## Owner decisions (2026-12-08)

| #   | Decision                                                                                                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1  | A one-time admin script that reads the monday GraphQL API. The token comes from the gitignored `.private/monday-token` or `MONDAY_API_TOKEN`. monday is only queried, never changed.                                                                                                                        |
| O2  | Copy only the Roadmap and Decisions & Questions boards, into the existing "Atrium Workboards" workspace.                                                                                                                                                                                                    |
| O3  | Keep the original post dates and the inline pictures. Rewrite monday item links to the new Atrium items.                                                                                                                                                                                                    |
| O4  | The "Bug inbox: Master Comment" item moves like the others and stays the bug inbox.                                                                                                                                                                                                                         |
| O5  | Posts and replies signed "Ophelia" or "Ava" are attributed to the AI account (a member of the workspace), and their signature becomes "Ada", in both `content` and `contentDoc`. Only signatures change; other mentions of the names stay. Everything else is the owner's. The AI uid is a run-time option. |
| O6  | monday's free plan: keep API calls low (assume 200 a day) and cache the fetch, so reruns don't fetch again.                                                                                                                                                                                                 |

## Design

### D1. Shape: fetch, plan, apply, verify

`scripts/monday-import/` (run with `pnpm monday:import`):

| File                | Job                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `monday-api.mjs`    | Read-only GraphQL client (a document with a `mutation` or `subscription` is refused before sending), call budget, cached fetch of both boards, picture download.                     |
| `map.mjs`           | Deterministic ids, monday colors, column types and settings (status labels with order, colors and done flags), cell values, link rewriting. Pure.                                    |
| `html-to-doc.mjs`   | monday post HTML to the ProseMirror `contentDoc` the update composer stores, plus its plain-text mirror (the same rules as `apps/web/src/components/item-card/update-doc.ts`). Pure. |
| `signature.mjs`     | Finds AI signatures and rewrites them to "Ada" (O5). Pure.                                                                                                                           |
| `plan.mjs`          | Snapshot to every document and picture to write, plus the verification report. Pure; every document is checked with the shared zod schemas before anything is written.               |
| `apply.mjs`         | Writes the plan, verifies what landed, removes an import again.                                                                                                                      |
| `storage-rest.mjs`  | Minimal Cloud Storage JSON API client (upload if absent, stat, delete).                                                                                                              |
| `monday-import.mjs` | The command line.                                                                                                                                                                    |

Writes go through the same Firestore REST client as the showcase seeder (`scripts/showcase/firestore-rest.mjs`) with an admin token (`gcloud auth print-access-token` in production, `Bearer owner` in the emulator). That is the Admin SDK's power without the SDK: rules are bypassed, so every document is built to pass the shared schemas and to look exactly like the app's own writes.

### D2. Fetch and cache (O1, O6)

- About 4 to 8 calls for the expected size: one structure call (both boards' columns and groups, and `me`), one items page per 50 items per board (items carry their cells, subitems, updates and replies), extra update pages only for an item with 100 or more updates, and one `assets(ids:)` call per 100 pictures that no post listed.
- Every response is cached under `.private/monday-import/cache/` as it arrives, so an interrupted fetch resumes without repeating calls; the finished snapshot is `cache/snapshot.json`. `--refetch` ignores the cache. `--max-api-calls` (default 30) stops a run that would use more.
- Pictures are downloaded right away (monday's `public_url` lasts one hour) with a plain request that never carries the token.
- The token is only ever put in the `Authorization` header; error messages are scrubbed of it.

### D3. Documents written

| Path                                                | Built by                                                      | Notes                                                                                                                                                                                                                                                                              |
| --------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boards/{b}`                                        | `buildBoardDoc` (`@atrium/mcp-core`)                          | Root of the workspace, after the existing boards. Owner as board owner. `derivedColumnIds` / `serverManagedColumnIds` start empty; `onBoardColumnsWritten` fills them.                                                                                                             |
| `boards/{b}/counters/items`                         | plan                                                          | `nextItem` / `nextSubitem` = the numbers handed out, so new items continue the sequence.                                                                                                                                                                                           |
| `boards/{b}/items/{i}`                              | `buildItemDoc`                                                | `updatedVia: 'import:monday'`, monday's `created_at` / `updated_at`, `boardSeq` in monday creation order, `seq` reserved in blocks from `counters/items` (guarded by the counter's update time), `updatesCount`, `descriptionImages`, `state: 'archived'` when archived in monday. |
| `.../updates/{u}`, `.../replies/{r}`                | plan (same fields as the web's `createUpdate`, `createReply`) | Original `createdAt`, `repliesCount`, `importedFrom: 'monday:<post id>'`, author per O5 with the user's display name and photo.                                                                                                                                                    |
| Storage `boards/{b}/items/{i}/description/{fileId}` | plan                                                          | Where the web shows images pasted into posts (`RichText` reads the item's `descriptionImages` through `getDescriptionImageUrl`). PNG, JPEG, GIF, WebP up to 10 MB, at most 50 per item.                                                                                            |

Ids are deterministic: SHA-256 of a seed (project, database, workspace, run label) and the monday id. A rerun writes the same paths; a scratch run (`--scratch <label>`) gets different ones.

Columns: status, text, long text, link, date, people, dropdown, tags, numbers, checkbox, email, phone and timeline keep their type; item ID, creation log and last updated become the derived Atrium types (nothing stored); any other type is imported as text from monday's display text and noted in the report. Status labels keep monday's index (cells point at it), display order, color and done flag. People cells keep only the monday account that owns the token, mapped to the owner; anyone else is reported, never invited. Subitems keep their name and posts; their cells are reported, not imported.

Links: monday board and item addresses (also `/views/` and `/posts/` forms) in cells, post links and plain text become `https://atrium-workboards.web.app/boards/<slug>-<id>/items/<id>`; any other monday address is kept and listed as unresolved.

### D4. Side effects: nobody is notified, nothing is logged

Trigger by trigger, for an import with the server change below deployed:

| Trigger                  | Effect                                                                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onItemCreated`          | Nothing: the items already carry `seq` and `boardSeq`.                                                                                                                                      |
| `onItemPeopleAssigned`   | Writes the index fields (`assigneeUids`, `nameTokens`, `dateKeys`) as it must. Its assigned notifications go to nobody: only the owner can be in a People cell, and the owner is the actor. |
| `onItemWrittenActivity`  | Skips the create of an item whose `updatedVia` starts with `import:` (new). The index write that follows changes nothing it logs. So no `item_created`, no automation, no webhook.          |
| `onUpdateCreated`        | Imported posts have no `mentions`, so no mention notification; `recordUpdatePosted` skips posts with `importedFrom` (new).                                                                  |
| `onReplyCreated`         | `notifyReply` skips replies with `importedFrom` (new), so an AI reply to an owner post does not notify the owner, and the other way round.                                                  |
| `onBoardColumnsWritten`  | Fills `derivedColumnIds` and `serverManagedColumnIds`.                                                                                                                                      |
| `onBoardWrittenActivity` | Nothing on create.                                                                                                                                                                          |

monday @mentions become plain "@Name" text, never mention chips.

### D5. Server and schema changes (minimum; merging deploys them)

1. `packages/shared/src/schemas/item.ts`: `IMPORT_VIA_PREFIX` (`import:`) and `isImportVia()`. The same marker IMPORT-1 D4 plans, so the in-app importer can reuse it.
2. `packages/shared/src/schemas/update.ts`: optional `importedFrom` on updates and replies, `isImportedPost()`, and the client write types exclude it. The rules already refuse it from clients (it is in neither `hasOnly` list).
3. `functions/src/lib/activity.ts`: `recordItemActivity` skips an imported item's create; `recordUpdatePosted` skips an imported post.
4. `functions/src/lib/notifications.ts`: `notifyReply` skips an imported reply.

**These must be deployed before the real run.** Without them the import still works, but writes about 240 `item_created` and 560 `update_posted` activity entries dated the day of the import, and sends reply notifications.

### D6. Safety, resume and removal

- Dry run by default: prints and saves (under `.private/`) the verification report: counts per board, group and column (cells imported and refused), status labels, posts, replies, pictures and bytes, AI signatures rewritten and other name mentions left, unresolved links, problems. `--yes` writes.
- Preflight: the workspace exists, the owner may create boards in it, the AI uid is a member.
- Every write is a create with `exists: false`. A conflict is checked document by document: a document this import wrote is skipped (resume), anything else stops the run.
- A manifest of every path written is kept under `.private/monday-import/targets/<target>/`. `--remove` deletes exactly those documents and pictures; documents added under the boards since (views, new items, activity) are listed and block the removal unless `--include-later-changes` is given. The global item counter is not rolled back (numbers are never reused).
- After writing, the script re-reads the boards, items (group, `seq`, `boardSeq`, values), posts, replies and pictures and fails with exit code 2 on any mismatch.

## Commands

```sh
# Token (once): paste it into the gitignored file, or export MONDAY_API_TOKEN for one shell.
pbpaste > .private/monday-token && chmod 600 .private/monday-token

# Fetch only (uses the API once, then the cache):
pnpm monday:import --fetch-only

# Dry run against production (writes nothing):
pnpm monday:import --project atrium-board --workspace <workspace id> --owner <owner uid> --ai-uid <AI uid>

# Scratch copy in production ("Scratch t1: " board names, other ids), then remove it:
pnpm monday:import --project atrium-board --workspace <id> --owner <uid> --ai-uid <uid> --scratch t1 --yes
pnpm monday:import --project atrium-board --workspace <id> --owner <uid> --ai-uid <uid> --scratch t1 --remove --yes

# The real run:
pnpm monday:import --project atrium-board --workspace <id> --owner <uid> --ai-uid <uid> --yes

# Emulator (this copy's ports), with the fictional fixture instead of monday:
pnpm monday:import --snapshot scripts/monday-import/fixtures/snapshot.json --workspace <id> --owner <uid> [--yes]
```

## Tests

- Unit tests (`scripts/monday-import/*.test.mjs`, part of `pnpm test:node`): the read-only client, budget and token handling, the cached fetch, HTML conversion, mapping, link rewriting, signatures, the plan against a fictional fixture, apply, resume and removal against a fake client.
- `functions/src/lib/activity.test.ts` and `notifications.test.ts`: the import markers skip activity and reply notifications, and only them.
- Emulator end-to-end (fixture): dry run, write, rerun, resume with a lost manifest, scratch run and removal, removal blocked by a later document; triggers ran with no activity entries and no notifications.

## Not verified without the owner

- The real monday API on the owner's account and plan (field availability in the current API version, rate limits). The first `--fetch-only` shows the counts to compare with the expected 200 and 42 items, 16 groups, 10 and 5 columns, about 560 posts and 21 pictures.
- How the real posts convert (signatures, formatting, pictures). The dry run report and `attributions.tsv` show it before anything is written.
- Production writes and the Storage upload with the owner's `gcloud` account.
