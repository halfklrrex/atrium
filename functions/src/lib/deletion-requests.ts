import {
  deleteAccountRequestSchema,
  deleteWorkspaceRequestSchema,
  normalizeEmail,
  type DeleteAccountPlanResult,
  type DeleteAccountResult,
  type DeleteWorkspaceResult,
  type DeletionTransfer,
} from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';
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

/** A workspace id is one path segment: letters, digits, `-` and `_`, never a `/`. */
const workspaceInputSchema = deleteWorkspaceRequestSchema.extend({
  workspaceId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
});

/** What the workspace transaction found, and so what the callable does. */
export type WorkspaceDecision = 'started' | 'seal' | 'missing' | 'not-owner' | 'confirm-mismatch';

export interface DeletionRequestStore {
  /**
   * Transaction on `users/{uid}`: refuses a call less than `minIntervalMs` after the last one
   * (`retryAfterMs` says how long to wait). A missing user doc is fine.
   */
  claimCall(
    uid: string,
    nowMs: number,
    minIntervalMs: number,
    kind: 'plan' | 'write',
  ): Promise<{ claimed: boolean; retryAfterMs: number }>;
  /**
   * Whether the caller may still act: `accountOk` is false when `users/{uid}.accountStatus` is set
   * and is not `approved` (a locked or blocked account); `jobExists` when `deletionJobs/account-{uid}` exists.
   */
  getCallerState(uid: string): Promise<{ accountOk: boolean; jobExists: boolean }>;
  /** Which of these people have their own deletion running (`deletionJobs/account-{uid}` exists). */
  leavingUids(uids: string[]): Promise<Set<string>>;
  /** Which of these people cannot inherit a workspace: leaving, or an `accountStatus` other than approved. */
  ineligibleUids(uids: string[]): Promise<Set<string>>;
  /** Everything `computeDeletionPlan` needs, read from the database. */
  loadPlanInput(uid: string, isLastSiteAdmin: boolean): Promise<PlanInput>;
  /** Every enabled Auth user that carries the `admin` claim. */
  listAdminUids(): Promise<string[]>;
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
    /** False: read and decide only, write nothing. */
    write: boolean,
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
    throw new HttpsError('unavailable', 'Account deletion is not available yet.', {
      reason: 'kill-switch',
    });
  }
}

async function assertNotRushed(
  deps: DeletionRequestDeps,
  uid: string,
  kind: 'plan' | 'write',
): Promise<void> {
  const { claimed, retryAfterMs } = await deps.store.claimCall(
    uid,
    deps.now(),
    DELETION_CALL_MIN_INTERVAL_MS,
    kind,
  );
  if (!claimed) {
    throw new HttpsError('resource-exhausted', 'Too many requests. Wait a moment and try again.', {
      reason: 'too-many-requests',
      retryAfter: Math.max(1, Math.ceil(retryAfterMs / 1000)),
    });
  }
}

/**
 * A token minted before the lock or a block still passes `actorFromRequest`, so the database is
 * asked: an account that is locked, blocked or already being deleted can do nothing here. A repeated
 * `start` (`allowExistingJob`) may still repeat the lock of its own job.
 */
async function assertCallerActive(
  deps: DeletionRequestDeps,
  uid: string,
  allowExistingJob: boolean,
): Promise<{ jobExists: boolean }> {
  const state = await deps.store.getCallerState(uid);
  if (state.jobExists && allowExistingJob) return { jobExists: true };
  if (state.jobExists) {
    throw new HttpsError('permission-denied', 'This account is being deleted.', {
      reason: 'account-deleting',
    });
  }
  if (!state.accountOk) {
    throw new HttpsError('permission-denied', "Your account can't do this.", {
      reason: 'account-not-approved',
    });
  }
  return { jobExists: false };
}

