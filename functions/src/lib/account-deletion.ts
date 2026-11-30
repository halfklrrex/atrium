import {
  DELETE_ACCOUNT_AUTH_MAX_AGE_SECONDS,
  DELETE_ACCOUNT_CONFIRM_WORD,
  type BoardKind,
  type BoardRole,
  type DeleteAccountPlanResult,
  type DeletionDecision,
  type DeletionTransfer,
  type WorkspaceRole,
} from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';
import type { MembershipTx } from './membership';

/**
 * The pure parts of GDPR-2 G2 (docs/specs/GDPR-2-export-and-deletion.md): the plan, the validation of
 * a `start` request, the transfer-versus-delete decision, the lock order, the access cleanup rules
 * and the seal decision. Nothing here touches Firestore or Auth; `deletion-jobs.ts` runs these
 * decisions inside the worker and `admin-deletion.ts` adapts the Admin SDK.
 *
 * Security invariants (each is tested in `account-deletion.test.ts` or `deletion-jobs.test.ts`):
 * - the lock (claims, disabled, refresh tokens, API tokens, MCP grants) is one ordered function, and
 *   the worker refuses every other phase until it has run;
 * - a workspace is only ever sealed by the job that owns it, and only when the person is its owner
 *   (`decideSeal`), so a transferred workspace is never deleted;
 * - a transfer and the removal of the old owner are one transaction (`transferAndLeaveInTransaction`);
 * - an access cleanup deletes a board only when no explicit member is left (`planAccessCleanup`);
 * - nothing here logs or returns a name or an email except the plan the caller asked for.
 */

// ---------------------------------------------------------------------------------------------
// Job ids
// ---------------------------------------------------------------------------------------------

/** `account-{uid}`: one job per person, so a second request finds the first. */
export const accountJobId = (uid: string): string => `account-${uid}`;
/** `workspace-{workspaceId}`: one job per workspace. */
export const workspaceJobId = (workspaceId: string): string => `workspace-${workspaceId}`;

// ---------------------------------------------------------------------------------------------
// The lock (D3)
// ---------------------------------------------------------------------------------------------

/** What it takes to make an account unusable. Each port is idempotent; an Auth user that is gone is fine. */
export interface AccountLockPorts {
  /** `setCustomUserClaims(uid, {})`: no `acct`, no `admin`. */
  clearClaims(uid: string): Promise<void>;
  /** `updateUser(uid, { disabled: true })`. */
  disable(uid: string): Promise<void>;
  /**
   * Sets `users/{uid}.accountStatus` to `blocked` (a missing document is fine). The API tokens, the
   * connected apps and the incoming hooks all act only for an `approved` account, so this stops them
   * at once, even on a warm instance that has not yet seen the revocations. Residual window: the
   * per-instance status caches of the API and the MCP connector (60 s) can still answer from memory;
   * the revoked tokens and grants close the same door on their next read.
   */
  markBlocked(uid: string): Promise<void>;
  revokeRefreshTokens(uid: string): Promise<void>;
  /** Every personal API token (they stop authenticating at once). */
  revokeApiTokens(uid: string): Promise<unknown>;
  /** Every connected app (MCP grant and its tokens). */
  revokeMcpGrants(uid: string): Promise<unknown>;
}

/** The order of the lock, as the spec and its addendum list it. */
export const LOCK_ORDER = [
  'claims',
  'disabled',
  'status',
  'refresh-tokens',
  'api-tokens',
  'mcp-grants',
] as const;

/**
 * Makes sign-in impossible and stops every token from working. It runs before any destructive step of
 * an account deletion (the callable's `start`, and the worker's `lock` phase when that call died).
 */
export async function lockAccount(ports: AccountLockPorts, uid: string): Promise<void> {
  await ports.clearClaims(uid);
  await ports.disable(uid);
  await ports.markBlocked(uid);
  await ports.revokeRefreshTokens(uid);
  await ports.revokeApiTokens(uid);
  await ports.revokeMcpGrants(uid);
}

// ---------------------------------------------------------------------------------------------
// Validation of `start`
// ---------------------------------------------------------------------------------------------

