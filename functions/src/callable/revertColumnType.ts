import { revertColumnTypeRequestSchema, revertColumnTypeResultSchema } from '@atrium/shared';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { actorFromRequest } from '../lib/actor';
import { adminColumnTypeChangeStore, db } from '../lib/admin';
import { revertColumnTypeLogic } from '../lib/column-type-change';
import { assertBoardWorkspaceActive } from '../lib/assert-workspace-active';

/** Undoes a column type change from its snapshot (values and column definition). */
export const revertColumnType = onCall(
  { timeoutSeconds: 540, memory: '512MiB' },
  async (request) => {
    const actor = actorFromRequest(request);
    const parsed = revertColumnTypeRequestSchema.safeParse(request.data ?? {});
    if (!parsed.success) {
      throw new HttpsError(
        'invalid-argument',
        'Invalid revertColumnType request.',
        parsed.error.issues,
      );
    }
    await assertBoardWorkspaceActive(parsed.data.boardId);
    const result = await revertColumnTypeLogic(
      adminColumnTypeChangeStore(db()),
      actor.uid,
      parsed.data,
    );
    return revertColumnTypeResultSchema.parse(result);
  },
);