async function planFor(
  deps: DeletionRequestDeps,
  actor: CallerActor,
): Promise<DeleteAccountPlanResult> {
  // The directory is the truth, not the token: a stale claim must not decide who the last admin is.
  const adminUids = await deps.store.listAdminUids();
  const lastAdmin = isLastSiteAdmin(adminUids.includes(actor.uid), adminUids, actor.uid);
  const input = await deps.store.loadPlanInput(actor.uid, lastAdmin);
  const others = new Set<string>();
  for (const ws of input.workspaces) {
    if (ws.ownerId !== actor.uid) continue;
    for (const uid of Object.keys(ws.roles)) if (uid !== actor.uid) others.add(uid);
  }
  const list = [...others];
  // Only members who are leaving drop out of the plan (their own job removes them). A blocked or
  // pending member stays, so the workspace stays shared and the owner must choose: a block can be
  // undone, a deletion cannot. They are just never offered as the new owner.
  const leaving = list.length > 0 ? await deps.store.leavingUids(list) : new Set<string>();
  const ineligible = list.length > 0 ? await deps.store.ineligibleUids(list) : new Set<string>();
  const plan = computeDeletionPlan({
    ...input,
    workspaces: input.workspaces.map((ws) =>
      ws.ownerId === actor.uid
        ? {
            ...ws,
            roles: Object.fromEntries(
              Object.entries(ws.roles).filter(([uid]) => !leaving.has(uid)),
            ),
          }
        : ws,
    ),
  });
  return {
    ...plan,
    ownedShared: plan.ownedShared.map((ws) => ({
      ...ws,
      otherMembers: ws.otherMembers.filter((m) => !ineligible.has(m.uid)),
    })),
  };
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

  if (request.action === 'plan') {
    await assertCallerActive(deps, actor.uid, false);
    await assertNotRushed(deps, actor.uid, 'plan');
    return planFor(deps, actor);
  }

  // The cheap checks come before the rate limit, so the web flow's automatic retry after
  // `recent-sign-in` or `plan-changed` is not answered with `too-many-requests`.
  assertRecentSignIn(actor.claims.auth_time, deps.now());
  const { jobExists } = await assertCallerActive(deps, actor.uid, true);
  // A retry of a call that timed out: the job is there, so only the lock may be missing. (The plan
  // is not recomputed: the lock may already have cleared the caller's admin claim.) The read-only
  // checks run before the rate-limit slot is claimed, so the dialog's reload after `plan-changed` or
  // `last-site-admin` is not answered with `too-many-requests`; the slot is claimed once we write.
  let choices: ReturnType<typeof validateDecisions> | null = null;
  if (!jobExists) {
    const plan = await planFor(deps, actor);
    assertNotLastSiteAdmin(plan.isLastSiteAdmin);
    choices = validateDecisions(plan, request.decisions, actor.uid);
  }
  await assertNotRushed(deps, actor.uid, 'write');
  if (choices) {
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
  data: unknown,
): Promise<DeleteWorkspaceResult> {
  // Kill switch first, then the input.
  assertEnabled(deps);
  const parsed = workspaceInputSchema.safeParse(data ?? {});
  if (!parsed.success) {
    throw new HttpsError(
      'invalid-argument',
      'Invalid deleteWorkspace request.',
      parsed.error.issues,
    );
  }
  const input = parsed.data;
  await assertCallerActive(deps, actor.uid, false);
  const jobId = workspaceJobId(input.workspaceId);
  const typed = input.confirmName.trim().toLowerCase();
  const decide = (ws: (SealState & { name: string }) | null, jobUid: string | null) => {
    if (!ws) return 'missing' as const;
    // The owner who already started this very job: an idempotent retry (the seal emptied `roles`).
    if (ws.deletionJobId === jobId && jobUid === actor.uid) return 'started' as const;
    if (decideSeal(ws, jobId, actor.uid) !== 'seal') return 'not-owner' as const;
    return typed !== '' && ws.name.trim().toLowerCase() === typed
      ? ('seal' as const)
      : ('confirm-mismatch' as const);
  };
  // Dry run first: a wrong name or a non-owner is answered without using up the rate-limit slot.
  let decision = await deps.store.sealWorkspaceJob(input.workspaceId, actor.uid, decide, false);
  if (decision === 'seal') {
    await assertNotRushed(deps, actor.uid, 'write');
    decision = await deps.store.sealWorkspaceJob(input.workspaceId, actor.uid, decide, true);
  }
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