const refused = (message: string, reason: string) =>
  new HttpsError('failed-precondition', message, { reason });

export function assertConfirmWord(confirm: string): void {
  if (confirm !== DELETE_ACCOUNT_CONFIRM_WORD) {
    throw new HttpsError('invalid-argument', 'The confirmation does not match.', {
      reason: 'confirm-mismatch',
    });
  }
}

/** D7: the sign-in must be at most ten minutes old (`auth_time` is in seconds). */
export function assertRecentSignIn(authTimeSeconds: unknown, nowMs: number): void {
  const fresh =
    typeof authTimeSeconds === 'number' &&
    Number.isFinite(authTimeSeconds) &&
    nowMs / 1000 - authTimeSeconds <= DELETE_ACCOUNT_AUTH_MAX_AGE_SECONDS;
  if (!fresh) throw refused('Confirm that it is you to continue.', 'recent-sign-in');
}

/**
 * The last site admin cannot delete their account: nobody would be left to approve accounts. True
 * when the caller carries the `admin` claim and no other account does.
 */
export function isLastSiteAdmin(
  callerIsAdmin: boolean,
  adminUids: ReadonlyArray<string>,
  uid: string,
): boolean {
  return callerIsAdmin && adminUids.every((admin) => admin === uid);
}

export function assertNotLastSiteAdmin(lastAdmin: boolean): void {
  if (lastAdmin) {
    throw refused(
      'You are the only site admin. Make another account a site admin first.',
      'last-site-admin',
    );
  }
}

// ---------------------------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------------------------

export interface PlanWorkspaceInput {
  workspaceId: string;
  name: string;
  icon: DeleteAccountPlanResult['ownedShared'][number]['icon'];
  color: string;
  ownerId: string;
  /** `roles` of the workspace document (the people who are members now). */
  roles: Readonly<Record<string, WorkspaceRole>>;
}

export interface PlanMemberDoc {
  uid: string;
  displayName: string | null;
  email: string | null;
}

export interface PlanInput {
  uid: string;
  /** Every workspace whose `memberIds` contain the person. */
  workspaces: ReadonlyArray<PlanWorkspaceInput>;
  /** Member docs of the owned shared workspaces, by workspace id (names and emails for the picker). */
  memberDocs: Readonly<Record<string, ReadonlyArray<PlanMemberDoc>>>;
  /** Board counts of the owned shared workspaces. */
  boardCounts: Readonly<Record<string, number>>;
  isLastSiteAdmin: boolean;
}

const ROLE_RANK: Record<WorkspaceRole, number> = { owner: 0, admin: 1, member: 2, viewer: 3 };

/** What the dialog has to ask: owned workspaces with and without other members, and how many are left. */
export function computeDeletionPlan(input: PlanInput): DeleteAccountPlanResult {
  const ownedShared: DeleteAccountPlanResult['ownedShared'] = [];
  const ownedSolo: DeleteAccountPlanResult['ownedSolo'] = [];
  let memberOfCount = 0;
  for (const ws of input.workspaces) {
    if (ws.ownerId !== input.uid) {
      memberOfCount += 1;
      continue;
    }
    const others = Object.entries(ws.roles).filter(([uid]) => uid !== input.uid);
    if (others.length === 0) {
      ownedSolo.push({ workspaceId: ws.workspaceId, name: ws.name });
      continue;
    }
    const docs = new Map((input.memberDocs[ws.workspaceId] ?? []).map((d) => [d.uid, d]));
    const otherMembers = others
      .map(([uid, role]) => ({
        uid,
        displayName: docs.get(uid)?.displayName ?? null,
        email: docs.get(uid)?.email ?? null,
        role,
      }))
      .sort(
        (a, b) =>
          ROLE_RANK[a.role] - ROLE_RANK[b.role] ||
          (a.displayName ?? a.email ?? a.uid).localeCompare(b.displayName ?? b.email ?? b.uid) ||
          a.uid.localeCompare(b.uid),
      );
    ownedShared.push({
      workspaceId: ws.workspaceId,
      name: ws.name,
      icon: ws.icon,
      color: ws.color,
      boardCount: input.boardCounts[ws.workspaceId] ?? 0,
      otherMembers,
    });
  }
  return { ownedShared, ownedSolo, memberOfCount, isLastSiteAdmin: input.isLastSiteAdmin };
}

