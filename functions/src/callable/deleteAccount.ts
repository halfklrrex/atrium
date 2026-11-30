import { logger } from 'firebase-functions/v2';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest } from '../lib/actor';
import { db } from '../lib/admin';
import { adminDeletionRequestStore } from '../lib/admin-deletion-requests';
import { accountDeletionEnabled } from '../lib/deletion-flag';
import { deleteAccount as run } from '../lib/deletion-requests';

/**
 * Settings -> Privacy and data -> Delete my account (GDPR-2 G2). Action `plan` returns what the dialog
 * has to ask; `start` validates the choices, creates the deletion job, locks the account and starts
 * the worker. Approved accounts only (the default of `actorFromRequest`); the person is always the
 * caller. Answers `unavailable` while `ACCOUNT_DELETION_ENABLED` is not `true`. The logic is in
 * `lib/deletion-requests.ts`.
 */
export const deleteAccount = onCall(async (request) => {
  const actor = actorFromRequest(request);
  return run(
    {
      store: adminDeletionRequestStore(db()),
      enabled: accountDeletionEnabled,
      now: Date.now,
      log: (event) => logger.info(event),
    },
    actor,
    request.data,
  );
});
