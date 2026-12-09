import { randomUUID } from 'node:crypto';
import {
  ACCOUNT_DELETION_PHASES,
  DELETED_USER_NAME,
  DELETE_ACCOUNT_SWEEP_DELAY_MS,
  DELETE_WORKSPACE_SWEEP_DELAY_MS,
  DELETION_JOB_MAX_ERRORS,
  DELETION_SCRUB_STEPS,
  WORKSPACE_DELETION_PHASES,
  type DeletionJobKind,
  type DeletionJobPhase,
  type DeletionJobStatus,
  type DeletionJobSub,
  type DeletionScrubStep,
  type DeletionTransfer,
  type WorkspaceDeletionPhase,
  type WorkspaceRole,
} from '@atrium/shared';
import {
  isSealedBy,
  leaveInTransaction,
  lockAccount,
  ownershipOf,
  transferAndLeaveInTransaction,
  type AccountLockPorts,
  type DeletionMembershipTx,
  type SealDecision,
} from './account-deletion';

/**
 * The deletion engine (GDPR-2 G2, docs/specs/GDPR-2-export-and-deletion.md, "The worker"). A job is a
 * state machine in `deletionJobs/{jobId}`: every write to it triggers one **slice** of work, which
 * does a bounded amount, then records its progress with a compare-and-set on `runs`. Everything the
 * worker needs goes through the injected `DeletionStore`, so the whole engine is unit tested with an
 * in-memory store; `admin-deletion.ts` is the Admin SDK adapter.
 *
 * Security invariants (tests in `deletion-jobs.test.ts` unless noted):
 * 1. **The lock comes first.** An account job refuses every phase except `lock` until `lockedAt` is
 *    set (`effectivePhase`). Nothing destructive can run on an account someone can still sign in to.
 * 2. **The seal is the first write of every workspace deletion**, and every later sub-phase deletes
 *    only inside a workspace that this very job sealed (`isSealedBy`). A workspace the person does
 *    not own, or that was transferred, or that another job sealed, is never touched.
 * 3. **A transfer is atomic with the removal** of the old owner (`transferAndLeaveInTransaction`).
 * 4. **Access cleanup never deletes an entity that still has another explicit member**
 *    (`planAccessCleanup`, tested in `account-deletion.test.ts`).
 * 5. **The Auth user is deleted last**, only after the sweep pass and never before `notBefore`.
 * 6. **No names, emails or contents in job ids, logs, `lastError` or the audit row.** Errors are
 *    reduced to `phase: code`. The job holds the email only until the job is deleted.
 * 7. **Nothing reads the event payload.** `runDeletionSlice` takes a job id and reads the job from
 *    the database (`deletion-guards.test.ts` checks the trigger).
 * 8. **A duplicate or concurrent slice does nothing.** Progress is written only if `runs` still equals
 *    the value read; the work itself is idempotent, so a repeat is harmless.
 */

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

export interface JobState {
  kind: DeletionJobKind;
  /** Account: the person. Workspace: the owner who asked. */
  uid: string;
  email: string | null;
  workspaceId: string | null;
  transfers: DeletionTransfer[];
  deleteWorkspaces: string[];
  status: DeletionJobStatus;
  phase: DeletionJobPhase;
  sub: DeletionJobSub;
  runs: number;
  errors: number;
  lastError: string | null;
  counts: Record<string, number>;
  /** Epoch milliseconds. */
  lockedAt: number | null;
  notBefore: number | null;
  auditId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** What a slice writes back (the store adds `runs + 1` and `updatedAt`). */
export type JobPatch = Partial<
  Pick<
    JobState,
    | 'status'
    | 'phase'
    | 'sub'
    | 'counts'
    | 'errors'
    | 'lastError'
    | 'deleteWorkspaces'
    | 'lockedAt'
    | 'notBefore'
    | 'auditId'
  >
>;

export interface AuditEntry {
  kind: DeletionJobKind;
  startedAtMs: number;
  finishedAtMs: number;
  counts: Record<string, number>;
}

/** A collection-group (`group`) or top-level collection (`collection`) query on one field. */
export interface QuerySpec {
  scope: 'group' | 'collection';
  name: string;
  field: string;
  op: '==' | 'array-contains';
  value: string;
}

/** What to do with documents found by a query. Only these three; none touches `updatedAt`. */
export type PathAction =
  | { type: 'delete' }
  | {
      type: 'set';
      fields: Record<string, unknown>;
      /** Extra fields set only when the document's `field` equals `equals` (a pending invite). */
      when?: { field: string; equals: unknown; fields: Record<string, unknown> };
    }
  | { type: 'arrayRemove'; field: string; value: string };

export type EntityKind = 'board' | 'dashboard' | 'doc';
export type AccessResult = 'none' | 'updated' | 'deleted';

export interface WorkspaceInfo {
  ownerId: string;
  memberIds: string[];
  roles: Record<string, WorkspaceRole>;
  deletionJobId: string | null;
}

export interface DeletionStore {
  // --- the job document
  getJob(jobId: string): Promise<JobState | null>;
  /**
   * Transaction: when the job exists and `runs === expectedRuns`, applies the patch with
   * `runs + 1` and `updatedAt`, and returns true. Otherwise writes nothing and returns false.
   */
  commitProgress(jobId: string, expectedRuns: number, patch: JobPatch): Promise<boolean>;
  recordBoard(jobId: string, boardId: string): Promise<void>;
  markBoardDone(jobId: string, boardId: string): Promise<void>;
  /** Recorded board ids in id order after the cursor. */
  listRecordedBoards(jobId: string, after: string | null, limit: number): Promise<string[]>;
  /** Writes the audit row (`create`; an existing one is fine), then deletes the job and its subcollection. */
  finishJob(jobId: string, auditId: string, entry: AuditEntry): Promise<void>;

  // --- generic query and write (the scrubs and the uid-keyed rows)
  /** Document paths matching the query, in path order after the cursor path. */
  queryPaths(spec: QuerySpec, after: string | null, limit: number): Promise<string[]>;
  applyToPaths(paths: ReadonlyArray<string>, action: PathAction): Promise<void>;