export interface JobChoices {
  transfers: DeletionTransfer[];
  /** The `delete` decisions, then every solo workspace. */
  deleteWorkspaces: string[];
}

/**
 * Checks the person's decisions against a freshly computed plan and turns them into the job's
 * `transfers` and `deleteWorkspaces`. The decisions must cover exactly the owned shared workspaces,
 * and a new owner must be a current member other than the caller; anything else is `plan-changed`
 * (someone joined, left or ownership moved since the dialog loaded).
 */
export function validateDecisions(
  plan: DeleteAccountPlanResult,
  decisions: ReadonlyArray<DeletionDecision>,
  uid: string,
): JobChoices {
  const changed = () =>
    refused('Your workspaces changed. Review them and try again.', 'plan-changed');
  const byWorkspace = new Map(decisions.map((d) => [d.workspaceId, d]));
  if (
    byWorkspace.size !== decisions.length ||
    decisions.length !== plan.ownedShared.length ||
    plan.ownedShared.some((ws) => !byWorkspace.has(ws.workspaceId))
  ) {
    throw changed();
  }
  const transfers: DeletionTransfer[] = [];
  const deleteWorkspaces: string[] = [];
  for (const ws of plan.ownedShared) {
    const decision = byWorkspace.get(ws.workspaceId);
    if (!decision) throw changed();
    if (decision.action === 'delete') {
      deleteWorkspaces.push(ws.workspaceId);
      continue;
    }
    const target = decision.newOwnerUid;
    if (target === uid || !ws.otherMembers.some((m) => m.uid === target)) throw changed();
    transfers.push({ workspaceId: ws.workspaceId, newOwnerUid: target });
  }
  for (const solo of plan.ownedSolo) deleteWorkspaces.push(solo.workspaceId);
  return { transfers, deleteWorkspaces };
}

// ---------------------------------------------------------------------------------------------
// Ownership: the one predicate
// ---------------------------------------------------------------------------------------------

/**
 * Whether the person owns a workspace. `owner`: `ownerId` and `roles` agree. `inconsistent`: only one
 * of the two says so (a damaged document). `none`: neither. The memberships step, `decideSeal` and
 * `leaveInTransaction` all ask this one function, so they can never disagree about a workspace: an
 * `inconsistent` one is neither deleted nor left, it is reported as an error for a person to look at.
 */
export type Ownership = 'owner' | 'inconsistent' | 'none';

export function ownershipOf(
  ws: { ownerId: string; roles: Readonly<Record<string, WorkspaceRole>> },
  uid: string,
): Ownership {
  const byId = ws.ownerId === uid;
  const byRole = ws.roles[uid] === 'owner';
  if (byId && byRole) return 'owner';
  return byId || byRole ? 'inconsistent' : 'none';
}

// ---------------------------------------------------------------------------------------------
// Transfer or delete (one transaction)
// ---------------------------------------------------------------------------------------------

/** The transaction the transfer and removal steps need: the membership writes plus the join dates. */
export type Unavailable = 'leaving' | 'unapproved';

export interface DeletionMembershipTx extends Pick<
  MembershipTx,
  'getWorkspace' | 'transferOwnership' | 'removeMember'
> {
  /** `joinedAt` (epoch ms, 0 when unknown) of the workspace's member docs. */
  listMemberJoins(workspaceId: string): Promise<Array<{ uid: string; joinedAtMs: number }>>;
  /**
   * Which of `uids` can not inherit a workspace, and why: `leaving` when `deletionJobs/account-{uid}`
   * exists, else `unapproved` when `accountStatus` is pending or blocked (a missing user document
   * counts as approved). Eligible members are absent. Read inside the transaction, before any write.
   */
  listUnavailableUids(uids: ReadonlyArray<string>): Promise<ReadonlyMap<string, Unavailable>>;
}

