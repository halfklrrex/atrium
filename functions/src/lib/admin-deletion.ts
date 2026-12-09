import {
  avatarStoragePrefix,
  deletionJobKindSchema,
  deletionJobStatusSchema,
  isSafeUid,
  type WorkspaceRole,
} from '@atrium/shared';
import { getAuth } from 'firebase-admin/auth';
import {
  FieldPath,
  FieldValue,
  Timestamp,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type Query,
} from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions/v2';
import { adminApiTokenStore } from '../api/admin-token-store';
import { revokeAllApiTokens } from '../api/tokens';
import { adminMcpStore } from '../mcp/oauth/admin-store';
import { revokeAllMcpGrants } from '../mcp/oauth/grants';
import { accountJobId, decideSeal, planAccessCleanup } from './account-deletion';
import type { DeletionJobReader, DeletionMembershipTx, Unavailable } from './account-deletion';
import { adminAccountAuth } from './admin-account';
import { adminInboxAuth, adminInboxStore } from './admin-inbox';
import { deleteThread } from './inbox';
import { adminMembershipTx, adminTeamMembershipStore } from './membership-admin';
import type {
  DeletionStore,
  EntityKind,
  JobPatch,
  JobState,
  PathAction,
  QuerySpec,
} from './deletion-jobs';
import type { SafetyNetStore } from './deletion-safety-net';

/**
 * Admin SDK adapters for the deletion engine (`deletion-jobs.ts`). Every Firestore access goes through
 * the `Firestore` handle the caller got from `db()` (the named database); nothing here creates a
 * client. `deletion-guards.test.ts` checks that.
 */

/** gRPC status codes the adapters treat as "already as wanted". */
const NOT_FOUND = 5;
const ALREADY_EXISTS = 6;

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;
const isCode = (error: unknown, code: number): boolean => codeOf(error) === code;

const millis = (value: unknown): number | null =>
  value instanceof Timestamp ? value.toMillis() : typeof value === 'number' ? value : null;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

const BATCH = 400;
const SCAN_PAGE = 200;
/** Ids that are safe to put in a Storage prefix or a path: Firestore auto ids and our own. */
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function assertSafeId(id: string): void {
  if (!SAFE_ID.test(id)) throw new Error('Refusing to use an unsafe document id.');
}

export function storagePrefixFor(kind: 'board' | 'doc', id: string): string {
  assertSafeId(id);
  return `${kind === 'board' ? 'boards' : 'docs'}/${id}/`;
}

const COLLECTION: Record<EntityKind, string> = {
  board: 'boards',
  dashboard: 'dashboards',
  doc: 'docs',
};

function toJob(data: DocumentData): JobState | null {
  const kind = deletionJobKindSchema.safeParse(data.kind);
  const status = deletionJobStatusSchema.safeParse(data.status);
  if (!kind.success || !status.success || typeof data.uid !== 'string') return null;
  const counts: Record<string, number> = {};
  for (const [key, value] of Object.entries((data.counts as Record<string, unknown>) ?? {})) {
    if (typeof value === 'number') counts[key] = value;
  }
  const transfers = Array.isArray(data.transfers)
    ? (data.transfers as Array<Record<string, unknown>>).flatMap((t) =>
        typeof t.workspaceId === 'string' && typeof t.newOwnerUid === 'string'
          ? [{ workspaceId: t.workspaceId, newOwnerUid: t.newOwnerUid }]
          : [],
      )
    : [];
  return {
    kind: kind.data,
    uid: data.uid,
    email: typeof data.email === 'string' ? data.email : null,
    workspaceId: typeof data.workspaceId === 'string' ? data.workspaceId : null,
    transfers,
    deleteWorkspaces: strings(data.deleteWorkspaces),
    status: status.data,
    phase: String(data.phase ?? '') as JobState['phase'],
    sub: (data.sub as JobState['sub'] | undefined) ?? {},
    runs: typeof data.runs === 'number' ? data.runs : 0,
    errors: typeof data.errors === 'number' ? data.errors : 0,
    lastError: typeof data.lastError === 'string' ? data.lastError : null,
    counts,
    lockedAt: millis(data.lockedAt),
    notBefore: millis(data.notBefore),
    auditId: typeof data.auditId === 'string' ? data.auditId : null,
    createdAt: millis(data.createdAt) ?? 0,
    updatedAt: millis(data.updatedAt) ?? 0,
  };
}

