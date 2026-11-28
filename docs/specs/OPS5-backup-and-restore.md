# OPS5: backups, a tested restore and a runbook

Author: Ophelia (Opus 5.5) · Implementers: Sonnet 5.5 (medium effort) · Plan: `docs/plans/2026-11-28-missing-features-plan.md` (rank 1) · Roadmap: a new item "OPS5 · Backup and disaster recovery" in the ops group (to be created by the lead) · Status: spec, nothing built

## Goal

Atrium holds real family data, and the owner may soon move real boards in from monday. Today the database has daily backups that nobody has ever restored, and uploaded files have no backup at all. OPS5 makes recovery real:

1. Every piece of data that matters has a copy that a single mistake can't remove (Firestore, Storage; Auth is discussed).
2. A **written runbook** says, for each kind of loss, exactly what to run.
3. **Restore scripts** that a person can run under stress: verify a restored copy, and copy one board, doc or workspace back from it.
4. A **restore drill** proves it works, then repeats every quarter.
5. A **daily check** that fails loudly when a backup is missing.

Backend and ops only. No screen changes, so **no design canvas**.

## Owner decisions needed (recommended defaults)

Each of these changes the Google Cloud project, so the owner runs them or approves them. The commands are in the runbook (PR 1).

| #   | Decision                                                                            | Recommended default                                                                                                                                                                                                                                                                                                                                                                |
| --- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1  | Turn on **delete protection** for `atrium-1`                                        | **Yes.** Free. A database can then only be deleted after protection is turned off first.                                                                                                                                                                                                                                                                                           |
| O2  | Turn on **point-in-time recovery (PITR)** for `atrium-1` (7 days of versions)       | **Yes.** It lowers the worst-case data loss from about 24 hours to minutes for the last 7 days. The extra storage is charged; the database is small, so the cost should be small. The owner checks the billing page a week later.                                                                                                                                                  |
| O3  | Keep the daily backup schedule (98 days)                                            | **Yes, unchanged.** Optionally add a weekly schedule with a longer retention (for example 14 weeks) later.                                                                                                                                                                                                                                                                         |
| O4  | Raise the Storage bucket's **soft delete** from 7 to 30 days                        | **Yes.** Deleted or overwritten files can then be restored for 30 days. Storage is about 4 MB today, so the cost is negligible.                                                                                                                                                                                                                                                    |
| O5  | A **second copy of Storage** in another region                                      | **Yes, with Storage Transfer Service** (a managed daily job from the files bucket to a new backup bucket in another EU region, for example `europe-west4`). It needs the Transfer API enabled and one IAM grant, both owner steps. No code and no new Cloud Function (which also avoids the deploy CPU quota, `BUG-deploy-cpu-quota.md`).                                          |
| O6  | An **off-system copy of Firestore** (a monthly managed export to the backup bucket) | **Yes, monthly.** Scheduled backups live inside Firestore in the database's own location; an export is a plain copy in a bucket that survives a deleted database. It is run by the same daily GitHub Actions job as the check (D4), which needs one more role on the deployer service account (owner step).                                                                        |
| O7  | Back up **Firebase Auth** accounts                                                  | **No, not in v1.** Auth is not in Firestore backups. Accounts are Google sign-ins: if an Auth user were deleted, the person would get a new uid on the next sign-in and lose their links to data. That takes a deliberate admin action, so v1 documents a recovery path (re-link by email with a script) instead of storing exports full of emails. Revisit if the owner wants it. |
| O8  | Who runs the **restore drill** and how often                                        | **The lead, every quarter, after asking the owner on monday (Actionable = Yes).** The drill creates a temporary database, so it changes the project briefly and costs a little.                                                                                                                                                                                                    |
| O9  | Targets                                                                             | **RPO** (data you could lose): minutes with PITR, otherwise 24 hours. **RTO** (time to be back): 4 hours for a whole-database loss, 1 hour for one board.                                                                                                                                                                                                                          |

STOP for the coding agent: none of O1 to O8 is done by an agent. Agents write the runbook, the scripts and the workflow file; the owner runs the project changes.

## Technical decisions

