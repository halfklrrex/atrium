# Deploying Atrium

Merging to `main` deploys to Firebase project `atrium-board` automatically. The workflow is `.github/workflows/deploy.yml`. It re-runs lint, typecheck, unit tests and build, signs in to Google Cloud with **Workload Identity Federation** (no JSON keys anywhere), then runs `pnpm exec firebase deploy --project atrium-board --non-interactive --force`.

Until you finish the one-time setup below, the workflow is harmless: it sees that the repo variable `GCP_WIF_PROVIDER` is empty, prints a notice and exits successfully without deploying.

## What you need

- The `gcloud` CLI, signed in as a project Owner of `atrium-board` (`gcloud auth login`).
- The `gh` CLI, signed in as an admin of `halfklrrex/atrium` (`gh auth login`).
- Known values used below: project `atrium-board`, project number `392437318549`, repo `halfklrrex/atrium`, compute default service account `392437318549-compute@developer.gserviceaccount.com`.

## How to run the commands

Every command below is a single line with the values filled in, so you can paste the blocks unchanged into Windows PowerShell or bash. There are no shell variables and no line continuations. Paste a block and let it finish before pasting the next. If a command fails, stop and read the error; do not carry on.

## 1. Enable the APIs the login needs

Workload Identity Federation uses the Security Token Service and IAM Credentials APIs. The Firebase CLI also calls Resource Manager and IAM while deploying.

```
gcloud services enable iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com cloudresourcemanager.googleapis.com --project=atrium-board
```

## 2. Create the deployer service account

```
gcloud iam service-accounts create github-deployer --display-name="GitHub Actions deployer" --project=atrium-board
```

This creates `github-deployer@atrium-board.iam.gserviceaccount.com`.

## 3. Grant it the roles a full `firebase deploy` needs

Project-level roles:

```
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/firebasehosting.admin" --condition=None
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/firebaserules.admin" --condition=None
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/datastore.indexAdmin" --condition=None
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/cloudfunctions.admin" --condition=None
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/run.admin" --condition=None
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/artifactregistry.admin" --condition=None
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/cloudbuild.builds.editor" --condition=None
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/serviceusage.serviceUsageConsumer" --condition=None
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/firebase.viewer" --condition=None
```

Permission to act as the runtime service account. Gen 2 functions run as the compute default service account, so the deployer must be allowed to "act as" it. This binding is on that one service account, not on the project:

```
gcloud iam service-accounts add-iam-policy-binding 392437318549-compute@developer.gserviceaccount.com --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/iam.serviceAccountUser" --project=atrium-board
```

The Firebase CLI also checks `actAs` on the App Engine default service account before deploying functions, even though Atrium's functions don't run as it. Confirmed on the first real deploy (2026-10-24), so this binding is required:

```
gcloud iam service-accounts add-iam-policy-binding atrium-board@appspot.gserviceaccount.com --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/iam.serviceAccountUser" --project=atrium-board
```

**Status:** this setup was completed on 2026-10-24 and the first deploy-on-merge run succeeded. The role list above is now verified for Hosting, Firestore rules and indexes, Storage rules and the callable function.

### Why each role

| Role                                             | Used for                                                                                                              |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `roles/firebasehosting.admin`                    | Create Hosting versions, upload files, release to the `atrium-workboards` and `atrium-board` sites                    |
| `roles/firebaserules.admin`                      | Release Firestore and Storage security rules (`firebaserules.*` permissions)                                          |
| `roles/datastore.indexAdmin`                     | Deploy `firestore.indexes.json`                                                                                       |
| `roles/cloudfunctions.admin`                     | Create and update Cloud Functions (including setting the public invoker binding on a new callable)                    |
| `roles/run.admin`                                | 2nd gen functions are Cloud Run services; the deploy updates the service and its IAM policy                           |
| `roles/artifactregistry.admin`                   | Function build images live in Artifact Registry; the `--force` flag also lets the deploy set the image cleanup policy |
| `roles/cloudbuild.builds.editor`                 | Start the Cloud Build job that builds each function                                                                   |
| `roles/serviceusage.serviceUsageConsumer`        | Use the project for API calls and check that required APIs are enabled                                                |
| `roles/firebase.viewer`                          | Read project metadata (default bucket, sites, web apps) that the CLI looks up before releasing                        |
| `roles/iam.serviceAccountUser` on the compute SA | Lets the deployer attach the runtime service account to a function (`iam.serviceAccounts.actAs`)                      |

### Sources and caveats

- Firebase documents that deploying functions needs both Cloud Functions Admin and Service Account User: https://firebase.google.com/docs/functions/manage-functions (delegating deployment).
- Firebase's own permission reference says Hosting access is controlled with Firebase Hosting Admin or Firebase Develop Admin, and lists the `firebaserules.*` permissions used for Firestore and Storage rules: https://firebase.google.com/docs/projects/iam/permissions
- The "acting as the default compute and App Engine service accounts" requirement for CI deploys, and the extra role `roles/cloudscheduler.admin` for scheduled functions, are described in community reports, for example https://github.com/Omega-JS-Stack/omega/issues/878.
- The role set for a Workload Identity Federation deploy (hosting admin, functions admin, Cloud Build editor, Service Account User on the runtime account) matches https://oneuptime.com/blog/post/2026-02-17-how-to-fix-firebase-deploy-failures-caused-by-workload-identity-federation-issues/view.
- Google does not publish one authoritative "minimum roles for `firebase deploy`" list. The list above was built from those sources and from what Atrium deploys today (Hosting, Firestore rules and indexes, Storage rules, one callable function). **It has not been exercised against a real deploy.** If the first run fails with a `403` or `Permission ... denied`, the error names the missing permission. Grant the role that contains it and re-run the workflow (step 7).
- `roles/firebase.admin` would cover most of the gaps in one go, but it is broader than this list, so only use it as a last resort.

### Roles to add later

Add these only when Atrium starts using the matching feature; a deploy that includes it will fail with a permission error until you do:

