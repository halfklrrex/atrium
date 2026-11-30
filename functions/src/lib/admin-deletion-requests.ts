import { ADMIN_CLAIM, type WorkspaceRole } from '@atrium/shared';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { accountJobId, workspaceJobId, type PlanInput } from './account-deletion';
import { adminAccountAuth } from './admin-account';
import { adminDeletionStore } from './admin-deletion';
import type { DeletionRequestStore } from './deletion-requests';

/** The owned workspaces a plan reads at most; a family-scale cap, far above any real account. */
const PLAN_WORKSPACE_CAP = 500;
/** gRPC code of a `create` on an existing document. */
const ALREADY_EXISTS = 6;

const baseJob = (kind: 'account' | 'workspace') => ({
  kind,
  status: 'running',
  sub: {},
  runs: 0,
  errors: 0,
  lastError: null,
  counts: {},
  lockedAt: null,
  notBefore: null,
  auditId: null,
});

/** Admin SDK adapter for the `deleteAccount` and `deleteWorkspace` callables. */
export function adminDeletionRequestStore(firestore: Firestore): DeletionRequestStore {
  const jobs = firestore.collection('deletionJobs');
  const workspaces = firestore.collection('workspaces');
  const account = adminAccountAuth();
  // The lock ports are the worker's own, so the callable and the worker's `lock` phase cannot differ.
  const { lock } = adminDeletionStore(firestore);

  return {
    async claimCall(uid, nowMs, minIntervalMs, kind) {
      const field = kind === 'plan' ? 'lastDeletionPlanAt' : 'lastDeletionCallAt';
      const ref = firestore.collection('users').doc(uid);
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        // No user document (a retry after the deletion removed it): nothing to rate limit against.
        if (!snap.exists) return { claimed: true, retryAfterMs: 0 };
        const last: unknown = snap.get(field);
        const lastMs = last instanceof Timestamp ? last.toMillis() : null;
        if (lastMs !== null && nowMs - lastMs < minIntervalMs) {
          return { claimed: false, retryAfterMs: minIntervalMs - (nowMs - lastMs) };
        }
        tx.update(ref, { [field]: Timestamp.fromMillis(nowMs) });
        return { claimed: true, retryAfterMs: 0 };
      });
    },

    async getCallerState(uid) {
      const [user, job] = await Promise.all([
        firestore.collection('users').doc(uid).get(),
        jobs.doc(accountJobId(uid)).get(),
      ]);
      const status: unknown = user.get('accountStatus');
      // A legacy document without the field counts as approved, like `bootstrapUser` does.
      const accountOk = status === undefined || status === null || status === 'approved';
      return { accountOk, jobExists: job.exists };
    },

    async leavingUids(uids) {
      const snaps = await firestore.getAll(...uids.map((u) => jobs.doc(accountJobId(u))), {
        fieldMask: ['uid'],
      });
      return new Set(uids.filter((_, i) => snaps[i]?.exists));
    },

    async ineligibleUids(uids) {
      const out = await this.leavingUids(uids);
      const users = await firestore.getAll(
        ...uids.map((u) => firestore.collection('users').doc(u)),
        { fieldMask: ['accountStatus'] },
      );
      users.forEach((snap, i) => {
        const status: unknown = snap.get('accountStatus');
        if (status !== undefined && status !== null && status !== 'approved')
          out.add(uids[i] ?? '');
      });
      return out;
    },

    async loadPlanInput(uid, isLastSiteAdmin): Promise<PlanInput> {
      const snap = await workspaces
        .where('memberIds', 'array-contains', uid)
        .limit(PLAN_WORKSPACE_CAP + 1)
        .get();
      // Never plan from a truncated list: a workspace missing from the plan would be left behind.
      if (snap.size > PLAN_WORKSPACE_CAP) {
        throw new HttpsError(
          'failed-precondition',
          'This account is in too many workspaces to delete in one step. Leave some first.',
        );
      }
      const planWorkspaces: PlanInput['workspaces'] = snap.docs.map((d) => ({
        workspaceId: d.id,
        name: String(d.get('name') ?? ''),
        icon: d.get('icon'),
        color: String(d.get('color') ?? ''),
        ownerId: String(d.get('ownerId') ?? ''),
        roles: (d.get('roles') as Record<string, WorkspaceRole> | undefined) ?? {},
      }));
      const memberDocs: Record<string, PlanInput['memberDocs'][string]> = {};
      const boardCounts: Record<string, number> = {};
      for (const ws of planWorkspaces) {
        const others = Object.keys(ws.roles).filter((u) => u !== uid);
        if (ws.ownerId !== uid || others.length === 0) continue;
        const refs = others.map((other) =>
          workspaces.doc(ws.workspaceId).collection('members').doc(other),
        );
        const docs = await firestore.getAll(...refs, { fieldMask: ['displayName', 'email'] });
        memberDocs[ws.workspaceId] = docs.map((m, i) => ({
          uid: others[i] ?? m.id,
          displayName: m.exists ? ((m.get('displayName') as string | undefined) ?? null) : null,
          email: m.exists ? ((m.get('email') as string | undefined) ?? null) : null,
        }));
        const count = await firestore
          .collection('boards')
          .where('workspaceId', '==', ws.workspaceId)
          .count()
          .get();
        boardCounts[ws.workspaceId] = count.data().count;
      }
      return { uid, workspaces: planWorkspaces, memberDocs, boardCounts, isLastSiteAdmin };
    },

    async listAdminUids() {
      // Only enabled admins count: a disabled admin cannot approve anyone. (Two admins deleting at
      // the same moment can both pass this check; accepted at family scale, see the spec.)
      const admins: string[] = [];
      let token: string | undefined;
      do {
        const page = await account.listUsers(1000, token);
        for (const user of page.users) {
          if (user.claims[ADMIN_CLAIM] === true && !user.disabled) admins.push(user.uid);
        }
        token = page.nextPageToken ?? undefined;
      } while (token);
      return admins;
    },

    async createAccountJob({ uid, email, transfers, deleteWorkspaces }) {
      const ref = jobs.doc(accountJobId(uid));
      return firestore.runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists) return 'exists' as const;
        tx.create(ref, {
          ...baseJob('account'),
          uid,
          email,
          workspaceId: null,
          transfers,
          deleteWorkspaces,
          phase: 'lock',
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return 'created' as const;
      });
    },

    lock,

    async markLocked(uid, nowMs) {
      const ref = jobs.doc(accountJobId(uid));
      await firestore.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.get('lockedAt') != null) return;
        const runs: unknown = snap.get('runs');
        tx.update(ref, {
          lockedAt: Timestamp.fromMillis(nowMs),
          // Only forward: a worker slice may already have moved past `lock`.
          ...(snap.get('phase') === 'lock' ? { phase: 'inbox', sub: {} } : {}),
          // A slice in flight must not write over this (it compares `runs`).
          runs: (typeof runs === 'number' ? runs : 0) + 1,
          updatedAt: FieldValue.serverTimestamp(),
        });
      });
    },

    async sealWorkspaceJob(workspaceId, uid, decide, write) {
      const ref = workspaces.doc(workspaceId);
      const jobRef = jobs.doc(workspaceJobId(workspaceId));
      return firestore
        .runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          const jobSnap = await tx.get(jobRef);
          const jobField: unknown = snap.get('deletionJobId');
          const jobUid: unknown = jobSnap.get('uid');
          const decision = decide(
            snap.exists
              ? {
                  name: String(snap.get('name') ?? ''),
                  ownerId: String(snap.get('ownerId') ?? ''),
                  roles: (snap.get('roles') as Record<string, WorkspaceRole> | undefined) ?? {},
                  deletionJobId: typeof jobField === 'string' && jobField ? jobField : null,
                }
              : null,
            jobSnap.exists && typeof jobUid === 'string' ? jobUid : null,
          );
          if (decision !== 'seal' || !write) return decision;
          // Pending invites are revoked in the same transaction, like the worker's seal: an invite
          // that outlived the seal must not bring a member into a workspace being deleted.
          const pending = await tx.get(ref.collection('invites').where('status', '==', 'pending'));
          for (const invite of pending.docs) tx.update(invite.ref, { status: 'revoked' });
          // From here no rule grants anything inside the workspace: every one goes through `isWsMember`.
          tx.update(ref, {
            memberIds: [],
            roles: {},
            deletingAt: FieldValue.serverTimestamp(),
            deletionJobId: workspaceJobId(workspaceId),
          });
          tx.create(jobRef, {
            ...baseJob('workspace'),
            uid,
            email: null,
            workspaceId,
            transfers: [],
            deleteWorkspaces: [],
            phase: 'boards',
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
          return decision;
        })
        .catch((error: unknown) => {
          // A leftover job of this workspace that did not seal it: do not guess, ask for a person to look.
          if ((error as { code?: unknown }).code === ALREADY_EXISTS) {
            throw new HttpsError(
              'failed-precondition',
              'A deletion of this workspace is already in progress. Try again later.',
            );
          }
          throw error;
        });
    },
  };
}