export type TransferOutcome =
  /** The person is no longer the owner (already transferred, or the workspace is gone). */
  | { kind: 'skipped' }
  | { kind: 'transferred'; newOwnerUid: string; fallback: boolean }
  /** Nobody else is left: the workspace goes to the deletion list. */
  | { kind: 'delete' }
  /**
   * Nobody eligible can inherit, but a member who is not leaving (blocked or pending) remains: the
   * workspace is neither transferred nor deleted, and the job reports an error for the lead.
   */
  | { kind: 'no-eligible-owner' };

/**
 * Who inherits when the chosen new owner is gone: the remaining member with the highest role (admin,
 * member, viewer), then the earliest `joinedAt`, then the smallest uid. Members in `excluded` (not
 * approved, or deleting their own account) never inherit. Null when nobody is left.
 */
export function pickFallbackOwner(
  roles: Readonly<Record<string, WorkspaceRole>>,
  joins: ReadonlyArray<{ uid: string; joinedAtMs: number }>,
  leaving: string,
  excluded: ReadonlyMap<string, unknown> = new Map(),
): string | null {
  const joined = new Map(joins.map((j) => [j.uid, j.joinedAtMs > 0 ? j.joinedAtMs : Infinity]));
  const candidates = Object.entries(roles)
    .filter(([uid, role]) => uid !== leaving && role !== 'owner' && !excluded.has(uid))
    .map(([uid, role]) => ({ uid, rank: ROLE_RANK[role], joined: joined.get(uid) ?? Infinity }));
  candidates.sort((a, b) => a.rank - b.rank || a.joined - b.joined || a.uid.localeCompare(b.uid));
  return candidates[0]?.uid ?? null;
}

/**
 * Gives the workspace to `preferred` (or the fallback) and removes the leaving owner in the same
 * transaction, so the workspace never has two owners or none. Only when the person still owns it: a
 * workspace somebody else owns is never touched. The target must still be a member, approved and not
 * deleting their own account, else the next eligible member inherits. Reads come before writes.
 */
export async function transferAndLeaveInTransaction(
  tx: DeletionMembershipTx,
  workspaceId: string,
  uid: string,
  preferred: string,
): Promise<TransferOutcome> {
  const ws = await tx.getWorkspace(workspaceId);
  if (!ws || ownershipOf(ws, uid) !== 'owner') return { kind: 'skipped' };
  const joins = await tx.listMemberJoins(workspaceId);
  const unavailable = await tx.listUnavailableUids(
    Object.keys(ws.roles).filter((member) => member !== uid && ws.roles[member] !== 'owner'),
  );
  const preferredRole = ws.roles[preferred];
  const valid =
    preferred !== uid &&
    preferredRole !== undefined &&
    preferredRole !== 'owner' &&
    !unavailable.has(preferred);
  const target = valid ? preferred : pickFallbackOwner(ws.roles, joins, uid, unavailable);
  if (!target) {
    const stays = [...unavailable.values()].some((reason) => reason === 'unapproved');
    return stays ? { kind: 'no-eligible-owner' } : { kind: 'delete' };
  }
  tx.transferOwnership(workspaceId, target, uid);
  tx.removeMember(workspaceId, uid);
  return { kind: 'transferred', newOwnerUid: target, fallback: !valid };
}

export type LeaveOutcome = 'removed' | 'absent' | 'owner';

/**
 * Removes a non-owner member (`roles`, `memberIds`, the member doc). Refuses an owner: that
 * workspace is transferred or deleted, never left without an owner.
 */
export async function leaveInTransaction(
  tx: DeletionMembershipTx,
  workspaceId: string,
  uid: string,
): Promise<LeaveOutcome> {
  const ws = await tx.getWorkspace(workspaceId);
  if (!ws) return 'absent';
  if (ownershipOf(ws, uid) !== 'none') return 'owner';
  if (ws.roles[uid] === undefined && !ws.memberIds.includes(uid)) return 'absent';
  tx.removeMember(workspaceId, uid);
  return 'removed';
}

// ---------------------------------------------------------------------------------------------
// The seal (D4)
// ---------------------------------------------------------------------------------------------

export interface SealState {
  ownerId: string;
  roles: Readonly<Record<string, WorkspaceRole>>;
  deletionJobId: string | null;
}

