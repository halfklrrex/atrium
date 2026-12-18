import { changeColumnTypeRequestSchema, changeColumnTypeResultSchema } from '@atrium/shared';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { actorFromRequest } from '../lib/actor';
import { adminColumnTypeChangeStore, db } from '../lib/admin';
import { changeColumnTypeLogic } from '../lib/column-type-change';
import { assertBoardWorkspaceActive } from '../lib/assert-workspace-active';

/**
 * Changes a column's type and converts its values (P2 "Change a column's type"). Large boards need
 * time: every 400 items are one batch, so give it the longest callable timeout.
 */
export const changeColumnType = onCall(
  { timeoutSeconds: 540, memory: '512MiB' },
  async (request) => {
    const actor = actorFromRequest(request);
    const parsed = changeColumnTypeRequestSchema.safeParse(request.data ?? {});
    if (!parsed.success) {
      throw new HttpsError(
        'invalid-argument',
        'Invalid changeColumnType request.',
        parsed.error.issues,
      );
    }
    await assertBoardWorkspaceActive(parsed.data.boardId);
    const result = await changeColumnTypeLogic(
      adminColumnTypeChangeStore(db()),
      actor.uid,
      parsed.data,
    );
    return changeColumnTypeResultSchema.parse(result);
  },
);