- Scheduled functions (`onSchedule`): `roles/cloudscheduler.admin`.
- Firestore, Storage or Auth event-triggered functions (Eventarc): `roles/eventarc.admin` plus the project setup in "Firestore-triggered functions" below.
- Functions that use secrets (`defineSecret`): `roles/secretmanager.admin` (or `roles/secretmanager.viewer` plus access on the specific secrets).

#### Firestore-triggered functions (Eventarc)

Needed before the first merge that deploys `onBoardColumnsWritten` (FW1), the first Firestore-triggered function. A 2nd-gen Firestore trigger is an Eventarc trigger on one database; Atrium's is the named database `atrium-1` (the trigger declares `database: FIRESTORE_DATABASE_ID`; without it the trigger would watch `(default)`). The deploy fails until the owner has run this once. All commands are single lines for `gcloud`, run as a project Owner. They are safe to repeat.

What was checked (firebase-tools 15.34.1 in this repo, `lib/deploy/functions/checkIam.js`, `prepare.js` and `services/firestore.js`; Eventarc access-control docs; role contents read with `gcloud iam roles describe`):

- On the first deploy that contains an event-triggered function, `firebase deploy` wants three **project-level** bindings: `roles/iam.serviceAccountTokenCreator` for the Pub/Sub service agent, and `roles/run.invoker` and `roles/eventarc.eventReceiver` for the runtime service account (the compute default one). If any is missing it tries to add it itself, which needs `resourcemanager.projects.setIamPolicy`. The `github-deployer` roles from step 3 don't include that (`roles/firebase.viewer` can read the policy but not set it), so the deploy would stop with "We failed to modify the IAM policy for the project". Granting the three bindings up front makes the deploy find nothing to change.
- Creating the Eventarc trigger runs as the deployer. `roles/eventarc.admin` contains `eventarc.triggers.create`, `eventarc.triggers.update` and `eventarc.triggers.get`. The deployer already has `roles/iam.serviceAccountUser` on the compute service account, which is the trigger's service account.
- The deploy also reads the Firestore database (`datastore.databases.getMetadata`, which `roles/firebase.viewer` has) and refuses a trigger whose region differs from the database. Atrium's database `atrium-1` is in `eur3`, so the Eventarc trigger is created in `eur3` and the function itself runs in `europe-west1` (firebase-tools maps `eur3` to `europe-west1`). Nothing to configure.
- Every 2nd-gen deploy already enables `eventarc.googleapis.com` and `pubsub.googleapis.com` and generates their service identities, so they are probably on already. The deployer can't enable APIs (no `serviceusage.services.enable`), so step 1 makes sure.

1. Enable the APIs (a no-op when they are already on):

```
gcloud services enable eventarc.googleapis.com pubsub.googleapis.com run.googleapis.com --project=atrium-board
```

2. Create the Pub/Sub and Eventarc service agents (a no-op when they exist; the bindings below need the Pub/Sub one to exist). The first command may offer to install the `beta` component of gcloud:

```
gcloud beta services identity create --service=pubsub.googleapis.com --project=atrium-board
gcloud beta services identity create --service=eventarc.googleapis.com --project=atrium-board
```

3. Let the deployer create Eventarc triggers:

```
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:github-deployer@atrium-board.iam.gserviceaccount.com" --role="roles/eventarc.admin" --condition=None
```

4. Let the Pub/Sub service agent create tokens (`service-<project number>@gcp-sa-pubsub.iam.gserviceaccount.com`; Google grants it by default for projects that enabled Pub/Sub after 2021-04-08, so this is usually already there):

```
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:service-392437318549@gcp-sa-pubsub.iam.gserviceaccount.com" --role="roles/iam.serviceAccountTokenCreator" --condition=None
```

5. Let the runtime service account (the compute default one, which receives the events) receive Eventarc events and be invoked by Eventarc:

```
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:392437318549-compute@developer.gserviceaccount.com" --role="roles/eventarc.eventReceiver" --condition=None
gcloud projects add-iam-policy-binding atrium-board --member="serviceAccount:392437318549-compute@developer.gserviceaccount.com" --role="roles/run.invoker" --condition=None
```

Check the result (read-only; each prints the roles the principal holds on the project, and the five roles above must show up across the three accounts):

```
gcloud projects get-iam-policy atrium-board --flatten="bindings[].members" --filter="bindings.members:github-deployer@atrium-board.iam.gserviceaccount.com AND bindings.role:roles/eventarc.admin" --format="value(bindings.role)"
gcloud projects get-iam-policy atrium-board --flatten="bindings[].members" --filter="bindings.members:gcp-sa-pubsub AND bindings.role:roles/iam.serviceAccountTokenCreator" --format="value(bindings.members)"
gcloud projects get-iam-policy atrium-board --flatten="bindings[].members" --filter="bindings.members:392437318549-compute@developer.gserviceaccount.com AND (bindings.role:roles/eventarc.eventReceiver OR bindings.role:roles/run.invoker)" --format="value(bindings.role)"
```

IAM changes can take a few minutes to propagate, so if the first deploy after this fails with a permission error, wait and re-run the workflow before changing anything. After the first successful deploy, the trigger also backfills `derivedColumnIds` on each board the next time that board is written. The owner runs the one-off backfill of all boards (`scripts/migrations/2026-10-backfill-derived-column-ids.mjs`, see `docs/architecture.md` section 6.2) after the deploy.

## 4. Create the Workload Identity pool and the GitHub provider

```
gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions" --project=atrium-board
gcloud iam workload-identity-pools providers create-oidc github-actions --workload-identity-pool=github --location=global --issuer-uri="https://token.actions.githubusercontent.com" --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" --attribute-condition="assertion.repository=='halfklrrex/atrium'" --project=atrium-board
```

The attribute condition (`assertion.repository == "halfklrrex/atrium"`) makes the provider reject tokens from any other repository. It is written with single quotes inside the double quotes so it pastes the same way in PowerShell and bash.

