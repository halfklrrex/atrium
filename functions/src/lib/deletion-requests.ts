import {
  deleteAccountRequestSchema,
  normalizeEmail,
  type DeleteAccountPlanResult,
  type DeleteAccountResult,
  type DeleteWorkspaceResult,
  type DeletionTransfer,
} from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';
import {
  assertConfirmWord,
  assertNotLastSiteAdmin,
  assertRecentSignIn,
  computeDeletionPlan,
  decideSeal,
  isLastSiteAdmin,
  lockAccount,
  validateDecisions,
  workspaceJobId,
  type AccountLockPorts,
  type PlanInput,
  type SealState,
} from './account-deletion';
import type { CallerActor } from './actor';

/**
 * The callables of GDPR-2 G2 (docs/specs/GDPR-2-export-and-deletion.md, "deleteAccount" and
 * "deleteWorkspace"): `deleteAccount` (`plan`, `start`) and `deleteWorkspace`. Pure logic over a narrow
 * `DeletionRequestStore`, so every refusal is unit tested without Firestore or Auth;
 * `admin-deletion-requests.ts` adapts the Admin SDK. Nothing destructive happens here: `start`
 * creates the job, runs the lock and rings the worker's doorbell, and the worker does the deleting.
 *
 * Security rules of this file:
 * - the person is always `actor.uid` (from the verified token); no input names a uid except the
 *   `newOwnerUid` choices, which are checked against the workspace's current members;
 * - the kill switch is checked first, before any read or write;
 * - `start` needs the typed word, a sign-in at most ten minutes old and not being the last site admin;
 * - a repeated `start` finds the existing job and only repeats the lock (every step is idempotent);
 * - `deleteWorkspace` needs the caller to be the owner (or the owner who already started this very
 *   job, for an idempotent retry), and the workspace name typed;
 * - no log line here carries a name, an email or a workspace name.
 */

/** Minimum time between two calls of the same person (plan, start or workspace deletion). */
export const DELETION_CALL_MIN_INTERVAL_MS = 2000;

/** What the workspace transaction found, and so what the callable does. */
export type WorkspaceDecision = 'started' | 'seal' | 'missing' | 'not-owner' | 'confirm-mismatch';

export interface DeletionRequestStore {
  /** Transaction on `users/{uid}`: refuses a call less than `minIntervalMs` after the last one. A missing user doc is fine. */
  claimCall(uid: string, nowMs: number, minIntervalMs: number): Promise<{ claimed: boolean }>;
  /** Everything `computeDeletionPlan` needs, read from the database. */
  loadPlanInput(uid: string, isLastSiteAdmin: boolean): Promise<PlanInput>;
  /** Every Auth user that carries the `admin` claim. */
  listAdminUids(): Promise<string[]>;
  accountJobExists(uid: string): Promise<boolean>;
  /**
   * Transaction, create-if-absent: `deletionJobs/account-{uid}` with `status: 'running'`,
   * `phase: 'lock'`. Returns `exists` and writes nothing when the job is already there.
   */
  createAccountJob(input: {
    uid: string;
    email: string | null;
    transfers: DeletionTransfer[];
    deleteWorkspaces: string[];
  }): Promise<'created' | 'exists'>;
  lock: AccountLockPorts;
  /**
   * Transaction: when the job has no `lockedAt`, sets it and, only if the phase is still `lock`, moves
   * to `inbox` (the write that starts the worker). Never moves a job backwards.
   */
  markLocked(uid: string, nowMs: number): Promise<void>;
  /**
   * One transaction: reads the workspace and the workspace job's `uid`, asks `decide`, and on `seal`
   * revokes the pending invites, seals the workspace and creates `deletionJobs/workspace-{ws}` at
   * phase `boards`. Returns the decision.
   */
  sealWorkspaceJob(
    workspaceId: string,
    uid: string,
    decide: (ws: (SealState & { name: string }) | null, jobUid: string | null) => WorkspaceDecision,
  ): Promise<WorkspaceDecision>;
}

export interface DeletionRequestDeps {
  store: DeletionRequestStore;
  /** The kill switch, read on every call. */
  enabled: () => boolean;
  now: () => number;
  /** Event names only: nothing here is allowed to log a name, an email or an id. */
  log: (event: string) => void;
}

function assertEnabled(deps: DeletionRequestDeps): void {
  if (!deps.enabled()) {
    throw new HttpsError('unavailable', 'Account deletion is not available yet.');
  }
}

