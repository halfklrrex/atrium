# IMPORT-1: import from CSV, Excel and monday.com, with a verification report

Author: Ophelia (Opus 5.5) · Implementers: Sonnet 5.5 (medium effort) · Plan: `docs/plans/2026-11-28-missing-features-plan.md` (rank 2) · Roadmap: P11 "monday importer" and the CSV / Excel import item (the lead links both) · Status: spec, nothing built

## Goal

The owner wants to move real boards from monday.com into Atrium, and family members have lists in spreadsheets. IMPORT-1 gives one **import wizard** that:

1. reads a **CSV** file or an **Excel workbook** (`.xlsx`), including the file monday.com produces with "Export board to Excel";
2. lets the person map each source column to an Atrium column (type, or skip), pick the item name column and an optional group column;
3. creates a **new board** or **adds items to an existing board**;
4. ends with a **verification report** that proves what arrived: rows read, items created, cells imported, cells converted with a change, cells refused (with row, column, source text and reason), and a server-side recount of the board that must match.

Phase B adds a **direct monday.com import** through monday's API (columns with their real types and labels, groups, subitems, updates as text), behind an owner decision because it needs the owner's monday API token at run time.

## Owner decisions needed (recommended defaults)

| #   | Question                                                                                                                                   | Recommended default                                                                                                                                                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | Phase A first (CSV and Excel, which also covers monday's Excel export), Phase B (monday API) after the owner has tried A on one real board | **Yes.** Phase A needs no secret and no outside service. The owner exports one monday board to Excel, imports it, reads the report, and then decides whether B is worth it (B keeps status colors, column types, subitems and updates that the Excel file flattens).                            |
| Q2  | Phase B: how the monday token is handled                                                                                                   | **Pasted into the wizard for one import, sent to a callable over HTTPS, used in memory, never stored or logged**, and the wizard says to revoke it in monday afterwards. No Secret Manager entry, because nothing is kept. **STOP:** the agent does not build Phase B until the owner says yes. |
| Q3  | Who may import                                                                                                                             | **New board:** anyone who may create a board in the workspace (owner, admin, member). **Existing board:** board editors may add items; adding new columns needs a board owner (as in the table).                                                                                                |
| Q4  | Limits                                                                                                                                     | **5,000 rows, 100 columns, 50 groups, 10 MB per file.** Bigger files are refused before upload with the reason.                                                                                                                                                                                 |
| Q5  | Do imported items run automations and outgoing webhooks?                                                                                   | **No.** An import writes one summary entry ("Avery Quinn imported 1,240 items from tasks.xlsx") instead of one `item_created` per row, so automations and webhooks (both fed by the activity log) don't fire thousands of times.                                                                |
| Q6  | People columns                                                                                                                             | **Matched to workspace members by email, then by exact display name**; anything unmatched becomes text in a separate "<column> (imported)" text column, listed in the report. Never invites anyone.                                                                                             |
| Q7  | Undo                                                                                                                                       | **"Undo import"** on the report for 7 days: moves every item of that import to the Trash (normal 30-day recovery). A new board can be trashed as a whole.                                                                                                                                       |
| Q8  | Phone                                                                                                                                      | **The wizard works on a phone** as a full-screen sheet with the mapping as a stacked list; most imports will happen on a computer.                                                                                                                                                              |

## Technical decisions

