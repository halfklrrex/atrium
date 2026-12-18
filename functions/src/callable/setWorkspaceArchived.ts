import { logger } from 'firebase-functions/v2';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest } from '../lib/actor';
import { db } from '../lib/admin';
import { adminWorkspaceArchiveStore } from '../lib/admin-workspace-archive';
import { setWorkspaceArchived as run } from '../lib/workspace-archive';

/**
 * Workspace menu -> Archive / Restore (WS-archive-1): owners only, idempotent. Writes `archivedAt` and
 * `archivedBy` (or clears both) in one transaction; clients can never write those fields. Refuses a
 * workspace that is being deleted. Deliberately not behind the archive guard: restoring is
 * how an archived workspace comes back.
 */
export const setWorkspaceArchived = onCall(async (request) => {
  const actor = actorFromRequest(request);
  return run(
    {
      store: adminWorkspaceArchiveStore(db()),
      now: Date.now,
      log: (event) => logger.info(event),
    },
    actor.uid,
    request.data,
  );
});