Optional hardening: to also accept tokens only from the `main` branch, replace the condition with `"assertion.repository=='halfklrrex/atrium' && assertion.ref=='refs/heads/main'"` (use `providers update-oidc` instead of `create-oidc`). The workflow already refuses to deploy from any other branch, so this is a second lock, not a requirement.

## 5. Let the repo impersonate the service account

```
gcloud iam service-accounts add-iam-policy-binding github-deployer@atrium-board.iam.gserviceaccount.com --role="roles/iam.workloadIdentityUser" --member="principalSet://iam.googleapis.com/projects/392437318549/locations/global/workloadIdentityPools/github/attribute.repository/halfklrrex/atrium" --project=atrium-board
```

## 6. Set the two repo variables

These are repo **variables**, not secrets: neither value is sensitive.

```
gh variable set GCP_WIF_PROVIDER --repo halfklrrex/atrium --body "projects/392437318549/locations/global/workloadIdentityPools/github/providers/github-actions"
gh variable set GCP_DEPLOY_SERVICE_ACCOUNT --repo halfklrrex/atrium --body "github-deployer@atrium-board.iam.gserviceaccount.com"
```

Check the provider path matches what Google has:

```
gcloud iam workload-identity-pools providers describe github-actions --workload-identity-pool=github --location=global --project=atrium-board --format="value(name)"
```

The printed name must equal the `GCP_WIF_PROVIDER` value above.

## 7. Try it

Run the workflow by hand from `main` and watch it:

```
gh workflow run deploy.yml --repo halfklrrex/atrium --ref main
gh run list --workflow=deploy.yml --repo halfklrrex/atrium --limit 3
gh run watch --repo halfklrrex/atrium
```

IAM changes can take a minute or two to propagate, so if the first run fails on authentication, wait and re-run before changing anything. From then on, every merge to `main` deploys.

## Day to day

- Merge a PR and the deploy starts by itself. Deploys run one at a time and a running deploy is never cancelled; later merges queue behind it.
- A broken `main` (failing lint, typecheck, tests or build) does not deploy.
- To roll back, revert the bad commit on `main` (the revert deploys), or for Hosting alone use the Firebase console's release history.
- A manual `pnpm exec firebase deploy --project atrium-board` from a laptop is for emergencies only, for example when the workflow is down and a fix must ship now. It deploys whatever is in that folder, merged or not, so check `git status` and the branch first.

## Storage & Signed URLs (P2 Files Column)

File access in Atrium is mediated via Cloud Functions generating short-lived V4 signed URLs (`requestFileUpload`, `getFileDownloadUrl`). To generate V4 signed URLs without external service account keys, the Cloud Functions runtime service account (`392437318549-compute@developer.gserviceaccount.com`) requires permission to sign blobs (`roles/iam.serviceAccountTokenCreator` on itself) and object administration on the Firebase Storage bucket only (`roles/storage.objectAdmin` on `gs://atrium-board.firebasestorage.app`, not on the project). Both granted by the owner on 2026-10-25.

```
gcloud iam service-accounts add-iam-policy-binding 392437318549-compute@developer.gserviceaccount.com --member="serviceAccount:392437318549-compute@developer.gserviceaccount.com" --role="roles/iam.serviceAccountTokenCreator" --project=atrium-board
gcloud storage buckets add-iam-policy-binding gs://atrium-board.firebasestorage.app --member="serviceAccount:392437318549-compute@developer.gserviceaccount.com" --role="roles/storage.objectAdmin"
```

## Troubleshooting

| Symptom                                                                      | Likely cause and fix                                                                                |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Run shows the notice "Deploy skipped ... GCP_WIF_PROVIDER is not set"        | Step 6 not done, or the variable was set on a different repo                                        |
| `Unable to acquire impersonated credentials` or `Permission denied` on login | Step 5 binding missing or the repo name in it is wrong; wait a minute for IAM to propagate          |
| `The given credential is rejected by the attribute condition`                | The token came from another repo or branch than the provider condition allows (step 4)              |
| `403` naming a permission during `firebase deploy`                           | A role is missing (step 3 and the sources above); grant the role that contains the named permission |
| `Caller does not have permission iam.serviceAccounts.actAs`                  | The `roles/iam.serviceAccountUser` binding on the compute service account is missing                |

## The Firestore database (`atrium-1`)

Atrium's data lives in the **named** Firestore database `atrium-1` (`eur3`, scheduled backups on), not in the project's `(default)` database (`nam5`, unused legacy, left untouched). The id comes from `FIRESTORE_DATABASE_ID` in `packages/shared/src/firebase-env.ts`; `firebase.json` repeats it, in the array form of `firestore`.

What a deploy does for it (read from firebase-tools 15.34.1: `firestore/fsConfig.js`, `deploy/functions/services/firestore.js`, `deploy/functions/triggerRegionHelper.js`, `deploy/functions/release/planner.js`):

- **Rules and indexes** are released to `atrium-1` only (`firebase.json` lists that one database). The deployer's roles (`roles/firebaserules.admin`, `roles/datastore.indexAdmin`) are project-level, so they cover named databases too. The database must already exist (the owner created it).
- **`onBoardColumnsWritten`** declares `database: FIRESTORE_DATABASE_ID`. The Cloud Function runs in `europe-west1`. firebase-tools looks the database up (`getDatabase`), takes its `locationId` (`eur3`) as the Eventarc trigger region and sends it to the Functions API as `triggerRegion: eur3`. It only refuses a trigger whose region was set explicitly and differs from the database location, and ours is not set.
- **First deploy after the switch:** the existing trigger was created for `(default)` in `nam5`, so its trigger region changes (`nam5` to `eur3`). `planner.js` (`changedTriggerRegion`) treats that as a change that needs a **delete and re-create** of the function. The deploy does it by itself; there is a short gap without the trigger. The old `(default)` database keeps no live trigger.
- The CI deploy command is unchanged (`firebase deploy --project atrium-board --non-interactive --force`).