  // --- boards, dashboards, docs
  listEntityIds(
    kind: EntityKind,
    workspaceId: string,
    after: string | null,
    limit: number,
  ): Promise<string[]>;
  /** Board: Storage prefix first, then `recursiveDelete`. Doc: Storage prefix, then `recursiveDelete`. */
  deleteEntity(kind: EntityKind, id: string): Promise<void>;
  /** Ids of entities whose `accessUids` contain the uid, in id order after the cursor, in one workspace (or any when null). */
  listAccessEntities(
    kind: EntityKind,
    workspaceId: string | null,
    uid: string,
    after: string | null,
    limit: number,
  ): Promise<string[]>;
  /** One transaction on the entity: `planAccessCleanup`, then update, or delete (with Storage). */
  cleanupAccessEntity(kind: EntityKind, id: string, uid: string): Promise<AccessResult>;

  // --- workspaces
  getWorkspace(workspaceId: string): Promise<WorkspaceInfo | null>;
  /** Transaction: `decideSeal`, and on `seal` writes `memberIds: []`, `roles: {}`, `deletingAt`, `deletionJobId`. */
  sealWorkspace(workspaceId: string, jobId: string, ownerUid: string): Promise<SealDecision>;
  transaction<T>(fn: (tx: DeletionMembershipTx) => Promise<T>): Promise<T>;
  /** `workspaces where memberIds array-contains uid`, in id order after the cursor. */
  listMemberships(
    uid: string,
    after: string | null,
    limit: number,
  ): Promise<Array<{ workspaceId: string; ownerId: string; role: WorkspaceRole | null }>>;
  /** `recursiveDelete(workspaces/{id})`: members, invites, folders, templates, teams. */
  deleteWorkspaceTree(workspaceId: string): Promise<void>;
  /** Teams (any workspace) whose `memberUids` contain the uid, in path order after the cursor path. */
  listTeamsWithMember(
    uid: string,
    after: string | null,
    limit: number,
  ): Promise<Array<{ path: string; workspaceId: string; teamId: string }>>;
  removeFromTeams(workspaceId: string, teamIds: string[], uid: string): Promise<void>;

  // --- the person's own rows
  /** `apiUsage` (uid, each token id, each incoming hook) and `mcpUsage` counters. */
  deleteUsageRows(uid: string): Promise<number>;
  /**
   * FRIENDS-1: removes up to `limit` of the person's friendships from BOTH sides (their own
   * `users/{uid}/friends/{friend}` and the friend's `users/{friend}/friends/{uid}`) and up to `limit`
   * `friendRequests` they sent and `limit` they received. `more` is true when a page was full.
   */
  deleteFriendRows(uid: string, limit: number): Promise<{ removed: number; more: boolean }>;
  /** Webhook documents (paths `boards/{b}/webhooks/{id}`) with their secret and queued deliveries. */
  deleteWebhooks(paths: ReadonlyArray<string>): Promise<void>;
  /** Incoming hooks (paths `boards/{b}/incomingHooks/{id}`) with their index rows, counters and idempotency rows. */
  deleteIncomingHooks(paths: ReadonlyArray<string>): Promise<void>;
  /** Deletes up to `limit` `apiIdempotency` rows whose id starts with the prefix; returns how many. */
  deleteIdempotencyRows(prefix: string, limit: number): Promise<number>;
  deleteUserTree(uid: string): Promise<void>;

  // --- the Inbox
  listInboxThreadIds(uid: string, limit: number): Promise<string[]>;
  deleteInboxThread(threadId: string, adminUids: ReadonlyArray<string>): Promise<void>;
  deleteInboxLimits(uid: string): Promise<void>;
  listAdminUids(): Promise<string[]>;