- **D1. Parse in the browser, write on the server.** The file never leaves the person's device: the web app parses it and sends **mapped rows** to one callable in chunks. The server validates every cell again and writes. Reasons: a 10 MB file never goes to Storage (nothing to clean up, nothing new in the privacy notice), and the server stays the only writer of bulk data, so the item numbers and the activity log stay right (D3, D4).
- **D2. No new parsing dependency.** CSV: a pure RFC 4180 parser in `packages/shared/src/import/csv-parse.ts` (UTF-8 with or without BOM, UTF-16 LE BOM, delimiter detected among `,` `;` tab from the first 20 lines, quoted fields with new lines, `""` escapes). Excel: `fflate` (already a web dependency, used by the Excel export) unzips the `.xlsx`, and `DOMParser` reads `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/sharedStrings.xml`, `xl/styles.xml` (to recognize date number formats) and each `xl/worksheets/sheetN.xml` (shared strings, inline strings, numbers, booleans, dates as serial numbers with the 1900 leap-year bug handled, formulas' cached values only). Legacy `.xls`, `.ods` and password-protected files are refused with a clear message. SheetJS is not used: no new dependency, and its current releases are not published on npm.
- **D3. Item numbers are allocated in blocks.** Every item gets `seq` and `boardSeq` from `onItemCreated`, which takes one transaction on the global counter per item (`docs/architecture.md` section 8: about one write a second sustained). 5,000 single allocations would queue for a long time and could exhaust retries. So the import callable reserves a block (`counters/items.next += n`, `boards/{b}/counters/items.nextItem += n`) in one transaction per chunk, using `allocateItemNumbers` (`functions/src/lib/item-seq.ts`) extended with a count, and writes the items already numbered. `onItemCreated` already stops on an item that has numbers.
- **D4. One activity entry per import, not per row.** Imported items carry `updatedVia: 'import:<jobId>'`. `onItemWrittenActivity` skips creates whose `updatedVia` starts with `import:` (so no per-item `item_created`, and therefore no automation or webhook, Q5), and the `finish` action writes one `item_created` entry with `data.source: 'import'`, `data.more: <count>` and the file name as `data.snippet`. `source` gains the value `'import'` in `packages/shared/src/schemas/activity.ts`; the web activity row renders "imported N items from <file>". The item index trigger (`onItemPeopleAssigned`) still runs per item, as it must (My Work, search, `dateKeys`).
- **D5. Type conversion reuses the column-type change code.** Each source column is a column of plain text. `createValueConverter({ type: 'text', settings: {} }, toType, toSettings)` (`packages/shared/src/columns/convert.ts`) turns text into the target type and creates status, dropdown and tags labels as it goes (with `CONVERT_LABEL_PALETTE`), exactly as "Change column type" does. Then `columnRegistry.validateCell` gates every value. Derived and server-managed types (formula, mirror, item ID, auto number, files, button, time tracking, creation log, last updated) are never import targets: their source columns import as text.
- **D6. Type guess, person decides.** `inferColumnType(samples)` (pure) looks at up to 200 non-empty cells: all parse as dates, then `date`; all numbers, `numbers`; all yes/no/true/false/✓, `checkbox`; all emails, `email`; all URLs, `link`; all phone-like, `phone`; at most 15 distinct short values, `status`; comma-separated short values, `tags`; long text over 250 characters, `long_text`; else `text`. A header named like a monday column ("Status", "Priority", "Owner", "Person", "Due date", "Timeline") nudges the guess. The mapping step shows the guess and lets the person change it or skip the column.
- **D7. monday's Excel export is recognized.** Its layout (seen in exports, to be confirmed by a sample file from the owner, see open question 1): row 1 is the board name; each group starts with a row holding only the group name, followed by a header row and the items; a "Subitems" section may follow an item. `packages/shared/src/import/monday-xlsx.ts` detects this layout (board-name row, repeated identical header rows) and turns it into one header, rows with a `group` field, and subitems attached to their parent row. Subitems in Phase A are imported as subitems (`parentItemId`) when the layout makes the parent clear, else as items with a "Parent item" text column (reported).
- **D8. Idempotent chunks with deterministic ids.** Item id = `im` + base62 of SHA-256(`jobId:rowIndex`) cut to 20 characters. A chunk retried after a timeout writes the same documents (`create` with an existence check in the transaction), so counters never double-count and items never duplicate.
- **D9. One callable, four actions** (`runImport({ action: 'start' | 'chunk' | 'finish' | 'undo' })`), to keep the function count low. Chunks are at most 200 rows and 1 MB.

## Facts checked in code (main at `5092cb2`)

- Export side to mirror: `packages/shared/src/columns/csv.ts` (CSV escaping, formula guard, `CsvCell` kinds), `packages/shared/src/workbook/board-workbook.ts` (the `.xlsx` writer: `excelSerialDate`, `guardFormula`) and `apps/web/src/components/boards/board-export.ts` (loads `fflate` lazily at click time).
- Conversion: `createValueConverter`, `parseDateText`, `parseNumberText`, `CONVERT_LABEL_PALETTE` and the list of parsed target types in `packages/shared/src/columns/convert.ts`.
- 30 column types are registered (`packages/shared/src/columns/index.ts`); values use monday's column-value JSON shapes (`docs/architecture.md` section 1 and 6), which is what makes Phase B mostly mapping.
- The MCP service creates at most 50 items per call (`MAX_ITEMS_PER_CALL`, `packages/mcp-core/src/service/constants.mjs`) and adds columns and groups (`addColumn`, `addGroup` in `service/boards.mjs`); the import callable uses its own bulk writer instead (D3) but the same validation helpers.
- Board create from a client is allowed by `validBoardCreate` in `firestore.rules` for workspace roles owner, admin and member; the import's server-side board create must apply the same check (owner, admin, member) and write `derivedColumnIds: []`, `serverManagedColumnIds: []` like a client create, so `onBoardColumnsWritten` fills them.
- Board schema caps: column `title` 120 characters, board `name` 120, `description` 1,000 (`packages/shared/src/schemas/board.ts`). The board document must stay well under 1 MB (columns and groups live inside it).
- Activity `data.source` is `z.enum(['form', 'webhook'])` today (`packages/shared/src/schemas/activity.ts`); item `updatedVia` is a string up to 140 characters (`schemas/item.ts`).
- Required columns (REQ): server writers must respect `requiredColumnIds`; the import refuses a row that leaves a required column of an existing board empty and reports it.

## Data (database `atrium-1`; schemas in `packages/shared/src/import/job.ts`)

```
importJobs/{jobId}                         // Functions only write; the person reads their own
  uid               string
  workspaceId       string
  boardId           string
  target            'new_board' | 'existing_board'
  source            { kind: 'csv' | 'xlsx' | 'monday_xlsx' | 'monday_api', fileName: string<=200, sheet: string|null }
  status            'running' | 'finished' | 'verified' | 'mismatch' | 'failed' | 'undone'
  totalRows         int                   // rows the browser read
  chunksDone        int[]                 // chunk indexes written (idempotency)
  counts            { created, skipped, cellsImported, cellsConverted, cellsRefused, subitems }
  columns           [{ sourceTitle, columnId|null, type|null, nonEmpty, imported, converted, refused }]   // <= 100
  problems          [{ row, column, text<=120, reason<=160 }]   // first 500 only; `problemsMore` counts the rest
  problemsMore      int
  verification      { expectedItems, foundItems, perColumn: [{ columnId, expected, found }] } | null
  createdAt, finishedAt|null, expiresAt       // TTL: 90 days after creation
```

Items get `updatedVia: 'import:<jobId>'`. No other new fields.

## Rules (`firestore.rules`) and indexes

```
match /importJobs/{jobId} {
  allow read: if signedIn() && resource.data.uid == uid();
  allow write: if false;
}
```

Index: `importJobs` composite (`uid` ascending, `createdAt` descending) for the "Recent imports" list. TTL policy on `importJobs.expiresAt` (owner one-liner in `docs/DEPLOY.md`, added by PR 3; do not forget it, see the 2026-11-28 TTL gap in `HANDOFF.md`). **GDPR-2:** add `importJobs` to the export (status, counts, file name, dates) and to the account deletion (delete by `uid`); tell the GDPR implementer through that spec's addendum.

## Callable `runImport`

Approved accounts only (`actorFromRequest`). Every action checks the job belongs to the caller.

- **`start`** `{ target: { kind: 'new', workspaceId, name, groups: [{ key, title }], columns: [{ key, title, type, settings }] } | { kind: 'existing', boardId, newColumns: [...], groupKeyToId: {...} }, source, totalRows }`: checks the role (Q3), the limits (Q4), that types are importable (D5) and settings valid; creates the board (new) or adds columns and groups in a transaction on the board (existing, owners only for new columns); creates the job; returns `{ jobId, boardId, columnIds: { [key]: columnId }, groupIds: { [key]: groupId } }`.
- **`chunk`** `{ jobId, index, rows: [{ row, name, groupKey, parentRow?, cells: { [columnKey]: string } }] }` (≤ 200 rows): skips if `index` is in `chunksDone`; converts each cell (D5) with the converters kept per job (labels created in an earlier chunk are read back from the board's column settings first, and new labels are saved to the board in the same transaction); validates; reserves numbers (D3); writes the items with deterministic ids (D8), `createdBy`, `updatedBy` = the caller, `updatedVia`; updates counts and problems; returns the chunk's counts.
- **`finish`** `{ jobId }`: writes the activity entry (D4), sets `finished`, then **verifies**: re-reads the board's items with `updatedVia == 'import:<jobId>'` and counts items and non-empty cells per imported column; sets `verified` when they equal the expected numbers, else `mismatch` with the differences.
- **`undo`** `{ jobId }` within 7 days: moves the job's items to the Trash (`state: 'deleted'`, `deletedAt`), in batches, and sets `undone`.

## Web

- Entry points: workspace "+" menu "Import board" (new board), board menu "Import items" (existing board), and Home's empty state.
- **Wizard steps** (one dialog, full-screen sheet below 768 px): 1. Source (CSV / Excel / monday.com Excel export; Phase B adds "monday.com account"); 2. File (drop zone; refused file reasons); 3. Sheet (Excel only, when there are several; shows row counts); 4. Mapping (one row per source column: sample values, guessed type, change type, skip; the name column and the group column picked here; for an existing board, map to an existing column or "new column"); 5. Preview (first 20 rows as they will look, with converted cells marked and refused cells in red with the reason on hover); 6. Import (progress by chunk, cancel stops after the current chunk); 7. Report (counts, per-column table, problems list with Download as CSV, Open board, Undo import).
- Parsing runs in a Web Worker so a 5,000-row file doesn't freeze the page.
- Vibe components and tokens only. The design canvas comes first (plan, "Design canvas queue").

## Phase B: monday.com API (only after the owner's yes on Q2)

- The wizard asks for the token and a board id (or lists the owner's boards). A callable `runImport({ action: 'monday_read', token, boardId, cursor })` calls `https://api.monday.com/v2` (GraphQL) with the token, reads columns (`id`, `title`, `type`, `settings_str`), groups and items with `column_values { id type value text }`, subitems and updates (text only) in pages of 100 items, and returns them to the browser, which then runs the same `start` and `chunk` steps with **types and settings mapped 1:1** (`packages/shared/src/import/monday-map.ts`: status labels with colors, dropdown, people by email, date, timeline, numbers, text, long text, link, email, phone, checkbox, rating, tags, country, location, hour, week, world clock; unsupported types become text and are listed in the report, as `docs/architecture.md` section 10 asks: "unsupported settings are reported, never silently dropped").
- The token is never written to Firestore, logs or the job document; the callable's logs carry the monday board id and counts only. A test asserts that the logger mock never receives the token.
- Updates import as posts by the importing person, starting with "Originally posted by <name> on <date>". Files are not copied in v1 (the report lists them with their monday names).

## PR split

Order: plan the milestone (this spec plus the canvas), build in small chunks with their own tests, then a separate review pass by a different Sonnet agent before Opus reads the diff.

| PR  | Content                                                                                                                                                                                                                   | Branch                      | Hot spots                                                    | Review                | Depends on        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------ | --------------------- | ----------------- |
| 1   | Pure parsers in `packages/shared/src/import/`: `csv-parse.ts`, `xlsx-read.ts` (takes the unzipped files, so `packages/shared` gains no dependency), `monday-xlsx.ts`, `infer.ts`, `mapping.ts`; tests with fixture files. | `claude/import1-parsers`    | `packages/shared`                                            | Sonnet reviewer, Opus | none              |
| 2   | Job schema, rules and rules tests, index, `activity.source` gains `'import'`, `allocateItemNumbers` with a count.                                                                                                         | `claude/import1-data`       | `firestore.rules`, `tests/rules`, `packages/shared`, indexes | Sonnet reviewer, Opus | PR 1              |
| 3   | `runImport` (`start`, `chunk`, `finish`, `undo`), the activity trigger's import skip, verification; unit tests with fakes and one emulator e2e; `docs/DEPLOY.md` TTL step.                                                | `claude/import1-callable`   | none                                                         | Sonnet reviewer, Opus | PR 2              |
| 4   | Wizard steps 1 to 5 with the Web Worker; web tests.                                                                                                                                                                       | `claude/import1-wizard`     | baselines                                                    | Sonnet reviewer, Opus | PR 1, canvas OK   |
| 5   | Steps 6 and 7 (progress, report, problems CSV, undo), entry points, activity row text; visual baselines through the workflow.                                                                                             | `claude/import1-report`     | baselines                                                    | Sonnet reviewer, Opus | PRs 3, 4          |
| 6   | Phase B (only after Q2): `monday_read`, `monday-map.ts`, the wizard's monday source.                                                                                                                                      | `claude/import1-monday-api` | `packages/shared`                                            | Sonnet reviewer, Opus | PR 5, owner's yes |

PR 2 merges in order with other PRs that touch `firestore.rules` (GDPR, CAL-1 PR 2). The showcase seeder needs nothing (no new column type).

## Tests that must exist

- **CSV parser:** BOM and no BOM, UTF-16 LE, `;` and tab delimiters detected, quoted fields with commas and new lines, `""` escapes, a trailing new line, ragged rows (padded and reported), an empty file, a header-only file, 5,001 rows refused.
- **XLSX reader:** fixture workbooks made by Atrium's own export (round trip: export a board, import it, same values), by LibreOffice and by Google Sheets (small files committed under `packages/shared/src/import/fixtures/`, fictional data only); shared and inline strings; dates in the 1900 system (including the serial 60 leap-year quirk) and as text; booleans; merged cells take the top-left value; a formula's cached value; hidden sheets listed but not preselected.
- **monday layout:** a fictional fixture in monday's export layout (group rows, repeated headers, a subitems section) becomes the right groups, items and subitems.
- **Inference:** each rule above, and mixed columns falling back to text.
- **Conversion:** status labels created once across chunks (no duplicate labels for the same text in chunk 2); people matched by email, then name, unmatched to the text column; derived and server-managed targets refused; required columns enforced on existing boards.
- **Callable:** role checks for both targets; limits; a chunk sent twice writes nothing the second time; numbers are unique and contiguous for one chunk and never collide with a parallel normal item create (emulator e2e); `finish` reports `verified` on a clean import and `mismatch` after an item is deleted between `chunk` and `finish`; `undo` trashes only that job's items; one activity entry, no automation run and no webhook delivery for an import into a board with an `item_created` automation and an enabled webhook.
- **Rules:** `importJobs` readable only by its `uid`, never writable by a client.
- **Web:** each wizard step, the preview marks converted and refused cells, cancel stops after the current chunk, the report downloads the problems CSV with the formula guard (`csvEscapeField`).

## Owner checks

- Export one real monday board to Excel, import it into a new board in a test workspace, and read the report: every row present, status labels right, dates right, people matched.
- Import the same file again into the existing board and use Undo import.
- The wizard and the report in light, dark and on the phone.

## What can't be verified without the owner's real device or account

The real monday Excel export layout of the owner's boards (agents only have fictional fixtures until the owner provides one sample with fictional content), how the owner's real data converts (the report shows it, but only the owner can judge it), and for Phase B the monday API behavior on the owner's account and plan (rate limits, complexity budget).

## Open questions

1. Can the owner export one small monday board with fictional content to Excel and attach it to the monday item, so the layout in D7 is confirmed before PR 1 is merged? Default: PR 1 builds from the layout described in D7 and adjusts when the sample arrives.
2. Should "Import board" also accept Atrium's own CSV and Excel exports as a way to copy a board between workspaces? Default: yes, it falls out of Phase A for free (the round-trip test covers it).

## Out of scope

`.xls`, `.ods`, Google Sheets by URL, Trello and Asana importers, importing files and images, importing automations, views, dashboards and docs from monday, scheduled re-imports or sync, imports over 5,000 rows (split the file).

## Risks

- **Bad conversions of real data** (dates in day-month order, numbers with commas). Mitigated by the preview, the per-column counts, the problems list, the verification and Undo. Date parsing follows `parseDateText` and the mapping step shows three sample conversions per column; a day-first or month-first switch is offered when the sample is ambiguous.
- **Load from 5,000 item index triggers.** At family scale this is a few minutes of trigger work; chunks are paced (the browser waits for each chunk) and the triggers are idempotent.
- **CSV injection in the problems download.** The download goes through `csvEscapeField`.
- **The board document growing past 1 MB** with many status labels. Capped by 100 columns and the label limits of each type; `start` measures the serialized board and refuses above 800 KB.

## Acceptance checks

- All tests above pass; `pnpm lint`, `typecheck`, `test`, `test:rules` and `build` are green.
- A 5,000-row fictional CSV imports into a new board in the emulator in under 3 minutes with `verified` status, numbered items and one activity entry.
- The owner's first real import ends `verified`, and the owner signs it off on monday.