`firebase deploy --only firestore --dry-run --project atrium-board` works with the array form: with `--debug` it shows the CLI reading `databases/atrium-1` (location `eur3`, backups on) and compiling `firestore.rules`, and it releases nothing. The function trigger part was confirmed from the source above, not by a deploy.

**Storage rules can't read this database.** `firestore.get()` / `firestore.exists()` in `storage.rules` only reach the `(default)` database; see `docs/architecture.md` section 2.1 for what that means for file uploads.

### Right after the merge (Ophelia, as lead)

The data in `atrium-1` starts empty. Once the deploy (rules, indexes, functions) has finished:

1. The owner signs in again. `bootstrapUser` creates the user and the first workspace in `atrium-1`.
2. Backfill `derivedColumnIds` (dry run first, then `--apply`): `pnpm exec tsx scripts/migrations/2026-10-backfill-derived-column-ids.mjs --project atrium-board`.
3. Re-seed the showcase with the new workspace id and owner uid (dry run first, then `--yes`): `pnpm showcase --project atrium-board --workspace <workspaceId> --owner <ownerUid>`.

Both scripts target `atrium-1` by default; `--database <id>` overrides it.

## Backups and restore (OPS5)

`atrium-1` has a daily scheduled backup (98 days). The owner steps that add delete protection, point-in-time recovery, 30 days of Storage soft delete, a second copy of the files and a monthly export, and the step-by-step recovery for every kind of loss (deleted board, damaged data, lost database, lost files, deleted Auth account), are in `docs/runbooks/backup-and-restore.md`. A restore always goes into a new database first; `scripts/restore/verify-restore.mjs` and `scripts/restore/copy-subtree.mjs` (dry run by default) check it and copy a board, doc or workspace back. A new database does not bring its TTL policies, backup schedule, delete protection or PITR with it: the runbook lists them.

## The hosted MCP connector (OPS4)

The hosted connector is the Cloud Function `mcp` (`europe-west1`) behind Hosting rewrites on the canonical site (`https://atrium-workboards.web.app/mcp`). The normal deploy on merge ships the function (public invoker), the rewrites, the rules and the callables, with **no new IAM roles, secrets or schedulers**. It was deployed **disabled** first and **enabled on 2026-11-11** (`MCP_CONNECTOR_ENABLED=true` in `functions/.env.atrium-board`; `false` makes every route answer `503 {"error":"connector_disabled"}`). User docs: `docs/mcp-connector.md`; spec: `docs/specs/OPS4-hosted-mcp-connector.md` (section 11 and 12).

### Owner steps after the first deploy (single-line `gcloud`, project `atrium-board`, database `atrium-1`)

1. **TTL policies** so expired tokens, sign-in requests, clients and audit entries are removed. On 2026-11-11 only `activity`, `automationRuns` and `presence` had a TTL policy, so the `entries` collection group (audit entries under `system/mcpAudit`) had none. Run each once (`--enable-ttl` is required; deletion lags up to about a day; the code also checks `expiresAt` itself). On 2026-11-11 the policies for `mcpTokens`, `mcpAuthRequests`, `mcpClients` and `entries` were created (state CREATING, then ACTIVE):

```
gcloud firestore fields ttls update expiresAt --collection-group=mcpTokens --enable-ttl --database=atrium-1 --project=atrium-board
gcloud firestore fields ttls update expiresAt --collection-group=mcpAuthRequests --enable-ttl --database=atrium-1 --project=atrium-board
gcloud firestore fields ttls update expiresAt --collection-group=mcpClients --enable-ttl --database=atrium-1 --project=atrium-board
gcloud firestore fields ttls update expiresAt --collection-group=entries --enable-ttl --database=atrium-1 --project=atrium-board
```

Check `gcloud firestore fields ttls list --database=atrium-1 --project=atrium-board` before running the last one, in case another feature has since claimed `entries`: a collection group has one TTL field, and `system/accountAudit/entries` and `inboxAudit/*/entries` share that name, so they get the same policy (their documents have no `expiresAt`, so nothing in them is deleted).

2. **Invoker binding.** The output must list `allUsers` with `roles/run.invoker`. If a failed first deploy left it off, delete the function and redeploy (the AGENTS.md deploy gotcha).

```
gcloud run services get-iam-policy mcp --region=europe-west1 --project=atrium-board
```

3. **Smoke test while disabled.** Both answer `503` with `{"error":"connector_disabled"}`:

```
curl -i https://atrium-workboards.web.app/.well-known/oauth-protected-resource/mcp
curl -i -X POST https://atrium-workboards.web.app/mcp
```

4. **Enable.** Merge the enable PR (it sets `MCP_CONNECTOR_ENABLED=true`). Then the first curl returns `200` with the resource metadata, and the second returns `401` with a `WWW-Authenticate: Bearer resource_metadata="https://atrium-workboards.web.app/.well-known/oauth-protected-resource/mcp"` header.

5. **Connect with Read only first** (see `docs/mcp-connector.md`): try `atrium_list_workspaces`, `atrium_list_boards`, `atrium_get_board`. Then disconnect (Settings, Account, Connected apps), reconnect with Write, and create an item on a scratch board.

### Rollback ladder (least to most drastic)

1. **Kill switch:** a PR setting `MCP_CONNECTOR_ENABLED=false` (about 10 minutes to deploy). Connections stay stored and work again when it is flipped back.
2. **Instant stop (owner):** remove the public invoker binding, which stops the service immediately. Add it back to resume.

```
gcloud run services remove-iam-policy-binding mcp --region=europe-west1 --project=atrium-board --member=allUsers --role=roles/run.invoker
gcloud run services add-iam-policy-binding mcp --region=europe-west1 --project=atrium-board --member=allUsers --role=roles/run.invoker
```