  // --- Auth
  lock: AccountLockPorts;
  /** `auth.deleteUser(uid)`; a missing user is fine. */
  deleteAuthUser(uid: string): Promise<void>;
}

export interface DeletionLogger {
  info(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

export interface DeletionDeps {
  store: DeletionStore;
  now: () => number;
  logger: DeletionLogger;
  /** Waits after a failed slice so a short outage does not use up the 20 tries at once. */
  sleep?: (ms: number) => Promise<void>;
  newId?: () => string;
  /** Slice limits (tests shrink them to cut a phase into many slices). */
  maxSliceMs?: number;
  maxSliceOps?: number;
}

// ---------------------------------------------------------------------------------------------
// Limits, budget, counters
// ---------------------------------------------------------------------------------------------

/** A slice stops after this long or this many document operations, whichever comes first. */
export const SLICE_MAX_MS = 240_000;
export const SLICE_MAX_OPS = 2000;
const PAGE = 200;
const SMALL_PAGE = 25;
/** Webhooks and incoming hooks each delete several linked rows, so a page is small and costly. */
const HOOK_PAGE = 5;
const HOOK_COST = 20;

class Budget {
  private readonly startedAt: number;
  private ops = 0;
  constructor(
    private readonly now: () => number,
    private readonly maxMs: number,
    private readonly maxOps: number,
  ) {
    this.startedAt = now();
  }
  spend(n = 1): void {
    this.ops += n;
  }
  /** Whether another unit of work may start. */
  more(): boolean {
    return this.ops < this.maxOps && this.now() - this.startedAt < this.maxMs;
  }
}

interface Ctx {
  store: DeletionStore;
  budget: Budget;
  now: () => number;
  jobId: string;
  newId: () => string;
  /** What this slice did, merged into the job's `counts` when the progress is written. */
  counts: Record<string, number>;
  count(key: string, n?: number): void;
  adminUids(): Promise<string[]>;
}

interface Outcome {
  done: boolean;
  /** The cursor to save when not done. */
  sub?: DeletionJobSub;
  /** When done: the phase to run next (default: the next one in the list). */
  goto?: DeletionJobPhase;
  /** When done: the cursor of the next phase (default empty). */
  nextSub?: DeletionJobSub;
  patch?: JobPatch;
  /** The job document no longer exists (`finish`). */
  jobDeleted?: boolean;
}

const notDone = (sub: DeletionJobSub, patch?: JobPatch): Outcome => ({ done: false, sub, patch });
const finished = (more: Omit<Outcome, 'done'> = {}): Outcome => ({ done: true, ...more });

// ---------------------------------------------------------------------------------------------
// Phases
// ---------------------------------------------------------------------------------------------

const nextPhase = (kind: DeletionJobKind, phase: DeletionJobPhase): DeletionJobPhase | null => {
  const list: readonly DeletionJobPhase[] =
    kind === 'account' ? ACCOUNT_DELETION_PHASES : WORKSPACE_DELETION_PHASES;
  const index = list.indexOf(phase);
  return index >= 0 ? (list[index + 1] ?? null) : null;
};

/**
 * The phase to run now. Invariant 1: an account job without `lockedAt` runs `lock` first, whatever its
 * `phase` says, so no destructive step can precede the lock.
 */
export function effectivePhase(job: JobState): DeletionJobPhase {
  return job.kind === 'account' && job.lockedAt === null ? 'lock' : job.phase;
}

/** A cursor made of a step name and the last path, kept in `sub.after` where `sub` has no field for the step. */
export function encodeCursor(step: string, after: string | null): string {
  return `${step}|${after ?? ''}`;
}
export function decodeCursor(raw: string | null | undefined): {
  step: string | null;
  after: string | null;
} {
  if (!raw) return { step: null, after: null };
  const cut = raw.indexOf('|');
  if (cut < 0) return { step: null, after: null };
  const after = raw.slice(cut + 1);
  return { step: raw.slice(0, cut), after: after || null };
}

interface StepResult {
  done: boolean;
  after: string | null;
}

/**
 * Runs named steps in order with a resumable cursor: a step returns `done` or the path to continue
 * after. Returns the step and cursor to save when the budget runs out, or null when every step is done.
 */
async function runSteps<S extends string>(
  ctx: Ctx,
  steps: ReadonlyArray<S>,
  cursor: { step: string | null; after: string | null },
  run: (step: S, after: string | null) => Promise<StepResult>,
): Promise<{ step: S; after: string | null } | null> {
  let index = cursor.step ? Math.max(0, steps.indexOf(cursor.step as S)) : 0;
  let after = cursor.step && steps.includes(cursor.step as S) ? cursor.after : null;
  while (index < steps.length) {
    const step = steps[index] as S;
    const result = await run(step, after);
    if (!result.done) return { step, after: result.after };
    index += 1;
    after = null;
    const next = steps[index];
    if (next !== undefined && !ctx.budget.more()) return { step: next, after: null };
  }
  return null;
}

/** Pages through a query and hands each page to `handle`; resumable by the last path. */
async function pageQuery(
  ctx: Ctx,
  spec: QuerySpec,
  after: string | null,
  handle: (paths: string[]) => Promise<void>,
  pageSize = PAGE,
  spend = 1,
): Promise<StepResult> {
  let cursor = after;
  for (;;) {
    const paths = await ctx.store.queryPaths(spec, cursor, pageSize);
    if (paths.length === 0) return { done: true, after: null };
    await handle(paths);
    ctx.budget.spend(paths.length * spend);
    if (paths.length < pageSize) return { done: true, after: null };
    cursor = paths[paths.length - 1] ?? null;
    if (!ctx.budget.more()) return { done: false, after: cursor };
  }
}

// --- lock

async function phaseLock(ctx: Ctx, job: JobState): Promise<Outcome> {
  if (job.lockedAt === null) {
    await lockAccount(ctx.store.lock, job.uid);
    ctx.budget.spend(5);
    return finished({
      goto: job.phase === 'lock' ? 'inbox' : job.phase,
      nextSub: job.phase === 'lock' ? {} : job.sub,
      patch: { lockedAt: ctx.now() },
    });
  }
  return finished();
}

// --- inbox

async function phaseInbox(ctx: Ctx, job: JobState): Promise<Outcome> {
  for (;;) {
    const ids = await ctx.store.listInboxThreadIds(job.uid, SMALL_PAGE);
    if (ids.length === 0) break;
    const admins = await ctx.adminUids();
    for (const id of ids) {
      await ctx.store.deleteInboxThread(id, admins);
      ctx.count('threads');
      ctx.budget.spend(10);
    }
    if (!ctx.budget.more()) return notDone({});
  }
  await ctx.store.deleteInboxLimits(job.uid);
  return finished();
}

// --- access cleanup (boards, dashboards and docs of a workspace, or of every workspace)

const ACCESS_KINDS: readonly EntityKind[] = ['board', 'dashboard', 'doc'];
const ACCESS_COUNT_KEY: Record<EntityKind, string> = {
  board: 'boards',
  dashboard: 'dashboards',
  doc: 'docs',
};

/**
 * Strips the person from the boards, dashboards and docs they could see (see `planAccessCleanup`).
 * Required, not best effort: errors propagate. Returns false when the budget ran out first.
 */
async function cleanupAccess(
  ctx: Ctx,
  kinds: readonly EntityKind[],
  workspaceId: string | null,
  uid: string,
): Promise<boolean> {
  for (const kind of kinds) {
    // The cursor moves past every entity already handled, so one that stays unchanged (a race, a
    // plan of `none`) can never hide the ones behind it, and the loop always ends.
    let cursor: string | null = null;
    for (;;) {
      const ids = await ctx.store.listAccessEntities(kind, workspaceId, uid, cursor, SMALL_PAGE);
      if (ids.length === 0) break;
      for (const id of ids) {
        const result = await ctx.store.cleanupAccessEntity(kind, id, uid);
        if (result === 'deleted') ctx.count(`${ACCESS_COUNT_KEY[kind]}Deleted`);
        ctx.budget.spend(3);
      }
      cursor = ids[ids.length - 1] ?? cursor;
      if (ids.length < SMALL_PAGE) break;
      if (!ctx.budget.more()) return false;
    }
  }
  return true;
}

// --- transfers

async function phaseTransfers(ctx: Ctx, job: JobState): Promise<Outcome> {
  // The sweep pass repeats memberships, not transfers: a repeat would only ever skip.
  if (job.notBefore !== null) return finished();
  const list = job.transfers;
  const last = job.sub.after ? list.findIndex((t) => t.workspaceId === job.sub.after) : -1;
  let deleteWorkspaces = job.deleteWorkspaces;
  for (let i = last + 1; i < list.length; i += 1) {
    const transfer = list[i];
    if (!transfer) continue;
    // Before the transaction: a crash between the two repeats the cleanup, which is idempotent, and
    // never leaves a removed member whose stale access nothing would find again.
    const complete = await cleanupAccess(ctx, ACCESS_KINDS, transfer.workspaceId, job.uid);
    if (!complete) {
      return notDone(
        { after: list[i - 1]?.workspaceId ?? null },
        patchWorkspaces(job, deleteWorkspaces),
      );
    }
    const outcome = await ctx.store.transaction((tx) =>
      transferAndLeaveInTransaction(tx, transfer.workspaceId, job.uid, transfer.newOwnerUid),
    );
    ctx.budget.spend(5);
    if (outcome.kind === 'transferred') ctx.count('transferred');
    if (outcome.kind === 'no-eligible-owner') throw new PhaseError('no-eligible-owner');
    if (outcome.kind === 'delete') {
      deleteWorkspaces = union(deleteWorkspaces, [transfer.workspaceId]);
    }
    if (i < list.length - 1 && !ctx.budget.more()) {
      return notDone({ after: transfer.workspaceId }, patchWorkspaces(job, deleteWorkspaces));
    }
  }
  return finished({ patch: patchWorkspaces(job, deleteWorkspaces) });
}

const union = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): string[] => [
  ...new Set([...a, ...b]),
];
const patchWorkspaces = (job: JobState, next: string[]): JobPatch | undefined =>
  next.length === job.deleteWorkspaces.length ? undefined : { deleteWorkspaces: next };

// --- one workspace

const WORKSPACE_STEPS: readonly WorkspaceDeletionPhase[] = [
  'seal',
  'boards',
  'dashboards',
  'docs',
  'references',
  'workspace',
];
const REFERENCE_STEPS = ['favorites', 'recents', 'notifications'] as const;

interface WorkspaceStepResult extends StepResult {
  /** Stop with this workspace: it is gone, not ours, or sealed by someone else. */
  skip?: boolean;
}

/**
 * Deletes the rows that point at a workspace by its id: the favorites, recents and notifications of
 * every user (`users/*` documents with that `workspaceId`). Returns the cursor when the budget ran out.
 */
function runReferenceSteps(
  ctx: Ctx,
  workspaceId: string,
  cursor: { step: string | null; after: string | null },
): Promise<{ step: (typeof REFERENCE_STEPS)[number]; after: string | null } | null> {
  return runSteps(ctx, REFERENCE_STEPS, cursor, (name, after) =>
    pageQuery(
      ctx,
      { scope: 'group', name, field: 'workspaceId', op: '==', value: workspaceId },
      after,
      async (paths) => {
        await ctx.store.applyToPaths(paths, { type: 'delete' });
        ctx.count(name);
      },
    ),
  );
}

async function listAndDelete(
  ctx: Ctx,
  kind: EntityKind,
  workspaceId: string,
  after: string | null,
  jobId: string,
): Promise<StepResult> {
  let cursor = after;
  for (;;) {
    const ids = await ctx.store.listEntityIds(kind, workspaceId, cursor, SMALL_PAGE);
    if (ids.length === 0) return { done: true, after: null };
    for (const id of ids) {
      // The id is recorded first, so the sweep can delete the board a second time.
      if (kind === 'board') await ctx.store.recordBoard(jobId, id);
      await ctx.store.deleteEntity(kind, id);
      if (kind === 'board') await ctx.store.markBoardDone(jobId, id);
      ctx.count(ACCESS_COUNT_KEY[kind]);
      ctx.budget.spend(20);
      // One board can take minutes (files, items, recursive delete): the budget is checked after
      // each entity, never only after a whole page of them.
      if (!ctx.budget.more()) {
        return id === ids[ids.length - 1] && ids.length < SMALL_PAGE
          ? { done: true, after: null }
          : { done: false, after: id };
      }
    }
    if (ids.length < SMALL_PAGE) return { done: true, after: null };
    cursor = ids[ids.length - 1] ?? null;
    if (!ctx.budget.more()) return { done: false, after: cursor };
  }
}

/**
 * One sub-phase of one workspace. `seal` goes first and is the gate; every other sub-phase reads the
 * workspace again and refuses to delete inside one that this job did not seal (invariant 2).
 */
async function workspaceStep(
  ctx: Ctx,
  job: JobState,
  workspaceId: string,
  step: WorkspaceDeletionPhase,
  after: string | null,
): Promise<WorkspaceStepResult> {
  const { store } = ctx;
  if (step === 'seal') {
    const decision = await store.sealWorkspace(workspaceId, ctx.jobId, job.uid);
    ctx.budget.spend(2);
    if (decision === 'seal' || decision === 'already') return { done: true, after: null };
    // A workspace whose owner fields disagree is not ours to delete and not safe to skip: an error
    // is recorded each slice, so the job reaches `failed` and the daily run reports it.
    if (decision === 'conflict') throw new PhaseError('owner-conflict');
    return { done: true, after: null, skip: true };
  }
  if (!isSealedBy(await store.getWorkspace(workspaceId), ctx.jobId)) {
    return { done: true, after: null, skip: true };
  }
  switch (step) {
    case 'boards':
      return listAndDelete(ctx, 'board', workspaceId, after, ctx.jobId);
    case 'dashboards':
      return listAndDelete(ctx, 'dashboard', workspaceId, after, ctx.jobId);
    case 'docs':
      return listAndDelete(ctx, 'doc', workspaceId, after, ctx.jobId);
    case 'references': {
      const rest = await runReferenceSteps(ctx, workspaceId, decodeCursor(after));
      return rest
        ? { done: false, after: encodeCursor(rest.step, rest.after) }
        : { done: true, after: null };
    }
    case 'workspace':
      await store.deleteWorkspaceTree(workspaceId);
      ctx.count('workspaces');
      ctx.budget.spend(10);
      return { done: true, after: null };
    default:
      return { done: true, after: null };
  }
}

// --- workspaces (account job)

async function phaseWorkspaces(ctx: Ctx, job: JobState): Promise<Outcome> {
  const ids = job.deleteWorkspaces;
  let w = job.sub.workspaceId ? Math.max(0, ids.indexOf(job.sub.workspaceId)) : 0;
  let s =
    job.sub.workspaceId && job.sub.phase ? Math.max(0, WORKSPACE_STEPS.indexOf(job.sub.phase)) : 0;
  let after = job.sub.workspaceId ? (job.sub.after ?? null) : null;
  while (w < ids.length) {
    const workspaceId = ids[w] as string;
    const step = WORKSPACE_STEPS[s] as WorkspaceDeletionPhase;
    const result = await workspaceStep(ctx, job, workspaceId, step, after);
    if (!result.done) return notDone({ workspaceId, phase: step, after: result.after });
    after = null;
    if (result.skip || s === WORKSPACE_STEPS.length - 1) {
      w += 1;
      s = 0;
    } else {
      s += 1;
    }
    const nextId = ids[w];
    if (nextId !== undefined && !ctx.budget.more()) {
      return notDone({ workspaceId: nextId, phase: WORKSPACE_STEPS[s] as WorkspaceDeletionPhase });
    }
  }
  return finished();
}

// --- memberships

async function phaseMemberships(ctx: Ctx, job: JobState): Promise<Outcome> {
  let after = job.sub.after ?? null;
  const owned: string[] = [];
  for (;;) {
    const page = await ctx.store.listMemberships(job.uid, after, SMALL_PAGE);
    if (page.length === 0) break;
    for (const m of page) {
      const roles = m.role ? { [job.uid]: m.role } : {};
      if (ownershipOf({ ownerId: m.ownerId, roles }, job.uid) !== 'none') {
        // Not in the plan (created after `start`, inside the token window): it is deleted too.
        owned.push(m.workspaceId);
        continue;
      }
      if (!(await cleanupAccess(ctx, ACCESS_KINDS, m.workspaceId, job.uid))) {
        return notDone({ after });
      }
      const outcome = await ctx.store.transaction((tx) =>
        leaveInTransaction(tx, m.workspaceId, job.uid),
      );
      if (outcome === 'removed') ctx.count('left');
      // Became an owner between the listing and the removal: the workspaces phase handles it.
      if (outcome === 'owner') owned.push(m.workspaceId);
      ctx.budget.spend(5);
    }
    after = page[page.length - 1]?.workspaceId ?? after;
    if (page.length < SMALL_PAGE) break;
    if (owned.length === 0 && !ctx.budget.more()) return notDone({ after });
  }
  if (owned.length > 0) {
    // Every owned workspace is already on the list, yet the person is still a member: the workspaces
    // phase could not seal it. Going back would loop for ever, so it is an error (`failed` after 20).
    if (owned.every((id) => job.deleteWorkspaces.includes(id))) {
      throw new PhaseError('owned-workspace-unsealable');
    }
    return finished({
      goto: 'workspaces',
      patch: { deleteWorkspaces: union(job.deleteWorkspaces, owned) },
    });
  }
  return finished();
}

// --- personal rows

const PERSONAL_STEPS = [
  'usage',
  'friends',
  'api-token-index',
  'calendar-feed-index',
  'mcp-tokens',
  'mcp-auth-requests',
  'api-idempotency',
  'webhooks',
  'incoming-hooks',
  'teams',
  'access',
] as const;
type PersonalStep = (typeof PERSONAL_STEPS)[number];

/** `apiTokenIndex`, `calendarFeedIndex`, `mcpTokens` and `mcpAuthRequests` are top-level collections keyed by hash or id with a `uid` field. */
const UID_KEYED: Partial<Record<PersonalStep, string>> = {
  'api-token-index': 'apiTokenIndex',
  'calendar-feed-index': 'calendarFeedIndex',
  'mcp-tokens': 'mcpTokens',
  'mcp-auth-requests': 'mcpAuthRequests',
};

async function personalStep(
  ctx: Ctx,
  job: JobState,
  step: PersonalStep,
  after: string | null,
): Promise<StepResult> {
  const { store } = ctx;
  const done: StepResult = { done: true, after: null };
  const uid = job.uid;
  switch (step) {
    case 'usage':
      ctx.budget.spend(await store.deleteUsageRows(uid));
      return done;
    case 'friends': {
      for (;;) {
        const { removed, more } = await store.deleteFriendRows(uid, SMALL_PAGE);
        ctx.count('friendRows', removed);
        ctx.budget.spend(removed + 1);
        if (!more) return done;
        if (!ctx.budget.more()) return { done: false, after: null };
      }
    }
    case 'api-token-index':
    case 'calendar-feed-index':
    case 'mcp-tokens':
    case 'mcp-auth-requests':
      return pageQuery(
        ctx,
        { scope: 'collection', name: UID_KEYED[step] ?? '', field: 'uid', op: '==', value: uid },
        after,
        async (paths) => {
          await store.applyToPaths(paths, { type: 'delete' });
          ctx.count(step === 'mcp-auth-requests' ? 'mcpRequests' : 'tokens', paths.length);
        },
      );
    case 'api-idempotency': {
      for (;;) {
        const n = await store.deleteIdempotencyRows(`${uid}_`, PAGE);
        ctx.budget.spend(n);
        if (n < PAGE) return done;
        if (!ctx.budget.more()) return { done: false, after: null };
      }
    }
    case 'webhooks':
      return pageQuery(
        ctx,
        { scope: 'group', name: 'webhooks', field: 'createdBy', op: '==', value: uid },
        after,
        async (paths) => {
          await store.deleteWebhooks(paths);
          ctx.count('webhooks', paths.length);
        },
        HOOK_PAGE,
        HOOK_COST,
      );
    case 'incoming-hooks':
      return pageQuery(
        ctx,
        { scope: 'group', name: 'incomingHooks', field: 'createdBy', op: '==', value: uid },
        after,
        async (paths) => {
          await store.deleteIncomingHooks(paths);
          ctx.count('incomingHooks', paths.length);
        },
        HOOK_PAGE,
        HOOK_COST,
      );
    case 'teams': {
      let cursor = after;
      for (;;) {
        const teams = await store.listTeamsWithMember(uid, cursor, SMALL_PAGE);
        if (teams.length === 0) return done;
        const byWorkspace = new Map<string, string[]>();
        for (const t of teams)
          byWorkspace.set(t.workspaceId, [...(byWorkspace.get(t.workspaceId) ?? []), t.teamId]);
        for (const [workspaceId, teamIds] of byWorkspace) {
          await store.removeFromTeams(workspaceId, teamIds, uid);
        }
        ctx.budget.spend(teams.length);
        if (teams.length < SMALL_PAGE) return done;
        cursor = teams[teams.length - 1]?.path ?? null;
        if (!ctx.budget.more()) return { done: false, after: cursor };
      }
    }
    case 'access':
      return (await cleanupAccess(ctx, ACCESS_KINDS, null, uid))
        ? done
        : { done: false, after: null };
    default:
      return done;
  }
}

async function phasePersonal(ctx: Ctx, job: JobState): Promise<Outcome> {
  const rest = await runSteps(ctx, PERSONAL_STEPS, decodeCursor(job.sub.after), (step, after) =>
    personalStep(ctx, job, step, after),
  );
  return rest ? notDone({ after: encodeCursor(rest.step, rest.after) }) : finished();
}

// --- scrub

interface ScrubSpec {
  step: DeletionScrubStep;
  query(job: JobState): QuerySpec | null;
  action(job: JobState): PathAction;
  /** Paths to leave alone (the person's own notifications go with `users/{uid}` anyway). */
  skip?(path: string, job: JobState): boolean;
  count: string;
}

const scrubName: Record<string, unknown> = { authorName: DELETED_USER_NAME, authorPhotoUrl: null };
const group = (
  name: string,
  field: string,
  value: string,
  op: QuerySpec['op'] = '==',
): QuerySpec => ({
  scope: 'group',
  name,
  field,
  op,
  value,
});

/**
 * The scrubs (D1), one collection-group query each. A `set` writes only the fields listed here: the
 * name copy becomes `Deleted user` and the photo copy `null`. Never `updatedAt`, never content.
 */
export const SCRUB_SPECS: readonly ScrubSpec[] = [
  {
    step: 'updates-author',
    query: (job) => group('updates', 'authorId', job.uid),
    action: () => ({ type: 'set', fields: scrubName }),
    count: 'scrubbed',
  },
  {
    step: 'replies-author',
    query: (job) => group('replies', 'authorId', job.uid),
    action: () => ({ type: 'set', fields: scrubName }),
    count: 'scrubbed',
  },
  {
    step: 'updates-likes',
    query: (job) => group('updates', 'likes', job.uid, 'array-contains'),
    action: (job) => ({ type: 'arrayRemove', field: 'likes', value: job.uid }),
    count: 'likesRemoved',
  },
  {
    step: 'replies-likes',
    query: (job) => group('replies', 'likes', job.uid, 'array-contains'),
    action: (job) => ({ type: 'arrayRemove', field: 'likes', value: job.uid }),
    count: 'likesRemoved',
  },
  {
    step: 'activity-actor',
    query: (job) => group('activity', 'actorId', job.uid),
    action: () => ({ type: 'set', fields: { actorName: DELETED_USER_NAME, actorPhotoUrl: null } }),
    count: 'scrubbed',
  },
  {
    step: 'activity-target',
    query: (job) => group('activity', 'data.targetUid', job.uid),
    action: () => ({ type: 'set', fields: { 'data.targetName': DELETED_USER_NAME } }),
    count: 'scrubbed',
  },
  {
    step: 'notifications-actor',
    query: (job) => group('notifications', 'actorId', job.uid),
    action: () => ({ type: 'set', fields: { actorName: DELETED_USER_NAME, actorPhotoURL: null } }),
    skip: (path, job) => path.startsWith(`users/${job.uid}/`),
    count: 'scrubbed',
  },
  {
    step: 'invites-sent',
    query: (job) => group('invites', 'invitedBy', job.uid),
    action: () => ({
      type: 'set',
      fields: { invitedByName: DELETED_USER_NAME },
      when: { field: 'status', equals: 'pending', fields: { status: 'revoked' } },
    }),
    count: 'invitesRevoked',
  },
  {
    step: 'invites-email',
    query: (job) => (job.email ? group('invites', 'email', job.email) : null),
    action: () => ({ type: 'delete' }),
    count: 'invitesDeleted',
  },
  {
    step: 'views-owner',
    query: (job) => group('views', 'ownerId', job.uid),
    action: () => ({ type: 'delete' }),
    count: 'views',
  },
  {
    step: 'automations-run-as',
    query: (job) => group('automations', 'runAs', job.uid),
    action: () => ({
      type: 'set',
      fields: {
        enabled: false,
        disabledReason: 'Its creator deleted their account. Open it and save it to run it as you.',
      },
    }),
    count: 'automationsDisabled',
  },
  {
    step: 'presence',
    query: (job) => group('presence', 'uid', job.uid),
    action: () => ({ type: 'delete' }),
    skip: (path) => !path.startsWith('boards/'),
    count: 'presence',
  },
  {
    step: 'doc-presence',
    query: (job) => group('presence', 'uid', job.uid),
    action: () => ({ type: 'delete' }),
    skip: (path) => !path.startsWith('docs/'),
    count: 'presence',
  },
];

async function scrubStep(
  ctx: Ctx,
  job: JobState,
  step: DeletionScrubStep,
  after: string | null,
): Promise<StepResult> {
  const spec = SCRUB_SPECS.find((s) => s.step === step);
  const query = spec?.query(job) ?? null;
  if (!spec || !query) return { done: true, after: null };
  return pageQuery(ctx, query, after, async (paths) => {
    const targets = paths.filter((p) => !spec.skip?.(p, job));
    if (targets.length === 0) return;
    await ctx.store.applyToPaths(targets, spec.action(job));
    ctx.count(spec.count, targets.length);
  });
}

async function phaseScrub(ctx: Ctx, job: JobState): Promise<Outcome> {
  const rest = await runSteps(
    ctx,
    DELETION_SCRUB_STEPS,
    { step: job.sub.scrub ?? null, after: job.sub.after ?? null },
    (step, after) => scrubStep(ctx, job, step, after),
  );
  return rest ? notDone({ scrub: rest.step, after: rest.after }) : finished();
}

// --- user

async function phaseUser(ctx: Ctx, job: JobState): Promise<Outcome> {
  await ctx.store.deleteUserTree(job.uid);
  ctx.budget.spend(20);
  if (job.notBefore === null) {
    // First pass: the person's data is gone and the Auth user is disabled. The final sweep waits for
    // the token window (D5): at least 65 minutes after the lock.
    const lockedAt = job.lockedAt ?? ctx.now();
    return finished({
      goto: 'sweep',
      patch: { status: 'sweep-pending', notBefore: lockedAt + DELETE_ACCOUNT_SWEEP_DELAY_MS },
    });
  }
  // Sweep pass: on to the final step.
  return finished({ goto: 'sweep', nextSub: { phase: 'sweep' } });
}

// --- sweep

/**
 * The second pass over the favorites, recents and notifications that point at the workspaces this job
 * deleted: a row a user's session wrote while the deletion ran (the first pass could not see it yet)
 * is removed here. Only a workspace that is gone, or that this very job sealed, is touched. Returns
 * the cursor when the budget ran out, or null when every workspace is done.
 */
async function sweepReferences(
  ctx: Ctx,
  job: JobState,
  raw: string | null,
): Promise<string | null> {
  const ids =
    job.kind === 'workspace' ? (job.workspaceId ? [job.workspaceId] : []) : job.deleteWorkspaces;
  let index = 0;
  let inner: string | null = null;
  if (raw) {
    const cut = raw.indexOf('~');
    index = Math.max(0, Number(raw.slice(0, cut)) || 0);
    inner = raw.slice(cut + 1) || null;
  }
  while (index < ids.length) {
    const workspaceId = ids[index] as string;
    const ws = await ctx.store.getWorkspace(workspaceId);
    if (ws === null || isSealedBy(ws, ctx.jobId)) {
      const rest = await runReferenceSteps(ctx, workspaceId, decodeCursor(inner));
      if (rest) return `${index}~${encodeCursor(rest.step, rest.after)}`;
    }
    index += 1;
    inner = null;
    if (index < ids.length && !ctx.budget.more()) return `${index}~`;
  }
  return null;
}

async function phaseSweep(ctx: Ctx, job: JobState): Promise<Outcome> {
  if (job.kind === 'account' && job.sub.phase !== 'sweep') {
    // Start of the sweep: repeat the person's phases from empty cursors (normally they find nothing),
    // then come back here for the final step. `notBefore` marks the second pass.
    return finished({ goto: 'inbox', nextSub: {} });
  }
  if (job.notBefore !== null && ctx.now() < job.notBefore) {
    // Too early (the daily purge starts sweeps only after `notBefore`; this is the belt to its braces).
    return notDone(job.sub, { status: 'sweep-pending' });
  }
  // The cursor is `refs|{workspace index}~{step}|{path}` while the references are swept, then
  // `boards|{board id}` while the recorded boards are deleted a second time.
  const cursor = decodeCursor(job.sub.after);
  if (cursor.step !== 'boards') {
    const next = await sweepReferences(ctx, job, cursor.step === 'refs' ? cursor.after : null);
    if (next !== null) return notDone({ ...job.sub, after: encodeCursor('refs', next) });
    if (!ctx.budget.more()) return notDone({ ...job.sub, after: encodeCursor('boards', null) });
  }
  let after = cursor.step === 'boards' ? cursor.after : null;
  for (;;) {
    const ids = await ctx.store.listRecordedBoards(ctx.jobId, after, SMALL_PAGE);
    for (const id of ids) {
      await ctx.store.deleteEntity('board', id);
      ctx.budget.spend(20);
    }
    if (ids.length < SMALL_PAGE) break;
    after = ids[ids.length - 1] ?? null;
    if (!ctx.budget.more()) return notDone({ ...job.sub, after: encodeCursor('boards', after) });
  }
  // Last of all: the Auth user, after everything else is gone and the token window has passed.
  if (job.kind === 'account') await ctx.store.deleteAuthUser(job.uid);
  return finished();
}

// --- workspace job

async function phaseWorkspaceJob(
  ctx: Ctx,
  job: JobState,
  step: WorkspaceDeletionPhase,
): Promise<Outcome> {
  const workspaceId = job.workspaceId;
  if (!workspaceId) return finished({ goto: 'finish' });
  const result = await workspaceStep(ctx, job, workspaceId, step, job.sub.after ?? null);
  if (result.skip) return finished({ goto: 'finish' });
  if (!result.done) return notDone({ after: result.after });
  if (step === 'workspace') {
    return finished({
      goto: 'sweep',
      patch: {
        status: 'sweep-pending',
        notBefore: ctx.now() + DELETE_WORKSPACE_SWEEP_DELAY_MS,
      },
    });
  }
  return finished();
}

// --- finish

async function phaseFinish(ctx: Ctx, job: JobState): Promise<Outcome> {
  if (!job.auditId) {
    // The audit id is random and saved first, so the row is written once and holds no identifier.
    return notDone(job.sub, { auditId: ctx.newId() });
  }
  await ctx.store.finishJob(ctx.jobId, job.auditId, {
    kind: job.kind,
    startedAtMs: job.createdAt,
    finishedAtMs: ctx.now(),
    counts: sanitizeCounts({ ...job.counts, ...ctx.counts }),
  });
  return { done: true, jobDeleted: true };
}

function sanitizeCounts(counts: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(counts)) {
    if (/^[A-Za-z]{1,40}$/.test(key) && Number.isInteger(value) && value >= 0) out[key] = value;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The slice
// ---------------------------------------------------------------------------------------------

async function runPhase(ctx: Ctx, job: JobState, phase: DeletionJobPhase): Promise<Outcome> {
  if (job.kind === 'account') {
    switch (phase) {
      case 'lock':
        return phaseLock(ctx, job);
      case 'inbox':
        return phaseInbox(ctx, job);
      case 'transfers':
        return phaseTransfers(ctx, job);
      case 'workspaces':
        return phaseWorkspaces(ctx, job);
      case 'memberships':
        return phaseMemberships(ctx, job);
      case 'personal':
        return phasePersonal(ctx, job);
      case 'scrub':
        return phaseScrub(ctx, job);
      case 'user':
        return phaseUser(ctx, job);
      case 'sweep':
        return phaseSweep(ctx, job);
      case 'finish':
        return phaseFinish(ctx, job);
      default:
        throw new PhaseError('unknown-phase');
    }
  }
  switch (phase) {
    case 'seal':
    case 'boards':
    case 'dashboards':
    case 'docs':
    case 'references':
    case 'workspace':
      return phaseWorkspaceJob(ctx, job, phase);
    case 'sweep':
      return phaseSweep(ctx, job);
    case 'finish':
      return phaseFinish(ctx, job);
    default:
      throw new PhaseError('unknown-phase');
  }
}

class PhaseError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** An error reduced to a code: never a message, which could carry a name or a path. */
export function errorCode(error: unknown): string {
  if (error instanceof PhaseError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' || typeof code === 'number') return String(code).slice(0, 60);
  return error instanceof Error ? error.name.slice(0, 60) : 'unknown';
}

export type SliceResult =
  /** No job, or it is not running. */
  | 'skipped'
  /** Progress was written (the write triggers the next slice). */
  | 'progressed'
  /** The job moved on under this slice (a duplicate event): nothing written. */
  | 'dropped'
  /** The slice failed; the failure was counted. */
  | 'errored'
  /** The 20th consecutive failure: the job is marked `failed`. */
  | 'failed'
  /** The last slice: the audit row is written and the job is gone. */
  | 'finished';

/**
 * Runs one slice of one job. Reads the job from the database (never from an event), runs the current
 * phase until it finishes or the budget runs out, then writes the progress if `runs` still matches.
 */
export async function runDeletionSlice(deps: DeletionDeps, jobId: string): Promise<SliceResult> {
  const { store } = deps;
  const job = await store.getJob(jobId);
  if (!job || job.status !== 'running') return 'skipped';

  let cachedAdmins: string[] | null = null;
  const counts: Record<string, number> = {};
  const ctx: Ctx = {
    store,
    budget: new Budget(
      deps.now,
      deps.maxSliceMs ?? SLICE_MAX_MS,
      deps.maxSliceOps ?? SLICE_MAX_OPS,
    ),
    now: deps.now,
    jobId,
    newId: deps.newId ?? randomUUID,
    counts,
    count(key, n = 1) {
      counts[key] = (counts[key] ?? 0) + n;
    },
    async adminUids() {
      cachedAdmins ??= await store.listAdminUids();
      return cachedAdmins;
    },
  };

  const phase = effectivePhase(job);
  let outcome: Outcome;
  try {
    outcome = await runPhase(ctx, job, phase);
  } catch (error) {
    return recordError(deps, job, jobId, phase, error);
  }
  if (outcome.jobDeleted) {
    deps.logger.info('Deletion job finished.', { jobId, kind: job.kind });
    return 'finished';
  }

  const merged = { ...job.counts };
  for (const [key, value] of Object.entries(counts)) merged[key] = (merged[key] ?? 0) + value;
  const patch: JobPatch = { ...outcome.patch, counts: merged, errors: 0, lastError: null };
  if (outcome.done) {
    const next = outcome.goto ?? nextPhase(job.kind, phase);
    // A phase list that ends is a bug: `finish` always deletes the job.
    if (!next) return recordError(deps, job, jobId, phase, new PhaseError('no-next-phase'));
    patch.phase = next;
    patch.sub = outcome.nextSub ?? {};
  } else {
    patch.phase = phase;
    patch.sub = outcome.sub ?? job.sub;
  }
  // Compare-and-set on `runs`: if another invocation already moved the job on, drop this slice.
  return (await store.commitProgress(jobId, job.runs, patch)) ? 'progressed' : 'dropped';
}

async function recordError(
  deps: DeletionDeps,
  job: JobState,
  jobId: string,
  phase: DeletionJobPhase,
  error: unknown,
): Promise<SliceResult> {
  const code = errorCode(error);
  const errors = job.errors + 1;
  const failed = errors >= DELETION_JOB_MAX_ERRORS;
  const wrote = await deps.store.commitProgress(jobId, job.runs, {
    errors,
    lastError: `${phase}: ${code}`,
    ...(failed ? { status: 'failed' as const } : {}),
  });
  if (!wrote) return 'dropped';
  if (failed) deps.logger.error('Deletion job failed.', { jobId, phase, code });
  else if (deps.sleep) await deps.sleep(Math.min(30_000, 1000 * 2 ** Math.min(errors, 5)));
  return failed ? 'failed' : 'errored';
}
