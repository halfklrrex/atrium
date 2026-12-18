import { finalizeFileUploadRequestSchema, finalizeFileUploadResultSchema } from '@atrium/shared';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { actorFromRequest } from '../lib/actor';
import { adminFileStorageBucket, adminFileStorageTx, db } from '../lib/admin';
import { finalizeFileUploadInTransaction } from '../lib/file-storage';
import { assertBoardWorkspaceActive } from '../lib/assert-workspace-active';

export const finalizeFileUpload = onCall(async (request) => {
  const actor = actorFromRequest(request);

  const parsed = finalizeFileUploadRequestSchema.safeParse(request.data ?? {});
  if (!parsed.success) {
    throw new HttpsError(
      'invalid-argument',
      'Invalid finalizeFileUpload request.',
      parsed.error.issues,
    );
  }
  await assertBoardWorkspaceActive(parsed.data.boardId);

  const { uid } = actor;
  const firestore = db();
  const bucket = adminFileStorageBucket();

  const outcome = await firestore.runTransaction((tx) =>
    finalizeFileUploadInTransaction(adminFileStorageTx(firestore, tx), bucket, parsed.data, uid),
  );

  if (outcome.kind === 'rejected') {
    await bucket.deleteFile(outcome.storagePathToDelete);
    throw outcome.error;
  }

  return finalizeFileUploadResultSchema.parse({
    file: outcome.file,
    columnValue: outcome.columnValue,
  });
});
