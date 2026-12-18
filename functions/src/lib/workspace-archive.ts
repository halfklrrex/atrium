import { setWorkspaceArchivedRequestSchema, type SetWorkspaceArchivedResult } from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';

/**
 * Archiving a workspace (WS-archive-1, docs/specs/WS-archive-1-archive-workspaces.md). Pure logic over
 * narrow ports, so every refusal is unit tested without Firestore; `admin-workspace-archive.ts`
 * adapts the Admin SDK and `assert-workspace-active.ts` binds the guard to the named database.
 *
 * - `setWorkspaceArchived` is owner only and idempotent. It refuses a workspace that is being deleted.
 * - `assertWorkspaceActive` is what every Admin SDK writer calls (rules cannot protect those). It
 *   fails with `failed-precondition` and reason `workspace-archived`.
 * - The guard is a read before the write, not part of the write's transaction: a write that started
 *   a moment before the archive may still land. That is acceptable, because archiving is a
 *   convenience lock and not a security boundary.
 * - Deleting a workspace, exporting data, leaving and every read never call the guard (D5).
 */

/** The reason code carried in the error details, like the deletion kill switch's `kill-switch`. */
export const WORKSPACE_ARCHIVED_REASON = 'workspace-archived';
export const WORKSPACE_ARCHIVED_MESSAGE =
  'This workspace is archived and read-only. Restore it to make changes.';

/** Minimum time between two state-changing calls of the same person. */
export const ARCHIVE_CALL_MIN_INTERVAL_MS = 2000;

export type ArchiveEntityKind = 'board' | 'doc' | 'dashboard';

/** What the guard reads. */
export interface WorkspaceArchiveReader {
  /** True when `workspaces/{id}.archivedAt` is set. A missing workspace is not archived. */
  isWorkspaceArchived(workspaceId: string): Promise<boolean>;
  /** The `workspaceId` field of a board, doc or dashboard; `null` when it does not exist. */
  workspaceIdOf(kind: ArchiveEntityKind, id: string): Promise<string | null>;
}

export const workspaceArchivedError = (): HttpsError =>
  new HttpsError('failed-precondition', WORKSPACE_ARCHIVED_MESSAGE, {
    reason: WORKSPACE_ARCHIVED_REASON,
  });

/** Throws `workspace-archived` when the workspace is archived; does nothing otherwise. */
export async function assertWorkspaceActiveWith(
  reader: WorkspaceArchiveReader,
  workspaceId: string,
): Promise<void> {
  if (await reader.isWorkspaceArchived(workspaceId)) throw workspaceArchivedError();
}

/** True when the entity's workspace is archived. A missing entity is not archived (the caller's own not-found follows). */
export async function isEntityWorkspaceArchivedWith(
  reader: WorkspaceArchiveReader,
  kind: ArchiveEntityKind,
  id: string,
): Promise<boolean> {
  const workspaceId = await reader.workspaceIdOf(kind, id);
  return workspaceId ? reader.isWorkspaceArchived(workspaceId) : false;
}

/** Like `assertWorkspaceActiveWith`, for a board, doc or dashboard id. */
export async function assertEntityWorkspaceActiveWith(
  reader: WorkspaceArchiveReader,
  kind: ArchiveEntityKind,
  id: string,
): Promise<void> {
  if (await isEntityWorkspaceArchivedWith(reader, kind, id)) throw workspaceArchivedError();
}

// -- setWorkspaceArchived -----------------------------------------------------------------------

/** The slice of a workspace the decision needs. */
export interface ArchiveState {
  roles: Record<string, string>;
  /** Set by the deletion seal. */
  deletionJobId?: string | null;
  deletingAt?: unknown;
  archivedAt?: unknown;
}

export type ArchiveDecision =
  { kind: 'not-owner' } | { kind: 'deleting' } | { kind: 'noop' } | { kind: 'write' };

/** Owner only (the roles map is the truth), idempotent, never on a workspace being deleted. */
export function decideArchive(
  ws: ArchiveState | null,
  uid: string,
  archived: boolean,
): ArchiveDecision {
  // A non-owner (including a stranger) learns nothing: a missing workspace and a workspace that
  // exists but is not theirs both answer `not-owner`. Only a recorded owner sees the deleting state.
  if (!ws || ws.roles[uid] !== 'owner') return { kind: 'not-owner' };
  if (ws.deletionJobId || ws.deletingAt) return { kind: 'deleting' };
  const isArchived = ws.archivedAt !== undefined && ws.archivedAt !== null;
  return isArchived === archived ? { kind: 'noop' } : { kind: 'write' };
}

export interface WorkspaceArchiveStore {
  /**
   * Transaction on `users/{uid}`: refuses a call less than `minIntervalMs` after the last one. A
   * missing user document is fine.
   */
  claimCall(
    uid: string,
    nowMs: number,
    minIntervalMs: number,
  ): Promise<{ claimed: boolean; retryAfterMs: number }>;
  /**
   * One transaction: reads the workspace, asks `decide`, and on `write` sets `archivedAt` (server
   * timestamp) and `archivedBy` (`uid`) when archiving, or both to `null` when restoring, plus
   * `updatedAt`. With `write: false` it only reads and decides. Returns the decision.
   */
  update(
    workspaceId: string,
    uid: string,
    archived: boolean,
    decide: (ws: ArchiveState | null) => ArchiveDecision,
    write: boolean,
  ): Promise<ArchiveDecision>;
}

export interface WorkspaceArchiveDeps {
  store: WorkspaceArchiveStore;
  now: () => number;
  /** Event names only. */
  log: (event: string) => void;
}

/** The `setWorkspaceArchived` callable's body (the caller's uid comes from the verified token). */
export async function setWorkspaceArchived(
  deps: WorkspaceArchiveDeps,
  uid: string,
  data: unknown,
): Promise<SetWorkspaceArchivedResult> {
  const parsed = setWorkspaceArchivedRequestSchema.safeParse(data ?? {});
  if (!parsed.success) {
    throw new HttpsError(
      'invalid-argument',
      'Invalid setWorkspaceArchived request.',
      parsed.error.issues,
    );
  }
  const { workspaceId, archived } = parsed.data;
  const decide = (ws: ArchiveState | null) => decideArchive(ws, uid, archived);
  // Dry run first: a refusal or a no-op is answered without using up the rate-limit slot. Only
  // archiving is rate limited: a restore (the Undo right after an archive) never is.
  let decision = await deps.store.update(workspaceId, uid, archived, decide, false);
  if (decision.kind === 'write') {
    if (archived) {
      const { claimed, retryAfterMs } = await deps.store.claimCall(
        uid,
        deps.now(),
        ARCHIVE_CALL_MIN_INTERVAL_MS,
      );
      if (!claimed) {
        throw new HttpsError(
          'resource-exhausted',
          'Too many requests. Wait a moment and try again.',
          { reason: 'too-many-requests', retryAfter: Math.max(1, Math.ceil(retryAfterMs / 1000)) },
        );
      }
    }
    decision = await deps.store.update(workspaceId, uid, archived, decide, true);
  }
  switch (decision.kind) {
    case 'write':
      deps.log(archived ? 'workspace archived' : 'workspace restored');
      return { ok: true, archived };
    case 'noop':
      return { ok: true, archived };
    case 'deleting':
      throw new HttpsError('failed-precondition', 'This workspace is being deleted.', {
        reason: 'workspace-deleting',
      });
    default:
      throw new HttpsError(
        'permission-denied',
        'Only the owner can archive or restore a workspace.',
        { reason: 'not-owner' },
      );
  }
}