3. **Revert** the function PR (the revert deploys). Leftover `mcpTokens`, `mcpAuthRequests` and similar documents expire by TTL; connections can also be revoked one by one in Settings, or by blocking the account.

## Personal API tokens (P8): owner steps after the first deploy

`apiTokenIndex/{sha256hex}` documents carry an `expiresAt` Timestamp. The verifier also checks the expiry itself, so this only removes leftovers. Run once (single line, `--enable-ttl` is required; deletion lags up to about a day). `apiTokenIndex` is its own collection group, so it does not clash with the `entries` policy:

```
gcloud firestore fields ttls update expiresAt --collection-group=apiTokenIndex --enable-ttl --database=atrium-1 --project=atrium-board
```

Check with `gcloud firestore fields ttls list --database=atrium-1 --project=atrium-board`. The two new callables (`createApiToken`, `revokeApiToken`) need the usual public invoker binding check after the deploy (the AGENTS.md deploy gotcha). The HTTP API is described in the next section.

## The public HTTP API (P8): deploy checks

The API is the Cloud Function `api` (`europe-west1`) behind the Hosting rewrite `/api/**` on the canonical site (`https://atrium-workboards.web.app/api/v1/...`). The normal deploy on merge ships the function (public invoker) and the rewrite, with **no new IAM roles, secrets or schedulers**. It ships **disabled**: `API_ENABLED=false` in `functions/.env.atrium-board` makes every route answer `503 {"error":{"code":"api_disabled",...}}`. **Keep it `false` at the first deploy**, run the checks below, and flip it in a separate enable PR. Spec: `docs/specs/P8-public-api-and-webhooks.md` (sections 4, 6 and 10).

Owner or lead steps after the first deploy (single-line `gcloud`, project `atrium-board`, database `atrium-1`):

1. **TTL on the daily counters.** `apiUsage/{tokenId or uid}` carries an `expiresAt` Timestamp (pushed out on each counted call). It is its own collection group:

```
gcloud firestore fields ttls update expiresAt --collection-group=apiUsage --enable-ttl --database=atrium-1 --project=atrium-board
```

The audit entries (`system/apiAudit/entries`, 90 days, field `expiresAt`) live in the `entries` collection group, which already has the TTL policy created for the MCP audit log (see "The hosted MCP connector"). Confirm with `gcloud firestore fields ttls list --database=atrium-1 --project=atrium-board` that both `entries` and `apiUsage` are ACTIVE.

1. **TTL on the idempotency records.** `apiIdempotency/{uid}_{key}` (the stored first response of a `POST` with an `Idempotency-Key`) carries an `expiresAt` Timestamp 24 hours out. Add its own TTL policy (collection group `apiIdempotency`), and confirm it is ACTIVE with the same `ttls list` command as above:

```bash
gcloud firestore fields ttls update expiresAt --collection-group=apiIdempotency --enable-ttl --database=atrium-1 --project=atrium-board
```

2. **Invoker check.** After the first deploy, the policy must list `allUsers` with `roles/run.invoker`; if it does not, delete the function and redeploy (the AGENTS.md deploy gotcha):

```
gcloud run services get-iam-policy api --region=europe-west1 --project=atrium-board
```

3. **Smoke test while disabled.** `503` with `Cache-Control: no-store`:

```
curl -i https://atrium-workboards.web.app/api/v1/me
```

4. **Enable.** Merge the enable PR (`API_ENABLED=true`). Then the same curl returns `401` with `WWW-Authenticate: Bearer realm="atrium"`, and with a personal token (Settings, Account, API tokens) `curl -i -H "Authorization: Bearer atrp_..." https://atrium-workboards.web.app/api/v1/me` returns `200`. Also try `/api/v1/workspaces` and `/api/v1/boards/<id>/items?limit=5`.

Rollback: set `API_ENABLED=false` in a PR (about 10 minutes), or remove the binding at once: `gcloud run services remove-iam-policy-binding api --region=europe-west1 --project=atrium-board --member=allUsers --role=roles/run.invoker` (add it back with `add-iam-policy-binding`).

Known cost: `GET /api/v1/items/{id}` and `/items/{id}/updates` without `?board=<boardId>` look the item up on every board the token can read (one Firestore read per board). That is fine for a family-sized workspace, but clients should pass `?board=` (the items list and board routes already return the board id).

## Outgoing webhooks (P8 PR 6): owner steps after the first deploy

The webhooks ship **switched off**: `WEBHOOKS_ENABLED=false` in `functions/.env.atrium-board`. While it is off the five callables (`createWebhook`, `updateWebhook`, `deleteWebhook`, `rotateWebhookSecret`, `testWebhook`) answer `failed-precondition`, the activity trigger queues nothing and the `deliverWebhooks` sweep returns at once. Nothing else needs to change before the first deploy.

1. **Deploy order.** The deploy workflow ships the rules, the new index (`webhookDeliveries (status, nextAttemptAt)` in `firestore.indexes.json`), the callables and the scheduled function. The index builds in a few minutes; the sweep's query fails until it is `READY` (`gcloud firestore indexes composite list --database=atrium-1 --project=atrium-board`), which only matters after the flag is turned on.
2. **TTL policy** on the queue, so delivery documents disappear 14 days after they were queued. Run once (single line, `--enable-ttl` is required; deletion lags up to about a day). `webhookDeliveries` is its own collection group, so it does not clash with the `entries` policy:

```
gcloud firestore fields ttls update expiresAt --collection-group=webhookDeliveries --enable-ttl --database=atrium-1 --project=atrium-board
```

Check with `gcloud firestore fields ttls list --database=atrium-1 --project=atrium-board`. 3. **Scheduler job and invokers.** `deliverWebhooks` is a scheduled function like `runTimeAutomations`: the deploy creates the Cloud Scheduler job (`firebase-schedule-deliverWebhooks-europe-west1`, every minute, `Etc/UTC`) and needs no new IAM role beyond the `roles/cloudscheduler.admin` the deploy account already has for scheduled functions. After the first deploy check that the job exists and is enabled, and that the five new callables carry the public invoker binding (the AGENTS.md deploy gotcha; delete and redeploy one that lacks it):

