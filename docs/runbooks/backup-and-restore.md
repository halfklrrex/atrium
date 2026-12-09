# Backup and restore runbook

Spec: `docs/specs/OPS5-backup-and-restore.md`. Owner of this document: the lead. Last checked against Google's documentation and `gcloud` 592.0.0 on 2026-11-30. **No command here has been run end to end yet**; the first restore drill (OPS5 PR 5) runs every one of them and fixes this page where reality differs.

Every command is a single line with the values filled in, so it can be pasted unchanged into bash or PowerShell. The scratch database id has a date in it (`atrium-restore-20261201`): replace the date with today's. Paste one command, wait for it to finish, read the output, then paste the next.

## 1. What is backed up, and where

| Data                   | Where it lives                                            | Copies today                                                           | Copies after the owner steps                                        |
| ---------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Firestore `atrium-1`   | Named database, `eur3`                                    | Daily scheduled backup, kept 98 days (inside Firestore, same location) | Plus point-in-time recovery (7 days) and a monthly export (step O6) |
| Files (Storage)        | Bucket `atrium-board.firebasestorage.app`, `europe-west1` | Soft delete for 7 days, no second copy                                 | Soft delete 30 days (O4) plus a daily copy to another region (O5)   |
| Firebase Auth accounts | Firebase Auth                                             | None (not part of any Firestore backup)                                | Not backed up in v1 (O7), see scenario 5                            |
| In-app Trash           | Soft-deleted records in Firestore                         | Purged after 30 days by `purgeTrash` (daily, 02:00 UTC)                | Unchanged. It is always the first recovery path.                    |
| Code, rules, indexes   | GitHub, `main`                                            | Git history                                                            | Unchanged. A deploy puts rules, indexes and functions back.         |

Targets (owner decision O9, recommended defaults):

- **RPO** (data you could lose): minutes once point-in-time recovery is on (O2), otherwise up to 24 hours.
- **RTO** (time to be back): 4 hours for a whole-database loss, 1 hour for one board.

## 2. Owner steps (one-time, project changes)

Agents never run these. The owner runs them, signed in as a project Owner (`gcloud auth login`). Each is safe to run once; the check command after it shows the result.

### O1. Delete protection on `atrium-1` (free)

```
gcloud firestore databases update --database=atrium-1 --delete-protection --project=atrium-board
```

Check: `gcloud firestore databases describe --database=atrium-1 --project=atrium-board` shows `deleteProtectionState: DELETE_PROTECTION_ENABLED`. To delete the database on purpose later, first run the same command with `--no-delete-protection`.

### O2. Point-in-time recovery (7 days of versions; the extra storage is charged)

```
gcloud firestore databases update --database=atrium-1 --enable-pitr --project=atrium-board
```

Check: the describe command above shows `pointInTimeRecoveryEnablement: POINT_IN_TIME_RECOVERY_ENABLED`. Google's page on PITR says the gcloud flag works "only at creation time" and that the console does it for an existing database (Firestore, the database, **Disaster Recovery**, Edit, **Enable point-in-time recovery**). The local `gcloud` 592 help lists `--enable-pitr` on `databases update`, so try the command first and use the console if it refuses. Look at the billing page a week later: the database is small, so the cost should be small.

### O3. Daily backup schedule

Already on (98 days of retention). Nothing to do. Check: `gcloud firestore backups schedules list --database=atrium-1 --project=atrium-board`.

### O4. Storage soft delete: 7 days to 30 days (cost negligible at about 4 MB)

```
gcloud storage buckets update gs://atrium-board.firebasestorage.app --soft-delete-duration=30d
```

Check: `gcloud storage buckets describe gs://atrium-board.firebasestorage.app --format="value(soft_delete_policy)"` shows a retention of `2592000s`.

### O5. A second copy of the files in another region (Storage Transfer Service, daily)

```
gcloud services enable storagetransfer.googleapis.com --project=atrium-board
```

```
gcloud storage buckets create gs://atrium-board-files-backup --project=atrium-board --location=europe-west4 --uniform-bucket-level-access --public-access-prevention --soft-delete-duration=30d
```

Let the transfer service's own account read the files bucket and write the backup bucket (this adds the missing grants and nothing else):

```
gcloud transfer authorize --add-missing --project=atrium-board
```