function toPatchData(patch: JobPatch): DocumentData {
  const data: DocumentData = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    data[key] =
      (key === 'lockedAt' || key === 'notBefore') && typeof value === 'number'
        ? Timestamp.fromMillis(value)
        : value;
  }
  return data;
}

/** The `jobs` side of the engine: one `deletionJobs` document and its `boards` subcollection. */
function jobStore(
  firestore: Firestore,
): Pick<
  DeletionStore,
  'getJob' | 'commitProgress' | 'recordBoard' | 'markBoardDone' | 'listRecordedBoards' | 'finishJob'
> {
  const jobs = firestore.collection('deletionJobs');
  return {
    async getJob(jobId) {
      const snap = await jobs.doc(jobId).get();
      return snap.exists ? toJob(snap.data() ?? {}) : null;
    },
    async commitProgress(jobId, expectedRuns, patch) {
      const ref = jobs.doc(jobId);
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const runs: unknown = snap.get('runs');
        if ((typeof runs === 'number' ? runs : 0) !== expectedRuns) return false;
        tx.update(ref, {
          ...toPatchData(patch),
          runs: expectedRuns + 1,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return true;
      });
    },
    async recordBoard(jobId, boardId) {
      assertSafeId(boardId);
      try {
        await jobs.doc(jobId).collection('boards').doc(boardId).create({ done: false });
      } catch (error) {
        if (!isCode(error, ALREADY_EXISTS)) throw error;
      }
    },
    async markBoardDone(jobId, boardId) {
      await jobs.doc(jobId).collection('boards').doc(boardId).set({ done: true });
    },
    async listRecordedBoards(jobId, after, limit) {
      let query = jobs.doc(jobId).collection('boards').orderBy(FieldPath.documentId()).limit(limit);
      if (after) query = query.startAfter(after);
      const snap = await query.get();
      return snap.docs.map((d) => d.id);
    },
    async finishJob(jobId, auditId, entry) {
      // The audit row holds a random id, a kind, two times and counts: nothing that names anyone.
      try {
        await firestore
          .collection('system')
          .doc('deletionAudit')
          .collection('entries')
          .doc(auditId)
          .create({
            kind: entry.kind,
            startedAt: Timestamp.fromMillis(entry.startedAtMs),
            finishedAt: Timestamp.fromMillis(entry.finishedAtMs),
            counts: entry.counts,
          });
      } catch (error) {
        if (!isCode(error, ALREADY_EXISTS)) throw error;
      }
      await firestore.recursiveDelete(jobs.doc(jobId));
    },
  };
}

/** Deletes refs in batches of 400. A delete of a missing document succeeds. */
async function deleteRefs(
  firestore: Firestore,
  refs: ReadonlyArray<DocumentReference>,
): Promise<void> {
  for (let i = 0; i < refs.length; i += BATCH) {
    const batch = firestore.batch();
    for (const ref of refs.slice(i, i + BATCH)) batch.delete(ref);
    await batch.commit();
  }
}

function queryOf(firestore: Firestore, spec: QuerySpec): Query {
  const base =
    spec.scope === 'group' ? firestore.collectionGroup(spec.name) : firestore.collection(spec.name);
  return base.where(spec.field, spec.op, spec.value);
}

/** Applies a table action to documents: delete, set listed fields, or remove one array entry. */
async function applyAction(
  firestore: Firestore,
  paths: ReadonlyArray<string>,
  action: PathAction,
): Promise<void> {
  const refs = paths.map((p) => firestore.doc(p));
  if (action.type === 'delete') {
    await deleteRefs(firestore, refs);
    return;
  }
  for (let i = 0; i < refs.length; i += BATCH) {
    const chunk = refs.slice(i, i + BATCH);
    const snaps = await firestore.getAll(...chunk);
    const updates: Array<{ ref: DocumentReference; data: DocumentData }> = [];
    for (const snap of snaps) {
      if (!snap.exists) continue;
      let data: DocumentData;
      if (action.type === 'arrayRemove') {
        data = { [action.field]: FieldValue.arrayRemove(action.value) };
      } else {
        data = { ...action.fields };
        if (action.when && snap.get(action.when.field) === action.when.equals) {
          Object.assign(data, action.when.fields);
        }
      }
      updates.push({ ref: snap.ref, data });
    }
    try {
      const batch = firestore.batch();
      for (const u of updates) batch.update(u.ref, u.data);
      await batch.commit();
    } catch (error) {
      if (!isCode(error, NOT_FOUND)) throw error;
      // A document vanished between the read and the write: redo one by one, skipping the gone ones.
      for (const u of updates) {
        try {
          await u.ref.update(u.data);
        } catch (inner) {
          if (!isCode(inner, NOT_FOUND)) throw inner;
        }
      }
    }
  }
}