- **D1. Restore never goes in place.** Firestore restores a backup into a **new** database. So every restore starts by restoring into a scratch database (`atrium-restore-YYYYMMDD`), then either copies the needed part back into `atrium-1` (partial restore) or switches the app to the restored database (full restore). The live database is never overwritten by a tool.
- **D2. Partial restore is a script, not a console click.** `scripts/restore/copy-subtree.mjs` copies one board (with items, updates, replies, views, automations, activity and counters), one doc, or one workspace (with folders, members, boards and docs) from a source database to a target database. Dry run by default, `--apply` to write; never overwrites a document that is newer in the target unless `--overwrite` is given; reports every skipped document.
- **D3. Full restore keeps the database id when it can.** If `atrium-1` was deleted, restore straight into a database named `atrium-1` (no code change). If the id can't be reused, or `atrium-1` still exists but is corrupted, restore into `atrium-2` and change `FIRESTORE_DATABASE_ID` and the `firebase.json` entry in a PR (`scripts/database-id.test.mjs` keeps them equal), so the deploy moves rules, indexes and triggers. The runbook lists what a new database does **not** bring with it: TTL policies (11 of them today, see "Facts"), the backup schedule, delete protection and PITR.
- **D4. Monitoring runs in GitHub Actions, not a Cloud Function.** A nightly workflow `backup-check.yml` signs in with the existing Workload Identity deployer service account and runs read-only `gcloud` commands: the newest READY backup of `atrium-1` must be under 30 hours old, the latest Storage transfer run must have succeeded, and on the first day of the month it starts the Firestore export (O6). A failed run emails the repository owner through GitHub's normal notifications. No new function (deploy CPU quota) and no new secret.
- **D5. Verification compares, it does not trust.** `scripts/restore/verify-restore.mjs` reads two databases (read-only) and reports, per collection group, document counts and a content hash of a sample, plus every document that is in one and not the other within the sample. The drill passes when the counts match the backup's snapshot time within the expected drift (documents written after the snapshot).
- **D6. Storage restore uses Google's tools.** Soft-deleted objects come back with `gcloud storage restore`; files lost for longer come from the backup bucket with `gcloud storage cp`. Object paths are the database's references (`boards/{b}/...`, `docs/{d}/...`), so restored files line up with restored documents.

## Facts checked (2026-11-28, read-only `gcloud` and the code)

- **Firestore `atrium-1`:** location `eur3`; one backup schedule, `dailyRecurrence`, retention `8467200s` (98 days); 36 READY backups, the oldest from 2026-10-24 and the newest from 2026-11-28; `pointInTimeRecoveryEnablement: POINT_IN_TIME_RECOVERY_DISABLED` (version retention 1 hour); `deleteProtectionState: DELETE_PROTECTION_DISABLED`.
- **Storage:** bucket `atrium-board.firebasestorage.app`, `EUROPE-WEST1`, soft delete 7 days (`604800` seconds), no object versioning, no lifecycle rules, about 4 MB in total. No other data bucket exists (the other two buckets are the Functions build buckets).
- **What lives in Storage:** files columns, description images and update attachments under `boards/{boardId}/...`, doc images under `docs/{docId}/images/...` (`docs/architecture.md` section 5.5). `purgeTrash` deletes the `boards/{id}/` prefix when it purges a board, and the daily `purgeOrphanUploads` deletes unreferenced uploads, so Storage deletions are normal and soft delete matters.
- **Trash:** soft-deleted records are purged after 30 days (`functions/src/scheduled/purgeTrash.ts`, daily 02:00 UTC). Inside those 30 days the in-app Trash is the first recovery path, before any backup.
- **TTL policies** that a new database must get again (all ACTIVE on `atrium-1` since 2026-11-28, `HANDOFF.md`): `activity`, `automationRuns`, `presence`, `mcpTokens`, `mcpAuthRequests`, `mcpClients`, `entries`, `apiTokenIndex`, `apiUsage`, `apiIdempotency`, `webhookDeliveries`, each on `expiresAt`.
- **Triggers** are bound to the database id (`database: FIRESTORE_DATABASE_ID` on every Firestore trigger, Eventarc in `eur3`). Changing the id makes the next deploy delete and re-create them (`docs/DEPLOY.md`, "The Firestore database").
- **The Firestore emulator** serves any database id of the project (`docs/architecture.md` 2.1), so the scripts can be tested with two databases locally.
- **Not checked:** whether a deleted database id can be reused at once for a restore (D3), the exact role that grants `datastore.backups.list` to the deployer service account (D4), and the price of PITR on this database. The runbook PR checks each against Google's current documentation and writes down the answer with the link.

## Data

None in Firestore. New cloud resources (owner steps): the backup bucket (O5, O6), the transfer job (O5). New repository files only.

## Rules

No change to `firestore.rules` or `storage.rules`.

## PR split

Order: plan the milestone (this spec), build in small chunks with their own tests, then a separate review pass by a different Sonnet agent before Opus reads the diff.