If that command asks for a source and destination, follow its prompt; the bindings it needs are `roles/storage.objectViewer` plus `roles/storage.legacyBucketReader` on the files bucket and `roles/storage.objectAdmin` plus `roles/storage.legacyBucketReader` on the backup bucket, for the service account named `project-392437318549@storage-transfer-service.iam.gserviceaccount.com` (confirm the exact name in the command's output; it is derived from the project number).

Create the daily job (it copies new and changed files and **does not delete** anything from the backup bucket, which is what we want):

```
gcloud transfer jobs create gs://atrium-board.firebasestorage.app gs://atrium-board-files-backup --name=atrium-files-daily --description="Daily copy of the Atrium files bucket" --schedule-repeats-every=1d --overwrite-when=different --project=atrium-board
```

Check: `gcloud transfer jobs list --project=atrium-board` shows the job. After its first run: `gcloud transfer operations list --job-names=atrium-files-daily --project=atrium-board` shows `SUCCESS`, and `gcloud storage ls gs://atrium-board-files-backup/**` lists the same number of objects as the files bucket. Not verified: the exact flags above were read from `gcloud` help only, and the first run is part of the drill.

### O6. A monthly Firestore export (a plain copy that survives a deleted database)

Scheduled backups live inside Firestore; an export is a file copy in a bucket. Google's export page says to create the bucket "in a location near your Firestore database location" and does not say what is required for the multi-region `eur3`. Use the EU multi-region and let the first export tell us:

```
gcloud storage buckets create gs://atrium-board-firestore-exports --project=atrium-board --location=eu --uniform-bucket-level-access --public-access-prevention
```

Delete exports after 120 days (they hold personal data, such as member emails). Save this as `lifecycle.json`:

```
{"rule":[{"action":{"type":"Delete"},"condition":{"age":120}}]}
```

```
gcloud storage buckets update gs://atrium-board-firestore-exports --lifecycle-file=lifecycle.json
```

First export by hand (to prove it works; the nightly workflow in OPS5 PR 4 will do it monthly):

```
gcloud firestore export gs://atrium-board-firestore-exports/manual-20261201 --database=atrium-1 --project=atrium-board
```

If the command fails naming a bucket location problem, create the bucket in the location the error names and run it again. The deployer service account later needs `roles/datastore.importExportAdmin` and `roles/storage.objectAdmin` on that bucket, and `roles/datastore.backupsViewer` for the daily check (PR 4 lists the grants).

### O7 and O8 (decisions, no command)

- **O7, Auth:** not backed up in v1. See scenario 5.
- **O8, the restore drill:** the lead runs it every quarter, after asking the owner on monday (Actionable = Yes). It creates a temporary database, so it changes the project briefly and costs a little.

## 3. Who to ask and what to freeze

- Anything that changes the project (restore, delete, IAM, export) is run by the owner or by the lead with the owner's yes. Agents never run these on their own.
- Before a **whole-database** restore, stop writes. In `functions/.env.atrium-board` set `API_ENABLED=false`, `WEBHOOKS_ENABLED=false` and `MCP_CONNECTOR_ENABLED=false` in one PR (about 10 minutes to deploy), and tell the family the app is read-only or down.

## 4. Scenarios

### Scenario 1: someone deleted an item, group or board by mistake (less than 30 days ago)

Use the in-app **Trash** (restore the record there). No backup is needed. If it is more than 30 days ago, `purgeTrash` has removed it: go to scenario 2.

### Scenario 2: a board was purged, or a bug or migration damaged part of the data

Never restore in place. Firestore always restores into a **new** database, so we restore into a scratch one and copy only what is needed back.

1. **Pick the moment.** If the damage is within 7 days and PITR is on (O2), clone at a minute just before it (UTC, minute granularity):

   ```
   gcloud firestore databases clone --source-database=projects/atrium-board/databases/atrium-1 --snapshot-time=2026-12-01T09:30:00Z --destination-database=atrium-restore-20261201 --project=atrium-board
   ```

   Otherwise list the backups and restore the newest one from before the damage (`snapshotTime` in the list):

   ```
   gcloud firestore backups list --location=eur3 --format="table(name, database, snapshotTime, state)" --project=atrium-board
   ```

   ```
   gcloud firestore databases restore --source-backup=projects/atrium-board/locations/eur3/backups/BACKUP_ID --destination-database=atrium-restore-20261201 --project=atrium-board
   ```

   Replace `BACKUP_ID` with the last part of the `name` column. Both commands run for a few minutes. The database id may not be one that is already in use.

2. **Verify the scratch database** against the live one (read-only). It prints document counts per collection group and a content check of a sample. Documents written after the snapshot show up as a small, expected difference; use `--tolerance` to allow a few.

   ```
   pnpm exec tsx scripts/restore/verify-restore.mjs --project atrium-board --source atrium-1 --target atrium-restore-20261201
   ```

3. **Copy the board back.** It is a dry run unless `--apply` is added, and it never overwrites a document that is newer in the target unless `--overwrite` is added. Read the dry-run output (what would be created, updated and skipped) before applying.

   ```
   pnpm exec tsx scripts/restore/copy-subtree.mjs --project atrium-board --source atrium-restore-20261201 --target atrium-1 --board BOARD_ID
   ```

   ```
   pnpm exec tsx scripts/restore/copy-subtree.mjs --project atrium-board --source atrium-restore-20261201 --target atrium-1 --board BOARD_ID --apply
   ```

   `--doc DOC_ID` copies one doc, and `--workspace WORKSPACE_ID` copies a workspace with its folders, members, boards and docs. The script refuses a target equal to the source and refuses the project's unused legacy database.

4. **Files of that board** (`boards/BOARD_ID/`): see scenario 4.
5. **Check the board in the app**, then delete the scratch database (turn delete protection off on the scratch database first only if it was created with it):

   ```
   gcloud firestore databases delete --database=atrium-restore-20261201 --project=atrium-board
   ```

### Scenario 3: the whole database is lost or corrupted

1. **Freeze writes** (section 3) and tell the family.
2. **Restore into a new database.** If `atrium-1` was deleted, restore straight into the id `atrium-1` (no code change). Not verified: Google's backup page does not say whether a deleted database id can be reused at once. If it cannot, or if `atrium-1` still exists but is corrupted, restore into `atrium-2` and change the id in code (step 4).

   ```
   gcloud firestore databases restore --source-backup=projects/atrium-board/locations/eur3/backups/BACKUP_ID --destination-database=atrium-1 --project=atrium-board
   ```

   For loss inside the last 7 days with PITR on, clone instead (`databases clone`, as in scenario 2). If only the monthly export exists (no backup, no PITR), import it into a freshly created database: `gcloud firestore import gs://atrium-board-firestore-exports/EXPORT_PREFIX --database=atrium-1 --project=atrium-board`.

3. **Re-create what a new database does not bring with it:**
   - **TTL policies** (16, each on `expiresAt`): `activity`, `automationRuns`, `presence`, `mcpTokens`, `mcpAuthRequests`, `mcpClients`, `entries`, `apiTokenIndex`, `apiUsage`, `apiIdempotency`, `webhookDeliveries`, `friendRequests`, `friendRequestStates`, `friendRequestCooldowns`, `sentFriendRequests`, `friendRequestJobs`. For each one:
     ```
     gcloud firestore fields ttls update expiresAt --collection-group=activity --enable-ttl --database=atrium-1 --project=atrium-board
     ```
     (repeat with each collection group name in place of `activity`; `gcloud firestore fields ttls list --database=atrium-1 --project=atrium-board` must then show 11 ACTIVE.)
   - **The daily backup schedule** (98 days):
     ```
     gcloud firestore backups schedules create --database=atrium-1 --recurrence=daily --retention=98d --project=atrium-board
     ```
   - **Delete protection** (O1) and **PITR** (O2): run those commands again.
4. **Only if the id changed:** open a PR that changes `FIRESTORE_DATABASE_ID` in `packages/shared/src/firebase-env.ts` and the `database` entry in `firebase.json` together (`scripts/database-id.test.mjs` keeps them equal). The deploy then moves rules, indexes and triggers; changing the id makes the next deploy delete and re-create the Firestore triggers (see `docs/DEPLOY.md`, "The Firestore database").
5. **Deploy and check.** Merge to `main` (or re-run the deploy workflow), then re-check the public invokers (`docs/DEPLOY.md`, "Troubleshooting": a failed first deploy can leave a callable without its public invoker binding) and run the smoke test: sign in, open a board, edit a cell, upload a file.
6. **Verify the data** with `verify-restore.mjs` against the scratch copy or the backup you used, then **unfreeze** (undo section 3's flags in a PR).
7. **Files** are separate: they are not in Firestore. Check scenario 4 if any are missing.

### Scenario 4: files are gone

Object paths are the database's references (`boards/BOARD_ID/...`, `docs/DOC_ID/images/...`), so restored files line up with restored documents. `purgeTrash` and `purgeOrphanUploads` delete files on purpose, so a missing file may be an expected purge: check the board's Trash first.

1. **Less than 30 days ago (after O4; 7 days before it):** list what soft delete still holds, then restore it.

   ```
   gcloud storage ls --soft-deleted --recursive gs://atrium-board.firebasestorage.app/boards/BOARD_ID/
   ```

   ```
   gcloud storage restore --all-versions gs://atrium-board.firebasestorage.app/boards/BOARD_ID/**
   ```

2. **Older, or the bucket is gone:** copy from the backup bucket (O5). It never deletes, so it still holds files that were removed from the live bucket after the last daily run.

   ```
   gcloud storage cp --recursive gs://atrium-board-files-backup/boards/BOARD_ID gs://atrium-board.firebasestorage.app/boards/
   ```

3. Open the board and check that the files open. Download links are signed on demand, so no document needs to change.

### Scenario 5: an Auth account was deleted

Auth is not backed up (O7). People sign in with Google. If an account was deleted, the person signs in again and gets a **new uid**. What that means:

- Their old content stays in the database, authored by the old uid (shown as an unknown person).
- The new uid has a new personal workspace and no access to the old workspaces. A workspace owner or admin re-invites them (Members dialog, by their Google email, which is how invites are matched).
- A script that moves their old content to the new uid is out of scope for v1. If the owner wants one, it is a separate item.

An admin should be careful with the Firebase console: deleting a user there is the only way this happens, so it is a deliberate action.

### Scenario 6: the Google Cloud project is lost

Out of scope. The monthly export (O6) is the only copy outside the databases, and its bucket is in the same project. This is a known residual risk. If the owner wants protection, the cheapest next step is to copy the export bucket to another project by hand once in a while.

## The backup check (weekly, read-only)

`backup-check.workflow.yml.txt` in this folder is a GitHub Actions workflow that checks the backup setup every Monday at 05:00 UTC (and on demand): a backup schedule exists, the newest READY backup of `atrium-1` is under 30 hours old, point-in-time recovery and delete protection are on, and the files bucket keeps deleted files for at least 30 days. It only reads. It signs in the same way as `deploy.yml` (Workload Identity Federation and the repo variables `GCP_WIF_PROVIDER` and `GCP_DEPLOY_SERVICE_ACCOUNT`), so there is no new secret. A red run emails you through GitHub. It is a `.txt` here because the agents' token cannot push files under `.github/workflows`. It is **red until you have run O1, O2 and O4**; that is the point.

### Paste it into GitHub

1. Open the file in the repository on GitHub: `docs/runbooks/backup-check.workflow.yml.txt`, then click the copy button (Copy raw file).
2. Go to the repository's **Add file**, **Create new file**. In the name box type `.github/workflows/backup-check.yml` (typing the slashes creates the folders).
3. Paste, then **Commit changes** on a new branch and open the pull request. Merge it (a workflow-only change runs CI; the deploy will run once too).
4. Open **Actions**, **Backup check**, **Run workflow** to run it once by hand and read the result.

### Grant the service account its read-only roles

The workflow signs in as the deployer service account (the value of the repo variable `GCP_DEPLOY_SERVICE_ACCOUNT`; replace `DEPLOYER_SA` below with that full email). It needs these read-only roles on top of what it has for deploying. Run them yourself, signed in as a project Owner. Agents never run them.

```
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:DEPLOYER_SA" --role="roles/datastore.viewer" --condition=None
```

```
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:DEPLOYER_SA" --role="roles/datastore.backupsViewer" --condition=None
```

```
gcloud storage buckets add-iam-policy-binding gs://atrium-board.firebasestorage.app --member="serviceAccount:DEPLOYER_SA" --role="roles/storage.legacyBucketReader"
```

- `roles/datastore.viewer` lets it read the database settings (PITR, delete protection).
- `roles/datastore.backupsViewer` lets it list backups. If the "Daily backup schedule exists" step then fails with a permission error naming `datastore.backupSchedules.list`, also grant `roles/datastore.backupSchedulesViewer` the same way.
- `roles/storage.legacyBucketReader` on the one bucket lets it read the bucket's settings (soft delete) and nothing else.

Not verified: the workflow and these roles were written from Google's documentation and `gcloud` help, never run, and the deployer account may already hold some of them. The first manual run is the test; fix the file here if a step's JSON field names differ from what `jq` expects. The files-copy (O5) and monthly export (O6) checks from the spec are not in this version; add them after those steps exist.

## 5. After any restore

- Delete the scratch database (`databases delete`, scenario 2 step 5) so it does not cost money or keep personal data longer than needed.
- Note what happened and how long it took in `docs/handoff/YYYY-MM-DD-<agent>-restore.md`, and fix this runbook where it was wrong.
- If real data was lost, tell the affected people plainly what is missing.

## 6. The quarterly restore drill

Run by the lead, after the owner says yes on monday. Steps: restore the newest backup into `atrium-restore-YYYYMMDD` (scenario 2 step 1), run `verify-restore.mjs`, copy one scratch board into a test workspace with `copy-subtree.mjs` (dry run, then `--apply`), restore one soft-deleted file (scenario 4), delete the scratch database, and write the report with timings and counts. Every command on this page must have been run at least once by the first drill.
