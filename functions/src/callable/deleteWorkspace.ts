import { deleteWorkspaceRequestSchema } from '@atrium/shared';
import { logger } from 'firebase-functions/v2';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest, parseInput } from '../lib/actor';
import { db } from '../lib/admin';
import { adminDeletionRequestStore } from '../lib/admin-deletion-requests';
import { accountDeletionEnabled } from '../lib/deletion-flag';
import { deleteWorkspace as run } from '../lib/deletion-requests';

/**
 * Workspace settings -> Delete workspace (GDPR-2 G2): owners only, the workspace name typed. Seals
 * the workspace and starts the deletion job in one transaction; the worker does the rest. Approved
 * accounts only. Answers `unavailable` while `ACCOUNT_DELETION_ENABLED` is not `true`.
 */
export const deleteWorkspace = onCall(async (request) => {
  const actor = actorFromRequest(request);
  const input = parseInput(deleteWorkspaceRequestSchema, request.data, 'deleteWorkspace');
  return run(
    {
      store: adminDeletionRequestStore(db()),
      enabled: accountDeletionEnabled,
      now: Date.now,
      log: (event) => logger.info(event),
    },
    actor,
    input,
  );
});
