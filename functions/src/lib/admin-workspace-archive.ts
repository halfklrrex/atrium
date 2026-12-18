import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import type {
  ArchiveDecision,
  ArchiveEntityKind,
  ArchiveState,
  WorkspaceArchiveReader,
  WorkspaceArchiveStore,
} from './workspace-archive';

const COLLECTION: Record<ArchiveEntityKind, string> = {
  board: 'boards',
  doc: 'docs',
  dashboard: 'dashboards',
};

/** Adapts the Admin SDK to the guard's reader. Two small document reads per guarded call at most. */
export function adminWorkspaceArchiveReader(firestore: Firestore): WorkspaceArchiveReader {
  return {
    async isWorkspaceArchived(workspaceId) {
      const snap = await firestore.collection('workspaces').doc(workspaceId).get();
      const at: unknown = snap.get('archivedAt');
      return at !== undefined && at !== null;
    },
    async workspaceIdOf(kind, id) {
      const snap = await firestore.collection(COLLECTION[kind]).doc(id).get();
      const workspaceId: unknown = snap.get('workspaceId');
      return typeof workspaceId === 'string' && workspaceId ? workspaceId : null;
    },
  };
}

/** Adapts the Admin SDK to `setWorkspaceArchived`'s store. */
export function adminWorkspaceArchiveStore(firestore: Firestore): WorkspaceArchiveStore {
  return {
    async claimCall(uid, nowMs, minIntervalMs) {
      const ref = firestore.collection('users').doc(uid);
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { claimed: true, retryAfterMs: 0 };
        const last: unknown = snap.get('lastArchiveCallAt');
        const lastMs = last instanceof Timestamp ? last.toMillis() : null;
        if (lastMs !== null && nowMs - lastMs < minIntervalMs) {
          return { claimed: false, retryAfterMs: minIntervalMs - (nowMs - lastMs) };
        }
        tx.update(ref, { lastArchiveCallAt: Timestamp.fromMillis(nowMs) });
        return { claimed: true, retryAfterMs: 0 };
      });
    },

    update(workspaceId, uid, archived, decide, write) {
      const ref = firestore.collection('workspaces').doc(workspaceId);
      return firestore.runTransaction(async (tx): Promise<ArchiveDecision> => {
        const snap = await tx.get(ref);
        const state: ArchiveState | null = snap.exists
          ? {
              roles: (snap.get('roles') as Record<string, string> | undefined) ?? {},
              deletionJobId: (snap.get('deletionJobId') as string | null | undefined) ?? null,
              deletingAt: snap.get('deletingAt') as unknown,
              archivedAt: snap.get('archivedAt') as unknown,
            }
          : null;
        const decision = decide(state);
        if (write && decision.kind === 'write') {
          tx.update(
            ref,
            archived
              ? {
                  archivedAt: FieldValue.serverTimestamp(),
                  archivedBy: uid,
                  updatedAt: FieldValue.serverTimestamp(),
                }
              : { archivedAt: null, archivedBy: null, updatedAt: FieldValue.serverTimestamp() },
          );
        }
        return decision;
      });
    },
  };
}