/** The transaction of the transfer and the removal: the membership writes plus the join dates. */
export function adminDeletionTx(
  firestore: Firestore,
  tx: Parameters<typeof adminMembershipTx>[1],
): DeletionMembershipTx {
  const membership = adminMembershipTx(firestore, tx);
  return {
    getWorkspace: membership.getWorkspace,
    transferOwnership: membership.transferOwnership,
    removeMember: membership.removeMember,
    async listMemberJoins(workspaceId) {
      const snap = await tx.get(
        firestore.collection('workspaces').doc(workspaceId).collection('members'),
      );
      return snap.docs.map((d) => ({ uid: d.id, joinedAtMs: millis(d.get('joinedAt')) ?? 0 }));
    },
    async listUnavailableUids(uids) {
      const unavailable = new Map<string, Unavailable>();
      if (uids.length === 0) return unavailable;
      const users = uids.map((uid) => firestore.collection('users').doc(uid));
      const jobs = uids.map((uid) => firestore.collection('deletionJobs').doc(accountJobId(uid)));
      const snaps = await tx.getAll(...users, ...jobs);
      uids.forEach((uid, i) => {
        const status: unknown = snaps[i]?.get('accountStatus');
        const approved = status === undefined || status === 'approved';
        if (snaps[uids.length + i]?.exists) unavailable.set(uid, 'leaving');
        else if (!approved) unavailable.set(uid, 'unapproved');
      });
      return unavailable;
    },
  };
}

async function tolerateMissingUser(run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (codeOf(error) !== 'auth/user-not-found') throw error;
  }
}

/** Deletes a Storage prefix (`boards/{id}/`, `docs/{id}/`, `avatars/{uid}/`) after a path guard. */
async function deleteStoragePrefix(prefix: string): Promise<void> {
  if (!/^(boards|docs|avatars)\/[A-Za-z0-9_-]{1,128}\/$/.test(prefix)) {
    throw new Error('Refusing to delete an unsafe Storage prefix.');
  }
  await getStorage().bucket().deleteFiles({ prefix });
}

/**
 * Deletes everything under `avatars/{uid}/` (every picture version; nothing there is fine). An unsafe
 * uid is skipped, never thrown on, so one odd record can't stop an account deletion; the prefix
 * comes from the shared helper only.
 */
async function deleteAvatarObjects(uid: string): Promise<void> {
  if (!isSafeUid(uid)) {
    logger.warn('Skipping the avatar delete for an unsafe uid');
    return;
  }
  await deleteStoragePrefix(avatarStoragePrefix(uid));
}