```
gcloud scheduler jobs list --location=europe-west1 --project=atrium-board
gcloud run services get-iam-policy createwebhook --region=europe-west1 --project=atrium-board
```

(Cloud Run service names are the lower-cased function names: `createwebhook`, `updatewebhook`, `deletewebhook`, `rotatewebhooksecret`, `testwebhook`.) 4. **Enable.** After the UI PR (P8 PR 7) is live, set `WEBHOOKS_ENABLED=true` in a PR. Smoke test: create a webhook on a scratch board (a request-capture service such as a throwaway `https://` receiver), press Test, and see the `ping` arrive within about a minute with a valid `Atrium-Signature`. 5. **Emergency stop.** A PR setting `WEBHOOKS_ENABLED=false` stops new deliveries at once after the deploy (pending ones wait in the queue and expire after 14 days). To stop the sweep without a deploy, pause the job: `gcloud scheduler jobs pause firebase-schedule-deliverWebhooks-europe-west1 --location=europe-west1 --project=atrium-board`.

Outgoing requests are guarded against SSRF (`functions/src/webhooks/ssrf.ts`): https and port 443 only, public addresses only (checked again at every delivery and pinned for the connection), no redirects, 5 second timeout. The signing secret is stored in `boards/{id}/webhookSecrets/{webhookId}` (Functions only), shown once at creation and on rotation.

## Incoming webhooks and the delivery log (P8 PR 7a): owner steps after the first deploy

Both ship behind the same `WEBHOOKS_ENABLED=false` flag as the outgoing webhooks (and the `API_ENABLED` switch of the `api` function, since the route lives in it). While either is off, `POST /api/hooks/...` answers `503` and the five new callables (`createIncomingHook`, `updateIncomingHook`, `rotateIncomingHookSecret`, `deleteIncomingHook`, `listWebhookDeliveries`) answer `failed-precondition`. Nothing else needs to change before the first deploy.

1. **Index.** The deploy ships `webhookDeliveries (webhookId ASC, createdAt DESC)` (`firestore.indexes.json`), which the delivery log's query needs. It builds in a few minutes; `listWebhookDeliveries` fails until it is `READY` (`gcloud firestore indexes composite list --database=atrium-1 --project=atrium-board`).
2. **TTL policies.** None new: incoming hooks keep no expiring documents, `incomingHookIndex` entries live as long as their hook, and the per-hook daily counters are `apiUsage/hook_<hookId>` documents that already carry `expiresAt` (the `apiUsage` policy from the API section covers them). Idempotency records of the route are in `apiIdempotency` (same policy as the API).
3. **Invokers.** After the first deploy check that the new callables carry the public invoker binding (the AGENTS.md deploy gotcha; delete and redeploy one that lacks it). Cloud Run service names are the lower-cased function names:

```
gcloud run services get-iam-policy createincominghook --region=europe-west1 --project=atrium-board
```

(`createincominghook`, `updateincominghook`, `rotateincominghooksecret`, `deleteincominghook`, `listwebhookdeliveries`.) The route itself is part of the `api` service, which already has the binding. 4. **Smoke test** (after the UI PR and both flags are on): create an incoming hook on a scratch board, then `curl -i -X POST -H 'Content-Type: application/json' -d '{"name":"Test"}' '<the URL>'` must answer `201 {"id":...,"boardId":...}` and the item appears on the board with "Webhook: <name>" in the activity log. A wrong or rotated token answers `404`. 5. **Emergency stop.** Set `WEBHOOKS_ENABLED=false` in a PR (the route and the callables stop after the deploy), or remove the `allUsers` invoker binding of the `api` service to stop the whole API at once.

The URL is the credential: it is shown once (create and rotate), only its SHA-256 hash is stored (`incomingHookIndex/{hash}`, Functions-only), and the route never logs or audits the path or the body (the audit entry has the hook id, board id, status and time).

## Account and workspace deletion (GDPR-2 PR 5): owner steps after the first deploy

The two callables `deleteAccount` (actions `plan` and `start`) and `deleteWorkspace` shipped **switched off** and the enable PR sets `ACCOUNT_DELETION_ENABLED=true` in `functions/.env.atrium-board`. While it is anything but `true` they answer `unavailable` and create no job (the worker `onDeletionJobWritten` is not gated: a job that already exists always finishes). They add two functions at 0.5 vCPU each to the deploy peak (see `docs/specs/BUG-deploy-cpu-quota.md`).

1. **Invokers.** After the first deploy check that both callables carry the public invoker binding (the AGENTS.md deploy gotcha; delete and redeploy one that lacks it). Cloud Run service names are the lower-cased function names: `gcloud run services get-iam-policy deleteaccount --region=europe-west1 --project=atrium-board` (and `deleteworkspace`).
2. **Enable.** The web dialogs (GDPR-2 PR 6) are live. Before the enable PR (prerequisites, all in that one PR or done before it): the privacy notice sentence in "Your choices" (`PrivacyPage` and its test; text in the PR 6 description, "download your data or delete your account in Settings, under Privacy and data"), the visual baselines for the dialogs generated (`gh workflow run update-visual-baselines.yml -f branch=<branch>`), and the last ultrareview of the deletion engine done and its findings handled. Then set `ACCOUNT_DELETION_ENABLED=true` in a PR. Smoke test with a throwaway second account and workspace (owner checks: `docs/plans/owner-check-list.md`): plan, start, and watch the job finish (`deletionJobs` is empty again; the Auth user is deleted at least 65 minutes after the lock). The daily purge starts the final sweep, so a job can wait up to a day after `notBefore`. If one stays in `failed` (20 consecutive errors), its `lastError` is `phase: code` and the log has the job id; the daily purge restarts it, and one that fails again for the same reason (for example `no-eligible-owner`) needs a person to look.
   - **Index.** The sweep query needs the `deletionJobs` composite index `status, notBefore` (in `firestore.indexes.json`); until it is built the sweeps wait a day and the restarts still run.
