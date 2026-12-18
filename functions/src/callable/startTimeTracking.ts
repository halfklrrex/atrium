import { startTimeTrackingRequestSchema, startTimeTrackingResultSchema } from '@atrium/shared';
import { FieldValue } from 'firebase-admin/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { actorFromRequest } from '../lib/actor';
import { adminColumnActionsTx, db } from '../lib/admin';
import { startTimeTrackingInTransaction } from '../lib/column-actions';
import { assertBoardWorkspaceActive } from '../lib/assert-workspace-active';

export const startTimeTracking = onCall(async (request) => {
  const { uid } = actorFromRequest(request);
  const parsed = startTimeTrackingRequestSchema.safeParse(request.data ?? {});
  if (!parsed.success) {
    throw new HttpsError(
      'invalid-argument',
      'Invalid startTimeTracking request.',
      parsed.error.issues,
    );
  }
  await assertBoardWorkspaceActive(parsed.data.boardId);

  const firestore = db();
  const result = await firestore.runTransaction((tx) =>
    startTimeTrackingInTransaction(
      adminColumnActionsTx(firestore, tx),
      uid,
      parsed.data,
      FieldValue.serverTimestamp(),
    ),
  );

  return startTimeTrackingResultSchema.parse(result);
});