/** Admin SDK adapter for the deletion worker. */
export function adminDeletionStore(firestore: Firestore): DeletionStore {
  const workspaces = firestore.collection('workspaces');
  const account = adminAccountAuth();

  /** `incomingHookIndex`, queued deliveries and similar rows that point at a board or a hook by field. */
  const deleteWhere = async (
    collection: string,
    field: string,
    value: string,
    also?: { field: string; equals: string },
  ): Promise<void> => {
    // Pages of `BATCH` documents ordered by id, so memory stays low however many rows there are; the
    // cursor keeps a row that `also` filters out from being read again.
    let cursor: string | null = null;
    for (;;) {
      let query = firestore
        .collection(collection)
        .where(field, '==', value)
        .orderBy(FieldPath.documentId())
        .limit(BATCH);
      query = also ? query.select(also.field) : query.select();
      if (cursor) query = query.startAfter(cursor);
      const snap = await query.get();
      const refs = snap.docs
        .filter((d) => (also ? d.get(also.field) === also.equals : true))
        .map((d) => d.ref);
      await deleteRefs(firestore, refs);
      if (snap.size < BATCH) return;
      cursor = snap.docs[snap.docs.length - 1]?.id ?? null;
    }
  };

  const deleteIdempotencyRows: DeletionStore['deleteIdempotencyRows'] = async (prefix, limit) => {
    const snap = await firestore
      .collection('apiIdempotency')
      .where(FieldPath.documentId(), '>=', prefix)
      .where(FieldPath.documentId(), '<', `${prefix}\uf8ff`)
      .limit(limit)
      .select()
      .get();
    await deleteRefs(
      firestore,
      snap.docs.map((d) => d.ref),
    );
    return snap.size;
  };

  const deleteEntity: DeletionStore['deleteEntity'] = async (kind, id) => {
    assertSafeId(id);
    if (kind === 'board') {
      // Storage first (files, description images, update attachments), then the documents: a crash in
      // between leaves a sealed, invisible board that the same step retries.
      await deleteStoragePrefix(storagePrefixFor('board', id));
      await deleteWhere('incomingHookIndex', 'boardId', id);
      await deleteWhere('webhookDeliveries', 'boardId', id);
      await firestore.recursiveDelete(firestore.collection('boards').doc(id));
    } else if (kind === 'doc') {
      await deleteStoragePrefix(storagePrefixFor('doc', id));
      // Also removes content/body, content/images and presence/*.
      await firestore.recursiveDelete(firestore.collection('docs').doc(id));
    } else {
      await firestore.recursiveDelete(firestore.collection('dashboards').doc(id));
    }
  };

  const cleanupAccessEntity: DeletionStore['cleanupAccessEntity'] = async (kind, id, uid) => {
    const ref = firestore.collection(COLLECTION[kind]).doc(id);
    const readPlan = (data: DocumentData | undefined) =>
      planAccessCleanup(
        {
          kind: data?.kind === 'private' || data?.kind === 'shareable' ? data.kind : 'main',
          access: (data?.access as Record<string, 'owner' | 'editor' | 'viewer'> | undefined) ?? {},
          accessUids: strings(data?.accessUids),
        },
        uid,
      );
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const decided = await firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return 'none' as const;
        const plan = readPlan(snap.data());
        if (plan.action === 'update') {
          // Only the sharing fields: no `updatedAt`, no `updatedBy`, nothing of the content.
          tx.update(ref, { access: plan.access, accessUids: plan.accessUids });
          return 'updated' as const;
        }
        return plan.action === 'delete' ? ('delete' as const) : ('none' as const);
      });
      if (decided !== 'delete') return decided;
      // Delete only if it is still true outside the transaction (Storage cannot be deleted inside one).
      const again = await ref.get();
      if (again.exists && readPlan(again.data()).action !== 'delete') continue;
      await deleteEntity(kind, id);
      return 'deleted';
    }
    return 'none';
  };

  return {
    ...jobStore(firestore),

    async queryPaths(spec, after, limit) {
      let query = queryOf(firestore, spec).orderBy(FieldPath.documentId()).limit(limit).select();
      if (after) query = query.startAfter(firestore.doc(after));
      const snap = await query.get();
      return snap.docs.map((d) => d.ref.path);
    },
    applyToPaths: (paths, action) => applyAction(firestore, paths, action),

    async listEntityIds(kind, workspaceId, after, limit) {
      let query = firestore
        .collection(COLLECTION[kind])
        .where('workspaceId', '==', workspaceId)
        .orderBy(FieldPath.documentId())
        .limit(limit)
        .select();
      if (after) query = query.startAfter(after);
      const snap = await query.get();
      return snap.docs.map((d) => d.id);
    },
    deleteEntity,
    async listAccessEntities(kind, workspaceId, uid, afterId, limit) {
      // One query on `accessUids` alone (no composite index needed); the workspace is filtered here.
      const found: string[] = [];
      let after: string | null = afterId;
      while (found.length < limit) {
        let query = firestore
          .collection(COLLECTION[kind])
          .where('accessUids', 'array-contains', uid)
          .orderBy(FieldPath.documentId())
          .limit(SCAN_PAGE)
          .select('workspaceId');
        if (after) query = query.startAfter(after);
        const snap = await query.get();
        for (const d of snap.docs) {
          if (!workspaceId || d.get('workspaceId') === workspaceId) found.push(d.id);
          if (found.length >= limit) break;
        }
        if (snap.size < SCAN_PAGE) break;
        after = snap.docs[snap.docs.length - 1]?.id ?? null;
      }
      return found;
    },
    cleanupAccessEntity,

    async getWorkspace(workspaceId) {
      const snap = await workspaces.doc(workspaceId).get();
      if (!snap.exists) return null;
      const jobId: unknown = snap.get('deletionJobId');
      return {
        ownerId: String(snap.get('ownerId') ?? ''),
        memberIds: strings(snap.get('memberIds')),
        roles: (snap.get('roles') as Record<string, WorkspaceRole> | undefined) ?? {},
        deletionJobId: typeof jobId === 'string' && jobId ? jobId : null,
      };
    },
    async sealWorkspace(workspaceId, jobId, ownerUid) {
      const ref = workspaces.doc(workspaceId);
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const jobField: unknown = snap.get('deletionJobId');
        const decision = decideSeal(
          snap.exists
            ? {
                ownerId: String(snap.get('ownerId') ?? ''),
                roles: (snap.get('roles') as Record<string, WorkspaceRole> | undefined) ?? {},
                deletionJobId: typeof jobField === 'string' && jobField ? jobField : null,
              }
            : null,
          jobId,
          ownerUid,
        );
        if (decision === 'seal') {
          // Pending invites are revoked in the same transaction: an invite that outlived the seal
          // must not bring a new member into a workspace that is being deleted (reads before writes).
          const pending = await tx.get(ref.collection('invites').where('status', '==', 'pending'));
          for (const invite of pending.docs) tx.update(invite.ref, { status: 'revoked' });
          // From here no rule grants anything inside the workspace: every one goes through `isWsMember`.
          tx.update(ref, {
            memberIds: [],
            roles: {},
            deletingAt: FieldValue.serverTimestamp(),
            deletionJobId: jobId,
          });
        }
        return decision;
      });
    },
    transaction: (fn) => firestore.runTransaction((tx) => fn(adminDeletionTx(firestore, tx))),
    async listMemberships(uid, after, limit) {
      let query = workspaces
        .where('memberIds', 'array-contains', uid)
        .orderBy(FieldPath.documentId())
        .limit(limit);
      if (after) query = query.startAfter(after);
      const snap = await query.get();
      return snap.docs.map((d) => ({
        workspaceId: d.id,
        ownerId: String(d.get('ownerId') ?? ''),
        role: ((d.get('roles') as Record<string, WorkspaceRole> | undefined) ?? {})[uid] ?? null,
      }));
    },
    async deleteWorkspaceTree(workspaceId) {
      await firestore.recursiveDelete(workspaces.doc(workspaceId));
    },
    async listTeamsWithMember(uid, after, limit) {
      let query = firestore
        .collectionGroup('teams')
        .where('memberUids', 'array-contains', uid)
        .orderBy(FieldPath.documentId())
        .limit(limit)
        .select();
      if (after) query = query.startAfter(firestore.doc(after));
      const snap = await query.get();
      return snap.docs.flatMap((d) => {
        const workspaceId = d.ref.parent.parent?.id;
        return workspaceId ? [{ path: d.ref.path, workspaceId, teamId: d.id }] : [];
      });
    },
    removeFromTeams: (workspaceId, teamIds, uid) =>
      adminTeamMembershipStore(firestore).removeFromTeams(workspaceId, teamIds, uid),

    async deleteUsageRows(uid) {
      const refs: DocumentReference[] = [
        firestore.collection('apiUsage').doc(uid),
        firestore.collection('mcpUsage').doc(uid),
      ];
      // Usage counters are keyed by token id (or `hook_{id}`), so find the person's ids first.
      for (const ref of await firestore
        .collection('users')
        .doc(uid)
        .collection('apiTokens')
        .listDocuments()) {
        refs.push(firestore.collection('apiUsage').doc(ref.id));
      }
      const hooks = await firestore
        .collectionGroup('incomingHooks')
        .where('createdBy', '==', uid)
        .select()
        .get();
      for (const d of hooks.docs) refs.push(firestore.collection('apiUsage').doc(`hook_${d.id}`));
      await deleteRefs(firestore, refs);
      return refs.length;
    },
    async deleteFriendRows(uid, limit) {
      const userDoc = (id: string) => firestore.collection('users').doc(id);
      const own = userDoc(uid).collection('friends');
      const friends = await own.select().limit(limit).get();
      const refs: DocumentReference[] = [];
      for (const d of friends.docs) {
        refs.push(own.doc(d.id));
        refs.push(userDoc(d.id).collection('friends').doc(uid));
      }
      let more = friends.size >= limit;
      // Requests the person sent (with the recipient's decline marker) and received (with the
      // sender's outbox row, which holds the person's email).
      for (const field of ['fromUid', 'toUid']) {
        const snap = await firestore
          .collection('friendRequests')
          .where(field, '==', uid)
          .select('fromUid', 'toUid', 'outboxKey')
          .limit(limit)
          .get();
        for (const d of snap.docs) {
          refs.push(d.ref);
          const toUid = d.get('toUid');
          const fromUid = d.get('fromUid');
          const key = d.get('outboxKey');
          if (field === 'fromUid' && typeof toUid === 'string' && toUid !== '') {
            refs.push(userDoc(toUid).collection('friendRequestStates').doc(d.id));
          }
          if (field === 'toUid' && typeof fromUid === 'string' && typeof key === 'string') {
            if (fromUid !== '' && key !== '') {
              refs.push(userDoc(fromUid).collection('sentFriendRequests').doc(key));
            }
          }
        }
        if (snap.size >= limit) more = true;
        // The server-only cooldown rows that name this person on that side.
        const cooldowns = await firestore
          .collection('friendRequestCooldowns')
          .where(field, '==', uid)
          .select()
          .limit(limit)
          .get();
        for (const d of cooldowns.docs) refs.push(d.ref);
        if (cooldowns.size >= limit) more = true;
      }
      // The person's own decline markers and outbox rows, and any request still queued for delivery.
      for (const name of ['friendRequestStates', 'sentFriendRequests']) {
        const snap = await userDoc(uid).collection(name).select().limit(limit).get();
        for (const d of snap.docs) refs.push(d.ref);
        if (snap.size >= limit) more = true;
      }
      const queued = await firestore
        .collection('friendRequestJobs')
        .where('fromUid', '==', uid)
        .select()
        .limit(limit)
        .get();
      for (const d of queued.docs) refs.push(d.ref);
      if (queued.size >= limit) more = true;
      await deleteRefs(firestore, refs);
      return { removed: refs.length, more };
    },
    async deleteWebhooks(paths) {
      for (const path of paths) {
        const [boards, boardId, , hookId] = path.split('/');
        if (boards !== 'boards' || !boardId || !hookId) throw new Error('Unexpected webhook path.');
        const board = firestore.collection('boards').doc(boardId);
        await deleteRefs(firestore, [
          board.collection('webhooks').doc(hookId),
          board.collection('webhookSecrets').doc(hookId),
        ]);
        await deleteWhere('webhookDeliveries', 'webhookId', hookId, {
          field: 'boardId',
          equals: boardId,
        });
      }
    },
    async deleteIncomingHooks(paths) {
      for (const path of paths) {
        const [boards, boardId, , hookId] = path.split('/');
        if (boards !== 'boards' || !boardId || !hookId) throw new Error('Unexpected hook path.');
        await deleteRefs(firestore, [
          firestore.collection('boards').doc(boardId).collection('incomingHooks').doc(hookId),
          firestore.collection('apiUsage').doc(`hook_${hookId}`),
        ]);
        await deleteWhere('incomingHookIndex', 'hookId', hookId, {
          field: 'boardId',
          equals: boardId,
        });
        // Stored first responses of the hook's POSTs (`hook_{id}_{key}`).
        for (;;) {
          const n = await deleteIdempotencyRows(`hook_${hookId}_`, SCAN_PAGE);
          if (n < SCAN_PAGE) break;
        }
      }
    },
    deleteIdempotencyRows,
    async deleteUserTree(uid) {
      // PROFILE-1: the picture object first, so a failure retries with the user document still there.
      await deleteAvatarObjects(uid);
      // favorites, recents, push tokens, notifications, connected apps, API tokens and the document.
      await firestore.recursiveDelete(firestore.collection('users').doc(uid));
    },

    async listInboxThreadIds(uid, limit) {
      const snap = await firestore
        .collection('inbox')
        .where('senderUid', '==', uid)
        .limit(limit)
        .select()
        .get();
      return snap.docs.map((d) => d.id);
    },
    async deleteInboxThread(threadId, adminUids) {
      await deleteThread(
        { store: adminInboxStore(firestore), auth: adminInboxAuth() },
        threadId,
        adminUids,
      );
    },
    async deleteInboxLimits(uid) {
      await firestore.collection('inboxLimits').doc(uid).delete();
    },
    listAdminUids: () => account.listAdminUids(),

    lock: {
      clearClaims: (uid) => tolerateMissingUser(() => account.setClaims(uid, {})),
      disable: (uid) => tolerateMissingUser(() => account.setDisabled(uid, true)),
      markBlocked: async (uid) => {
        try {
          await firestore.collection('users').doc(uid).update({
            accountStatus: 'blocked',
            statusChangedAt: FieldValue.serverTimestamp(),
            statusChangedBy: 'system:deletion',
          });
        } catch (error) {
          if (!isCode(error, NOT_FOUND)) throw error;
        }
      },
      revokeRefreshTokens: (uid) => tolerateMissingUser(() => account.revokeRefreshTokens(uid)),
      revokeApiTokens: (uid) => revokeAllApiTokens(adminApiTokenStore(firestore), Date.now(), uid),
      revokeMcpGrants: (uid) => revokeAllMcpGrants(adminMcpStore(firestore), Date.now(), uid),
    },
    async deleteAuthUser(uid) {
      await tolerateMissingUser(() => getAuth().deleteUser(uid));
    },
  };
}

