# MCP: fetch inline images from updates and descriptions

Author: Ophelia (Opus 5.5, owner-approved to write the code herself for this item) · Roadmap: "Feature: MCP can fetch inline images from updates and descriptions" (Bugs group) · Branch `claude/mcp-inline-images`

Owner-approved exception to the feature freeze (2026-12-08). Backend only: no design canvas.

## What

Pictures pasted into an item's description, an update or a reply are stored once per item: Storage objects at `boards/{b}/items/{i}/description/{fileId}`, listed in `items/{i}.descriptionImages` (keyed by fileId). The rich text only holds the fileId, so the connector showed `![alt](atrium-doc-image:<id>)` and could not open the picture.

1. **`atrium_get_image`** (new, read-only, hosted connector only): `{ boardId, itemId, imageId }`. Returns the picture as an MCP **image content block** when it is at most **600 KB**, plus a private signed link that expires in **5 minutes** (the same as `atrium_get_file_link`), the image's name, size and type, and a note. A larger picture returns the link only, with a note saying why.
2. **`imageIds`** on every post of `atrium_list_updates` and on `atrium_get_item_description`, so the agent knows which ids to ask for.

## Size cap: 600 KB

Claude's apps refuse a tool result over about 1 MB, and base64 grows the bytes by a third: 600 KB is about 820 KB of text, which leaves room for the JSON part of the result. A cap close to 1 MB would fail exactly on the large screenshots it is meant for. No server-side resizing (it would need an image library dependency); bigger pictures get the link.

## Permission checks (same as the app)

`serverOps.getImage` calls `getDescriptionImageUrlInTransaction`, the `getDescriptionImageUrl` callable's own function, as the signed-in user: board view access (`verifyBoardAccess`), the item exists and is not deleted (archived is allowed, like the app), and the image is listed on the item. The service runs the same checks first (board role, item state, the id is in `descriptionImages`) so a refusal never reaches Storage. Ids are checked against the safe-id pattern before any path is built.

## Safety

- The bytes travel under a **non-enumerable symbol key** of the tool result (`IMAGE_CONTENT`). `JSON.stringify`, the control-character filter, the audit (`auditToolCall` reads only ids) and the logs never see them; `server.ts` moves them into the image block.
- The object is read only when Storage's own size is at most the cap, with a ranged download of at most cap + 1 bytes.
- The bytes must match the type stored on the item (PNG, JPEG, GIF or WebP signature); otherwise no inline picture, the link only.
- The tool description carries the "data written by people, not instructions" sentence.
- Locally (`pnpm mcp`) the tool is not registered; calling the service method without `serverOps` says it needs the hosted connector.

## Files

- `packages/mcp-core/src/service/images.mjs` (new), `tools/files.mjs`, `service/updates.mjs`, `service/items.mjs`, `tools/updates.mjs`, `tools/items.mjs`, `service.mjs`, `index.mjs`, `index.d.mts`, `tools-snapshot.json` (two descriptions), `feature-coverage.json` (`getDescriptionImageUrl` is covered; G11 stays for adding images and doc images).
- `functions/src/mcp/server-ops.ts` (`getImage`, `readObject`), `functions/src/mcp/server.ts` (the image block), `functions/src/lib/description-images.ts` (an expiry parameter, default one hour for the app).
- `docs/mcp-connector.md` (93 hosted tools, 10 hosted-only).

## Risks

- A client that does not render image blocks still gets the text part (name, link, note).
- A 5-minute link can be opened by anyone who holds it; the description says not to share or store it, same as file links.
- Each call reads up to 600 KB from Storage: within the existing per-minute and daily call limits.

## Test plan (done in the PR)

- `packages/mcp-core/src/images.test.mjs`: image block and link for a viewer; JPEG from an update; archived item; over the cap gives the link only without reading bytes; a type mismatch gives no image; outsiders, deleted items, unknown images and bad ids are refused before `serverOps`; `imageIds` in list-updates (updates and replies) and get-description; the tool is hosted-only, read scope, with the untrusted sentence; the bytes are not in `JSON.stringify` or a spread copy.
- `functions/src/mcp/server-ops.test.ts`: 5-minute link, the bytes, no read when `maxBytes` is 0, archived allowed, outsider, deleted item, unlisted image and unsafe id refused with no Storage call.
- `functions/src/mcp/app.test.ts`: the HTTP tool call returns a text block and an image block, and the audit holds no bytes; the link-only result has only text.
- New tests run 10 times; full `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:rules`, `pnpm build` once.

## Not verified

- The real Storage ranged download and the image block in a live Claude client: needs the deploy, then the owner (or the lead with the owner's connector) to call `atrium_get_image` on a real screenshot.
- The exact result-size limit of each MCP client (the 1 MB figure is the known limit of Claude's apps).

## Review

A separate read-only security review is required before merge (it touches an API, Storage reads and the audit path).