3. **Emergency stop.** A PR setting `ACCOUNT_DELETION_ENABLED=false` stops new deletions at the next deploy. A job that is already running keeps going by design.

## Calendar feeds (CAL-1 PR 3): owner steps before the enable PR

The feeds ship **switched off**: `CALENDAR_FEEDS_ENABLED=false` in `functions/.env.atrium-board`. While it is off the `manageCalendarFeed` callable answers `failed-precondition` and `GET /api/calendar/...` answers `503`. Spec: `docs/specs/CAL-1-ics-feed.md`.

### Request logs record the secret URL (owner step, not run)

A feed URL (`/api/calendar/{feedId}.{secret}.ics`) carries its secret in the **path**, and so does an incoming webhook URL (`/api/hooks/{hookId}.{secret}`, P8 PR 7a). The application never logs the path (tests check the logger and the audit entries), but the platform does: Firebase Hosting forwards the request to the `api` Cloud Run service, and Cloud Run writes one **request log** per call (log name `projects/atrium-board/logs/run.googleapis.com%2Frequests`) whose `httpRequest.requestUrl` is the full URL, secret included. Those entries sit in the `_Default` log bucket (30 days by default) and are readable by anyone with `roles/logging.viewer` on the project (in practice the owner). The same applies to every incoming webhook call today. A leaked URL is revoked with Reset or Delete, but a secret already written to the logs stays there until it expires.

Recommended before the enable PR: exclude these request logs from the `_Default` sink. This is **an owner step, nothing in the repository runs it**, and it was not run or verified by the agents (single line, project `atrium-board`; the `^;^` prefix makes `;` the separator so the commas and quotes of the filter survive):

```
gcloud logging sinks update _Default --project=atrium-board "--add-exclusion=^;^name=secret-url-request-logs;description=Calendar feed and incoming webhook URLs carry a secret in the path;filter=logName:\"run.googleapis.com%2Frequests\" AND httpRequest.requestUrl=~\"/api/(calendar|hooks)/\""
```