/** The bootstrap guard's read: does `deletionJobs/account-{uid}` exist. */
export function adminDeletionJobReader(firestore: Firestore): DeletionJobReader {
  return {
    async accountJobExists(uid) {
      return (await firestore.collection('deletionJobs').doc(accountJobId(uid)).get()).exists;
    },
  };
}

/** The daily purge's view of the jobs: due sweeps, stalled and failed jobs, and the two restarts. */
export function adminSafetyNetStore(firestore: Firestore): SafetyNetStore {
  const jobs = firestore.collection('deletionJobs');
  return {
    async listSweepsDue(nowMs, limit) {
      // Composite index `status asc, notBefore asc` (collection scope).
      const snap = await jobs
        .where('status', '==', 'sweep-pending')
        .where('notBefore', '<=', Timestamp.fromMillis(nowMs))
        .limit(limit)
        .select()
        .get();
      return snap.docs.map((d) => d.id);
    },
    async listStalled(nowMs, staleMs, limit) {
      // `status` alone is a single-field index; the age is checked here, so no new index is needed.
      const failed = await jobs.where('status', '==', 'failed').limit(limit).select().get();
      const running = await jobs
        .where('status', '==', 'running')
        .limit(limit * 2)
        .select('updatedAt')
        .get();
      const stale = running.docs
        .filter((d) => (millis(d.get('updatedAt')) ?? 0) < nowMs - staleMs)
        .map((d) => d.id);
      return [...failed.docs.map((d) => d.id), ...stale].slice(0, limit);
    },
    async startSweep(jobId, nowMs) {
      return firestore.runTransaction(async (tx) => {
        const ref = jobs.doc(jobId);
        const snap = await tx.get(ref);
        const notBefore = millis(snap.get('notBefore'));
        if (!snap.exists || snap.get('status') !== 'sweep-pending') return false;
        if (notBefore === null || notBefore > nowMs) return false;
        const runs: unknown = snap.get('runs');
        tx.update(ref, {
          status: 'running',
          phase: 'sweep',
          sub: {},
          errors: 0,
          lastError: null,
          // A slice still in flight must not write over the restart.
          runs: (typeof runs === 'number' ? runs : 0) + 1,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return true;
      });
    },
    async nudge(jobId, nowMs, staleMs) {
      return firestore.runTransaction(async (tx) => {
        const ref = jobs.doc(jobId);
        const snap = await tx.get(ref);
        if (!snap.exists) return false;
        const status: unknown = snap.get('status');
        const stale = (millis(snap.get('updatedAt')) ?? 0) < nowMs - staleMs;
        if (!(status === 'failed' || (status === 'running' && stale))) return false;
        const runs: unknown = snap.get('runs');
        tx.update(ref, {
          status: 'running',
          errors: 0,
          nudgedAt: Timestamp.fromMillis(nowMs),
          runs: (typeof runs === 'number' ? runs : 0) + 1,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return true;
      });
    },
  };
}
