/**
 * The kill switch of account and workspace deletion (GDPR-2 G2): `ACCOUNT_DELETION_ENABLED=true` in
 * `functions/.env.atrium-board` switches the `deleteAccount` and `deleteWorkspace` callables on. While
 * it is anything else they answer `unavailable` and create no job. It ships `false`; the lead flips
 * it in a separate PR once the web dialog is live (docs/DEPLOY.md). Read on every call, never cached.
 * The worker (`onDeletionJobWritten`) is not gated: a job that already exists always finishes.
 */
export const accountDeletionEnabled = (): boolean =>
  process.env.ACCOUNT_DELETION_ENABLED === 'true';
