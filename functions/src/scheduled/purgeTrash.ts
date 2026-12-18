import * as logger from 'firebase-functions/logger';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { getStorage } from 'firebase-admin/storage';
import { db } from '../lib/admin';
import { adminWorkspaceArchiveReader } from '../lib/admin-workspace-archive';
import { isEntityWorkspaceArchivedWith } from '../lib/workspace-archive';
import {
  getThirtyDayCutoff,
  purgeExpiredColumnSnapshots,
  purgeTrashLogic,
  type ColumnSnapshotPurgeStore,
  type PurgeTrashStore,
} from '../lib/purge';

/**
 * Creates an admin Firestore adapter for the purge logic.
 */
export function adminPurgeStore(): PurgeTrashStore {
  const firestore = db();

  return {
    async findDeletedBoards(cutoff: Date) {
      const snap = await firestore
        .collection('boards')
        .where('state', '==', 'deleted')
        .where('deletedAt', '<=', cutoff)
        .get();
      return snap.docs.map((d) => ({ id: d.id }));
    },

    async findDeletedItems(cutoff: Date) {
      const snap = await firestore
        .collectionGroup('items')
        .where('state', '==', 'deleted')
        .where('deletedAt', '<=', cutoff)
        .get();
      return snap.docs.map((d) => ({
        id: d.id,
        boardId: d.ref.parent.parent?.id ?? '',
      }));
    },

    async purgeBoard(id: string) {
      const boardRef = firestore.collection('boards').doc(id);
      await firestore.recursiveDelete(boardRef);
    },

    async findDeletedDocs(cutoff: Date) {
      const snap = await firestore
        .collection('docs')
        .where('state', '==', 'deleted')
        .where('deletedAt', '<=', cutoff)
        .get();
      return snap.docs.map((d) => ({ id: d.id }));
    },

    async purgeDoc(id: string) {
      // Also removes content/body, content/images and presence/*.
      await firestore.recursiveDelete(firestore.collection('docs').doc(id));
    },

    async deleteItems(items) {
      let totalDeleted = 0;
      for (const item of items) {
        if (!item.boardId) continue;
        // recursiveDelete also removes the item's updates and replies (subcollections).
        await firestore.recursiveDelete(
          firestore.collection('boards').doc(item.boardId).collection('items').doc(item.id),
        );
        totalDeleted++;
      }
      return totalDeleted;
    },

    isArchived: (kind, id) =>
      isEntityWorkspaceArchivedWith(adminWorkspaceArchiveReader(firestore), kind, id),

    async deleteStoragePrefix(prefix: string) {
      if (!(prefix.startsWith('boards/') || prefix.startsWith('docs/')) || !prefix.endsWith('/')) {
        throw new Error(`Refusing to delete an unsafe Storage prefix: ${prefix}`);
      }
      await getStorage().bucket().deleteFiles({ prefix });
    },
  };
}

/** Admin Firestore adapter for the expired column snapshots purge. */
export function adminColumnSnapshotPurgeStore(): ColumnSnapshotPurgeStore {
  const firestore = db();
  return {
    async findExpiredSnapshots(nowMs) {
      const snap = await firestore
        .collectionGroup('columnSnapshots')
        .where('expiresAt', '<=', nowMs)
        .get();
      return snap.docs.flatMap((d) => {
        const boardId = d.ref.parent.parent?.id;
        return boardId ? [{ boardId, snapshotId: d.id }] : [];
      });
    },
    isBoardArchived: (boardId) =>
      isEntityWorkspaceArchivedWith(adminWorkspaceArchiveReader(firestore), 'board', boardId),
    async deleteSnapshot(boardId, snapshotId) {
      await firestore.recursiveDelete(
        firestore.collection('boards').doc(boardId).collection('columnSnapshots').doc(snapshotId),
      );
    },
  };
}

/**
 * Scheduled Cloud Function running daily at 02:00 UTC to purge soft-deleted records older than 30 days.
 */
export const purgeTrash = onSchedule(
  {
    schedule: '0 2 * * *',
    timeZone: 'UTC',
    timeoutSeconds: 540,
    memory: '512MiB',
  },
  async () => {
    const cutoff = getThirtyDayCutoff();
    const result = await purgeTrashLogic(adminPurgeStore(), cutoff);
    const snapshotsPurged = await purgeExpiredColumnSnapshots(adminColumnSnapshotPurgeStore());
    logger.info(`Purged ${snapshotsPurged} expired column snapshots.`, { snapshotsPurged });
    logger.info(
      `Purge completed: ${result.boardsPurged} boards, ${result.itemsPurged} items and ${result.docsPurged} docs purged.`,
      result,
    );
  },
);