async function assertNotRushed(deps: DeletionRequestDeps, uid: string): Promise<void> {
  const { claimed } = await deps.store.claimCall(uid, deps.now(), DELETION_CALL_MIN_INTERVAL_MS);
  if (!claimed) {
    throw new HttpsError('resource-exhausted', 'Too many requests. Wait a moment and try again.', {
      reason: 'too-many-requests',
    });
  }
}

async function planFor(
  deps: DeletionRequestDeps,
  actor: CallerActor,
): Promise<DeleteAccountPlanResult> {
  const callerIsAdmin = actor.claims.admin === true;
  const adminUids = callerIsAdmin ? await deps.store.listAdminUids() : [];
  const lastAdmin = isLastSiteAdmin(callerIsAdmin, adminUids, actor.uid);
  return computeDeletionPlan(await deps.store.loadPlanInput(actor.uid, lastAdmin));
}

/** `deleteAccount`, actions `plan` and `start`. `data` is the raw callable payload. */
export async function deleteAccount(
  deps: DeletionRequestDeps,
  actor: CallerActor,
  data: unknown,
): Promise<DeleteAccountResult> {
  assertEnabled(deps);
  const raw = (data ?? {}) as { action?: unknown; confirm?: unknown };
  // The typed word first, so a wrong word answers `confirm-mismatch` and not a generic schema error.
  if (raw.action === 'start') assertConfirmWord(String(raw.confirm ?? ''));
  const parsed = deleteAccountRequestSchema.safeParse(data ?? {});
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', 'Invalid deleteAccount request.', parsed.error.issues);
  }
  const request = parsed.data;
  await assertNotRushed(deps, actor.uid);

  if (request.action === 'plan') return planFor(deps, actor);

  assertRecentSignIn(actor.claims.auth_time, deps.now());
  // A retry of a call that timed out: the job is there, so only the lock may be missing. (The plan
  // is not recomputed: the lock may already have cleared the caller's admin claim.)
  if (!(await deps.store.accountJobExists(actor.uid))) {
    const plan = await planFor(deps, actor);
    assertNotLastSiteAdmin(plan.isLastSiteAdmin);
    const choices = validateDecisions(plan, request.decisions, actor.uid);
    await deps.store.createAccountJob({
      uid: actor.uid,
      email: actor.email ? normalizeEmail(actor.email) : null,
      transfers: choices.transfers,
      deleteWorkspaces: choices.deleteWorkspaces,
    });
  }
  // D3: sign-in becomes impossible before anything else. A failure throws; the job exists, so the
  // worker's `lock` phase repeats the same steps.
  await lockAccount(deps.store.lock, actor.uid);
  await deps.store.markLocked(actor.uid, deps.now());
  deps.log('account deletion started');
  return { status: 'started' };
}

/** `deleteWorkspace({ workspaceId, confirmName })`: owner only. */
export async function deleteWorkspace(
  deps: DeletionRequestDeps,
  actor: CallerActor,
  input: { workspaceId: string; confirmName: string },
): Promise<DeleteWorkspaceResult> {
  assertEnabled(deps);
  await assertNotRushed(deps, actor.uid);
  const jobId = workspaceJobId(input.workspaceId);
  const typed = input.confirmName.trim().toLowerCase();
  const decision = await deps.store.sealWorkspaceJob(input.workspaceId, actor.uid, (ws, jobUid) => {
    if (!ws) return 'missing';
    // The owner who already started this very job: an idempotent retry (the seal emptied `roles`).
    if (ws.deletionJobId === jobId && jobUid === actor.uid) return 'started';
    if (decideSeal(ws, jobId, actor.uid) !== 'seal') return 'not-owner';
    return typed !== '' && ws.name.trim().toLowerCase() === typed ? 'seal' : 'confirm-mismatch';
  });
  switch (decision) {
    case 'started':
    case 'seal':
      deps.log('workspace deletion started');
      return { status: 'started' };
    case 'missing':
      throw new HttpsError('not-found', 'That workspace was not found.');
    case 'confirm-mismatch':
      throw new HttpsError('invalid-argument', 'The name does not match.', {
        reason: 'confirm-mismatch',
      });
    default:
      throw new HttpsError('permission-denied', 'Only the owner can delete a workspace.', {
        reason: 'not-owner',
      });
  }
}