export type SealDecision =
  | 'seal'
  /** Sealed by this job already (a retry, or the callable sealed it). */
  | 'already'
  | 'missing'
  /** Sealed by another job: not ours to delete. */
  | 'foreign'
  /** The person does not own it (any more): never deleted. */
  | 'not-owner'
  /** `ownerId` and `roles` disagree about the owner: never deleted, reported as an error. */
  | 'conflict';

/**
 * Whether the job may seal (and so delete) a workspace. This is the one gate every workspace deletion
 * passes first: it needs the person to be the owner, or the workspace to be sealed by this very job.
 */
export function decideSeal(ws: SealState | null, jobId: string, ownerUid: string): SealDecision {
  if (!ws) return 'missing';
  if (ws.deletionJobId === jobId) return 'already';
  if (ws.deletionJobId) return 'foreign';
  const owns = ownershipOf(ws, ownerUid);
  if (owns === 'inconsistent') return 'conflict';
  return owns === 'owner' ? 'seal' : 'not-owner';
}

/** Whether a later phase may delete inside the workspace: it exists and this job sealed it. */
export const isSealedBy = (ws: { deletionJobId: string | null } | null, jobId: string): boolean =>
  ws !== null && ws.deletionJobId === jobId;

// ---------------------------------------------------------------------------------------------
// Access cleanup (boards, dashboards and docs of a workspace the person leaves)
// ---------------------------------------------------------------------------------------------

export interface AccessEntity {
  kind: BoardKind;
  access: Readonly<Record<string, BoardRole>>;
  accessUids: ReadonlyArray<string>;
}

export type AccessPlan =
  | { action: 'none' }
  /** A private or shareable entity that only the person could see: their content. */
  | { action: 'delete' }
  | {
      action: 'update';
      access: Record<string, BoardRole>;
      accessUids: string[];
      /** The explicit member promoted to owner, when the person was the only owner. */
      newOwner: string | null;
    };

const ACCESS_RANK: Record<BoardRole, number> = { owner: 0, editor: 1, viewer: 2 };

/**
 * What to do with one board, dashboard or doc when `uid` leaves: strip the uid from `access` and
 * `accessUids`; delete a private or shareable one left without any explicit member; give one left
 * without an owner to the remaining explicit member with the highest role (editor, then viewer), then
 * the smallest uid. A `main` one only loses the uid (its roles come from the workspace). An entity
 * that still has another explicit member is never deleted.
 */
export function planAccessCleanup(entity: AccessEntity, uid: string): AccessPlan {
  if (!(uid in entity.access) && !entity.accessUids.includes(uid)) return { action: 'none' };
  const access: Record<string, BoardRole> = { ...entity.access };
  delete access[uid];
  const accessUids = Object.keys(access);
  if (entity.kind === 'main') return { action: 'update', access, accessUids, newOwner: null };
  if (accessUids.length === 0) return { action: 'delete' };
  if (accessUids.some((u) => access[u] === 'owner')) {
    return { action: 'update', access, accessUids, newOwner: null };
  }
  const [newOwner] = [...accessUids].sort(
    (a, b) =>
      ACCESS_RANK[access[a] ?? 'viewer'] - ACCESS_RANK[access[b] ?? 'viewer'] || a.localeCompare(b),
  );
  if (!newOwner) return { action: 'update', access, accessUids, newOwner: null };
  access[newOwner] = 'owner';
  return { action: 'update', access, accessUids, newOwner };
}

// ---------------------------------------------------------------------------------------------
// The bootstrap guard
// ---------------------------------------------------------------------------------------------

export interface DeletionJobReader {
  /** Whether `deletionJobs/account-{uid}` exists (one read, from the database). */
  accountJobExists(uid: string): Promise<boolean>;
}

/**
 * `bootstrapUser` calls this before its transaction: a token minted before the lock must never
 * recreate a user document or a personal workspace for a person whose deletion is running.
 */
export async function assertAccountNotDeleting(
  reader: DeletionJobReader,
  uid: string,
): Promise<void> {
  if (await reader.accountJobExists(uid)) {
    throw new HttpsError('permission-denied', 'This account is being deleted.', {
      reason: 'account-deleting',
    });
  }
}