| PR  | Content                                                                                                                                                                                                                                                      | Branch                      | Hot spots | Review                | Depends on  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- | --------- | --------------------- | ----------- |
| 1   | `docs/runbooks/backup-and-restore.md`: what is backed up and where, RPO and RTO, the owner one-liners for O1 to O6, and one section per scenario (below). A short "Backups and restore" section in `docs/DEPLOY.md` linking to it. Docs only.                | `claude/ops5-runbook`       | none      | Opus                  | none        |
| 2   | `scripts/restore/verify-restore.mjs` and `scripts/restore/lib.mjs` (database handles from `--project`/`--database`, paging, hashing) with `scripts/restore/verify-restore.test.mjs` against the emulator (two databases).                                    | `claude/ops5-verify-script` | none      | Sonnet reviewer, Opus | none        |
| 3   | `scripts/restore/copy-subtree.mjs` (board, doc, workspace; dry run, `--apply`, `--overwrite`) with tests: copies a full board tree, skips newer target documents, never writes without `--apply`, refuses a target equal to the source, refuses `(default)`. | `claude/ops5-copy-script`   | none      | Sonnet reviewer, Opus | PR 2        |
| 4   | `.github/workflows/backup-check.yml` (nightly 05:00 UTC and on demand): newest backup age, last transfer run, monthly export. Read-only except the export.                                                                                                   | `claude/ops5-backup-check`  | none      | Opus                  | O5, O6 done |
| 5   | First restore drill, run by the lead after the owner's yes (O8); the report goes in `docs/handoff/YYYY-MM-DD-ophelia-restore-drill.md` (timings, counts, problems) and the runbook is fixed where reality differed.                                          | `claude/ops5-drill-1`       | none      | Opus                  | PRs 1 to 3  |

PR 4 changes a workflow file. This machine's GitHub token lacks the `workflow` scope (`HANDOFF.md`, 2026-11-18), so the owner runs `gh auth refresh -s workflow` first or pushes that file from the GitHub web editor.

### Runbook scenarios (PR 1)

1. **Someone deleted an item, group or board by mistake (under 30 days ago).** Restore from the in-app Trash. No backup needed.
2. **A board was purged, or a bug or migration damaged part of the data.** PITR clone or backup restore into `atrium-restore-YYYYMMDD`; `verify-restore.mjs`; `copy-subtree.mjs --board <id>` dry run, then `--apply`; restore the board's Storage prefix from soft delete or the backup bucket; delete the scratch database.
3. **The whole database is lost or corrupted.** Freeze writes (set `API_ENABLED`, `WEBHOOKS_ENABLED` and `MCP_CONNECTOR_ENABLED` to `false`; tell the family); restore into `atrium-1` (or `atrium-2` with the D3 PR); re-create TTL policies, the backup schedule, delete protection and PITR; deploy; re-check public invokers; smoke test; unfreeze.
4. **Files are gone.** Under 30 days: `gcloud storage ls --soft-deleted` then `gcloud storage restore`. Older: copy from the backup bucket.
5. **An Auth account was deleted.** The person signs in again (new uid); a script that re-links them is out of scope for v1, so the runbook gives the manual steps (re-invite to workspaces, the old uid's content stays authored by an unknown person).
6. **The Google Cloud project is lost.** Out of scope; the monthly export in the backup bucket (O6) is the only copy outside the project's databases, and the backup bucket is in the same project. Noted as a residual risk.

## Tests that must exist

- `verify-restore.test.mjs`: identical databases pass; a missing document, an extra document and a changed field are each reported; counts per collection group are right for nested subcollections (`boards/*/items/*/updates/*/replies`).
- `copy-subtree.test.mjs`: a full board tree arrives with the same ids and fields (timestamps preserved); a newer target document is skipped and reported; `--overwrite` replaces it; nothing is written without `--apply`; source equal to target, a missing source and the `(default)` database are refused; a workspace copy includes folders, members, boards and docs.
- Both scripts import `FIRESTORE_DATABASE_ID` (the repo guard `scripts/database-id.test.mjs` must stay green).

## Owner checks

- O1, O2, O4 applied: `gcloud firestore databases describe --database=atrium-1 --project=atrium-board` shows delete protection and PITR enabled; `gcloud storage buckets describe gs://atrium-board.firebasestorage.app` shows 30 days of soft delete.
- O5: the transfer job's first run succeeded and the backup bucket has the same object count.
- The first drill report is read and accepted.

## What can't be verified without the owner's account

The project-level changes (O1 to O6), the billing impact of PITR, and whether GitHub's failure email reaches the owner. Agents only have read access through the lead's signed-in `gcloud`, and read-only checks are all they run.

## Out of scope

In-app backup status page, a self-service "restore my board" button, Auth exports, cross-project copies, restoring individual fields.

## Risks

- **A restore tool writing to the live database by mistake.** Mitigated by dry run by default, refusing source equal to target, and printing the target database in every line.
- **A full restore loses the TTL policies or the backup schedule** (we already missed TTL policies once). Mitigated by the checklist in scenario 3 and the drill.
- **The monthly export contains personal data** (emails in member docs). It stays in the same project, in the EU, with a lifecycle rule (delete after 120 days). The privacy notice's retention section gains one sentence (in PR 1, through `apps/web/src/pages/privacy/privacy-content.ts` in a separate small PR if wording changes; the lead decides).

## Acceptance checks

- The runbook exists and every command in it was run at least once during the drill.
- The drill restored a backup into a scratch database, `verify-restore.mjs` matched it, `copy-subtree.mjs` brought one scratch board back into a test workspace, and the scratch database was deleted.
- The nightly check is green and fails when pointed at a database without backups (tested once by hand with `--database` set to a scratch id).