Effect: Cloud Run request logs for those two path prefixes are dropped (the application's own error logs and the `system/apiAudit` entries stay). Check with `gcloud logging sinks describe _Default --project=atrium-board` (the exclusion is listed), then fetch a feed and confirm no new request-log entry for it appears in Logs Explorer. Undo with `gcloud logging sinks update _Default --project=atrium-board --remove-exclusion=secret-url-request-logs`. Entries written before the exclusion are not removed. If the owner wants a clean slate, Reset the feeds (and rotate the incoming webhook secrets) after the exclusion is in place.

### Other checks

- **Cache headers.** `firebase.json` sets `Cache-Control: no-store` for `/api/**` in Hosting. The feed route sets `private, max-age=300` itself; which one reaches the client is checked at the smoke test (`curl -i` on a feed URL). Either is safe: a Hosting CDN never stores `private` or `no-store` responses.
- **Collection-group index.** The daily pause queries `calendarFeeds.lastFetchedAt` through the field override already in `firestore.indexes.json`; until it is built the pause step logs a warning and skips.
- **Invoker.** `manageCalendarFeed` is a new callable: after the first deploy check that it carries the public invoker binding (the AGENTS.md deploy gotcha; Cloud Run service name `managecalendarfeed`). The route is part of the `api` service, which already has it.
- **Per-IP miss brake.** The route turns an IP away with `429` (`Too many failed attempts`, `Retry-After: 60`) after 30 misses (`404`s) a minute on one instance, without reading Firestore; a feed URL that worked in the last hour on that instance still answers. At the smoke test a few wrong URLs from your own machine are fine; hammering them is not, and the limit clears within a minute.
- **Callable.** `manageCalendarFeed` takes `action: create | reset | update | delete`; while the flag is off it answers `failed-precondition` (`details.reason = 'kill-switch'`), and the settings card shows its "not switched on" state.
- **Flip steps.** 1. Run the Cloud Logging exclusion above. 2. Check the invoker binding and that the `calendarFeeds` index is built. 3. Smoke test (below). 4. Merge the PR that sets `CALENDAR_FEEDS_ENABLED=true`. The owner checks are in `docs/plans/owner-check-list.md`.
- **Enable and stop.** The enable PR sets `CALENDAR_FEEDS_ENABLED=true` after the smoke test (a scratch board with fictional items, subscribe in a calendar app, Reset, confirm the old URL stops). To stop, a PR setting it to `false` (the route answers `503` after the deploy), or remove the `allUsers` invoker binding of the `api` service to stop the whole API.

## Display name and profile picture (PROFILE-1): checks after the first deploy

The callable `updateMyIdentity` and the public HTTP function `avatar` (`europe-west1`) ship with the normal deploy on merge: **no new IAM roles, secrets, schedulers or switches**. Pictures are stored in the files bucket as `avatars/{uid}/{photoVersion}.webp` (one object per version); Storage rules stay deny-all, and only the `avatar` function reads them. Hosting rewrites `/avatar/**` to the function, which sets its own `Cache-Control` (a year and immutable for a picture, `no-store` for every error); no Hosting header rule may match `/avatar/**`, and the URL carries `?v={photoVersion}`, which changes with every new picture. Spec: `docs/specs/PROFILE-1-display-name-and-picture.md`.

1. **Invokers.** Both new functions need the public invoker binding (the AGENTS.md deploy gotcha: delete and redeploy one that lacks it). The callable name is `updateMyIdentity`; the Cloud Run services are lower case:

```
gcloud run services get-iam-policy updatemyidentity --region=europe-west1 --project=atrium-board
gcloud run services get-iam-policy avatar --region=europe-west1 --project=atrium-board
```

2. **The function refuses anything else.** Both of these must answer `404`, never a picture or an error page:

```
curl -i https://atrium-workboards.web.app/avatar/nobody
curl -i "https://atrium-workboards.web.app/avatar/nobody?v=1"
```

Check that Hosting leaves the function's cache header alone: `curl -I "https://atrium-workboards.web.app/avatar/nobody?v=1"` must show `cache-control: no-store` (not `no-cache` and not a year). A `no-cache` here means the catch-all header rule in `firebase.json` matches `/avatar/**` again.

3. **After a picture is set** (Settings, once the UI ships), `curl -I "<the photo URL>"` must return `200`, `content-type: image/webp` and `cache-control: public, max-age=31536000, immutable`. If the header is anything else, a Hosting header rule in `firebase.json` is matching `/avatar/**` (the catch-all no-cache rule is a regex that excludes it).
4. **Emergency stop for pictures.** Remove the public invoker binding of the `avatar` service (the same `remove-iam-policy-binding` command as for `mcp`, with the service name `avatar`); member pictures stop loading until it is added back.

## Friends (FRIENDS-1): owner steps and checks after the first deploy

Four callables (`sendFriendRequest`, `respondFriendRequest`, `cancelFriendRequest`, `removeFriend`) and one Firestore trigger (`onFriendRequestJobCreated`, database `atrium-1`), all `europe-west1`, ship with the normal deploy on merge: **no new IAM roles, secrets, schedulers or switches**. The collections are `users/{uid}/friends/{friendUid}`, `users/{uid}/sentFriendRequests/{sha256(email)}` (the sender's own outbox), `friendRequests/{fromUid}_{toUid}` (readable only by the recipient), `users/{toUid}/friendRequestStates/{requestId}` (the recipient's own "I declined" marker), and the server-only `friendRequestCooldowns/{requestId}` and `friendRequestJobs/{id}` (no client can read or write them); **nobody writes from a client**. The sender can read only their own outbox, which has a row for every email they asked, so nothing they can read or time depends on whether an email has an account. Spec: `docs/specs/FRIENDS-1-befriend-people.md`.

1. **TTL on five collection groups, created together with the deploy and before anyone uses Friends.** Without them nothing is ever cleaned up and an expired row only stops counting. Each document carries an `expiresAt` Timestamp. `friendRequests`: 14 days after it was sent (a decline does not change it), or a day after it was accepted. `friendRequestStates`: the request's own expiry. `friendRequestCooldowns`: the later of the end of the block after a decline and 14 days after the last bell. `sentFriendRequests`: 14 days after it was sent. `friendRequestJobs`: a day, only a safety net (the trigger deletes the job at once). The callables also check every expiry themselves, so TTL only removes leftovers. Each is its own collection group, so none clashes with the `entries` policy. Run once (single lines, `--enable-ttl` is required; deletion lags up to about a day):

```
gcloud firestore fields ttls update expiresAt --collection-group=friendRequests --enable-ttl --database=atrium-1 --project=atrium-board
gcloud firestore fields ttls update expiresAt --collection-group=friendRequestStates --enable-ttl --database=atrium-1 --project=atrium-board
gcloud firestore fields ttls update expiresAt --collection-group=friendRequestCooldowns --enable-ttl --database=atrium-1 --project=atrium-board
gcloud firestore fields ttls update expiresAt --collection-group=sentFriendRequests --enable-ttl --database=atrium-1 --project=atrium-board
gcloud firestore fields ttls update expiresAt --collection-group=friendRequestJobs --enable-ttl --database=atrium-1 --project=atrium-board
```

Check with `gcloud firestore fields ttls list --database=atrium-1 --project=atrium-board`. A new database does not bring TTL policies with it (see `docs/runbooks/backup-and-restore.md`).

2. **Invokers.** Each new callable needs the public invoker binding (the AGENTS.md deploy gotcha: delete and redeploy one that lacks it). The Cloud Run services are lower case:

```
gcloud run services get-iam-policy sendfriendrequest --region=europe-west1 --project=atrium-board
gcloud run services get-iam-policy respondfriendrequest --region=europe-west1 --project=atrium-board
gcloud run services get-iam-policy cancelfriendrequest --region=europe-west1 --project=atrium-board
gcloud run services get-iam-policy removefriend --region=europe-west1 --project=atrium-board
```

3. **Trigger check.** After the deploy, `gcloud functions describe onFriendRequestJobCreated --region=europe-west1 --gen2 --project=atrium-board` must list an Eventarc trigger on database `atrium-1` (not `(default)`). Send a request to your own second account and confirm the job doc disappears within seconds and the request arrives. **Order matters:** a job written while the trigger is not live yet is never processed (the trigger fires only on creation), and nothing re-runs it. So deploy, check the trigger binding as above, and only then tell anyone about the feature. A job left behind (look in `friendRequestJobs` for documents older than 10 minutes) means a request that was never delivered: delete it, and the sender can ask again. There is no scheduled sweep for this on purpose. **No index is needed.** The request queries use equality filters only (`toUid`, or `fromUid` with `outboxKey`); the outbox count filters on `expiresAt` alone (a range on one field, which the automatic single-field index serves) and does not filter on `status`. If the log ever shows `FAILED_PRECONDITION: The query requires an index`, add the one it names to `firestore.indexes.json`.
4. **Privacy checks with two test accounts** (one needs an approved account, the other any email): `sendFriendRequest` must answer `{ ok: true }` for an email that has no account, for your own email and for an existing friend, exactly as it does for a real account, with the same Sent list entry, and only a real approved account gets a bell notification (one per 14 days, however often the sender cancels and asks again). Cancel and ask again must leave the Sent list looking exactly as it did the first time, for an email with and without an account. Declining must show nothing to the sender: the sender cannot read `friendRequests` at all, and their Sent row is unchanged.
5. **Emergency stop.** Remove the public invoker binding of `sendfriendrequest` (the same `remove-iam-policy-binding` command as for `mcp`, with that service name): nobody can send new requests, and existing friends and requests are untouched.
