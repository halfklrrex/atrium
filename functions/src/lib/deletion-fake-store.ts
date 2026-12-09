import type { WorkspaceRole } from '@atrium/shared';
import {
  accountJobId,
  decideSeal,
  planAccessCleanup,
  type DeletionMembershipTx,
  type SealDecision,
  type Unavailable,
} from './account-deletion';
import type {
  AuditEntry,
  DeletionStore,
  EntityKind,
  JobPatch,
  JobState,
  PathAction,
  QuerySpec,
  WorkspaceInfo,
} from './deletion-jobs';
import type { SafetyNetStore } from './deletion-safety-net';

/**
 * An in-memory `DeletionStore` for the engine's tests (the "in-memory fake like `account-admin.ts`").
 * Documents live in one map keyed by path, so collection-group queries, recursive deletes and field
 * writes behave like the real thing closely enough to check what the engine does to the data. Every
 * mutation that matters for ordering appends to `log`.
 */

export type Doc = Record<string, unknown>;

const segments = (path: string): string[] => path.split('/');
const isDocPath = (path: string): boolean => segments(path).length % 2 === 0;

function getField(data: Doc, field: string): unknown {
  let value: unknown = data;
  for (const key of field.split('.')) {
    if (typeof value !== 'object' || value === null) return undefined;
    value = (value as Doc)[key];
  }
  return value;
}

function setField(data: Doc, field: string, value: unknown): void {
  const keys = field.split('.');
  let target = data;
  for (const key of keys.slice(0, -1)) {
    const next = target[key];
    if (typeof next !== 'object' || next === null) target[key] = {};
    target = target[key] as Doc;
  }
  target[keys[keys.length - 1] as string] = value;
}

export interface FakeAuthUser {
  claims: Record<string, unknown>;
  disabled: boolean;
  refreshRevoked: boolean;
  deleted: boolean;
  deletedAt: number | null;
}

export class FakeDb {
  docs = new Map<string, Doc>();

  get(path: string): Doc | undefined {
    return this.docs.get(path);
  }
  set(path: string, data: Doc): void {
    this.docs.set(path, structuredClone(data));
  }
  delete(path: string): void {
    this.docs.delete(path);
  }
  /** Deletes the document and everything under it (like `recursiveDelete`). */
  deleteTree(path: string): void {
    for (const key of [...this.docs.keys()]) {
      if (key === path || key.startsWith(`${path}/`)) this.docs.delete(key);
    }
  }
  /** Documents of a collection group (any depth) or of a top-level collection. */
  list(scope: 'group' | 'collection', name: string): Array<[string, Doc]> {
    return [...this.docs.entries()]
      .filter(([path]) => {
        if (!isDocPath(path)) return false;
        const segs = segments(path);
        return scope === 'group'
          ? segs[segs.length - 2] === name
          : segs.length === 2 && segs[0] === name;
      })
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }
  snapshot(): Record<string, Doc> {
    return Object.fromEntries([...this.docs.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
  }
}

function matches(data: Doc, spec: QuerySpec): boolean {
  const value = getField(data, spec.field);
  return spec.op === '=='
    ? value === spec.value
    : Array.isArray(value) && value.includes(spec.value);
}

export class FakeDeletionStore implements DeletionStore {
  db = new FakeDb();
  auth = new Map<string, FakeAuthUser>();
  log: string[] = [];
  nowMs = 1_800_000_000_000;
  /** Throws `Error` when this returns true for an operation name (tests inject failures). */
  failOn: ((op: string) => boolean) | null = null;

  private step(op: string): void {
    if (this.failOn?.(op)) throw Object.assign(new Error('injected'), { code: 14 });
  }
  private destroy(what: string): void {
    this.log.push(`destroy:${what}`);
  }

  addUser(uid: string, claims: Record<string, unknown> = { acct: 'approved' }): void {
    this.auth.set(uid, {
      claims,
      disabled: false,
      refreshRevoked: false,
      deleted: false,
      deletedAt: null,
    });
  }

  // --- the job

  async getJob(jobId: string): Promise<JobState | null> {
    this.step('getJob');
    const job = this.db.get(`deletionJobs/${jobId}`);
    return job ? (structuredClone(job) as unknown as JobState) : null;
  }
  async commitProgress(jobId: string, expectedRuns: number, patch: JobPatch): Promise<boolean> {
    this.step('commitProgress');
    const job = this.db.get(`deletionJobs/${jobId}`);
    if (!job || job.runs !== expectedRuns) return false;
    Object.assign(job, structuredClone(patch), { runs: expectedRuns + 1, updatedAt: this.nowMs });
    return true;
  }
  async recordBoard(jobId: string, boardId: string): Promise<void> {
    const path = `deletionJobs/${jobId}/boards/${boardId}`;
    if (!this.db.get(path)) this.db.set(path, { done: false });
  }
  async markBoardDone(jobId: string, boardId: string): Promise<void> {
    this.db.set(`deletionJobs/${jobId}/boards/${boardId}`, { done: true });
  }
  async listRecordedBoards(jobId: string, after: string | null, limit: number): Promise<string[]> {
    return this.db
      .list('group', 'boards')
      .map(([path]) => path)
      .filter((p) => p.startsWith(`deletionJobs/${jobId}/boards/`))
      .map((p) => p.split('/')[3] as string)
      .filter((id) => (after ? id > after : true))
      .slice(0, limit);
  }
  async finishJob(jobId: string, auditId: string, entry: AuditEntry): Promise<void> {
    this.step('finishJob');
    const path = `system/deletionAudit/entries/${auditId}`;
    if (!this.db.get(path)) {
      this.db.set(path, {
        kind: entry.kind,
        startedAt: entry.startedAtMs,
        finishedAt: entry.finishedAtMs,
        counts: entry.counts,
      });
    }
    this.db.deleteTree(`deletionJobs/${jobId}`);
  }

  // --- generic

  async queryPaths(spec: QuerySpec, after: string | null, limit: number): Promise<string[]> {
    this.step('queryPaths');
    return this.db
      .list(spec.scope, spec.name)
      .filter(([path, data]) => matches(data, spec) && (after === null || path > after))
      .slice(0, limit)
      .map(([path]) => path);
  }
  async applyToPaths(paths: ReadonlyArray<string>, action: PathAction): Promise<void> {
    this.step('applyToPaths');
    for (const path of paths) {
      const data = this.db.get(path);
      if (!data) continue;
      if (action.type === 'delete') {
        this.destroy(path);
        this.db.delete(path);
      } else if (action.type === 'arrayRemove') {
        const current = getField(data, action.field);
        if (Array.isArray(current)) {
          setField(
            data,
            action.field,
            current.filter((v) => v !== action.value),
          );
        }
      } else {
        for (const [field, value] of Object.entries(action.fields)) setField(data, field, value);
        if (action.when && getField(data, action.when.field) === action.when.equals) {
          for (const [field, value] of Object.entries(action.when.fields)) {
            setField(data, field, value);
          }
        }
      }
    }
  }

  // --- entities

  private collection(kind: EntityKind): string {
    return kind === 'board' ? 'boards' : kind === 'dashboard' ? 'dashboards' : 'docs';
  }
  async listEntityIds(
    kind: EntityKind,
    workspaceId: string,
    after: string | null,
    limit: number,
  ): Promise<string[]> {
    this.step('listEntityIds');
    return this.db
      .list('collection', this.collection(kind))
      .filter(([, d]) => d.workspaceId === workspaceId)
      .map(([path]) => path.split('/')[1] as string)
      .filter((id) => (after ? id > after : true))
      .slice(0, limit);
  }
  async deleteEntity(kind: EntityKind, id: string): Promise<void> {
    this.step('deleteEntity');
    const name = this.collection(kind);
    if (kind !== 'dashboard') this.destroy(`storage:${name}/${id}/`);
    this.destroy(`${name}/${id}`);
    this.db.deleteTree(`${name}/${id}`);
    if (kind === 'board') {
      for (const [path, d] of this.db.list('collection', 'incomingHookIndex')) {
        if (d.boardId === id) this.db.delete(path);
      }
      for (const [path, d] of this.db.list('collection', 'webhookDeliveries')) {
        if (d.boardId === id) this.db.delete(path);
      }
    }
  }
  async listAccessEntities(
    kind: EntityKind,
    workspaceId: string | null,
    uid: string,
    after: string | null,
    limit: number,
  ): Promise<string[]> {
    this.step('listAccessEntities');
    return this.db
      .list('collection', this.collection(kind))
      .filter(
        ([, d]) =>
          Array.isArray(d.accessUids) &&
          d.accessUids.includes(uid) &&
          (workspaceId === null || d.workspaceId === workspaceId),
      )
      .map(([path]) => path.split('/')[1] as string)
      .filter((id) => (after ? id > after : true))
      .slice(0, limit);
  }
  async cleanupAccessEntity(kind: EntityKind, id: string, uid: string) {
    this.step('cleanupAccessEntity');
    const path = `${this.collection(kind)}/${id}`;
    const data = this.db.get(path);
    if (!data) return 'none' as const;
    const plan = planAccessCleanup(
      {
        kind: (data.kind as 'main' | 'private' | 'shareable') ?? 'main',
        access: (data.access as Record<string, 'owner' | 'editor' | 'viewer'>) ?? {},
        accessUids: (data.accessUids as string[]) ?? [],
      },
      uid,
    );
    if (plan.action === 'none') return 'none' as const;
    if (plan.action === 'delete') {
      await this.deleteEntity(kind, id);
      return 'deleted' as const;
    }
    data.access = plan.access;
    data.accessUids = plan.accessUids;
    return 'updated' as const;
  }

  // --- workspaces

  async getWorkspace(workspaceId: string): Promise<WorkspaceInfo | null> {
    const ws = this.db.get(`workspaces/${workspaceId}`);
    if (!ws) return null;
    return {
      ownerId: String(ws.ownerId ?? ''),
      memberIds: [...((ws.memberIds as string[]) ?? [])],
      roles: { ...((ws.roles as Record<string, WorkspaceRole>) ?? {}) },
      deletionJobId: typeof ws.deletionJobId === 'string' ? ws.deletionJobId : null,
    };
  }
  async sealWorkspace(workspaceId: string, jobId: string, ownerUid: string): Promise<SealDecision> {
    this.step('sealWorkspace');
    const info = await this.getWorkspace(workspaceId);
    const decision = decideSeal(info, jobId, ownerUid);
    if (decision === 'seal') {
      const ws = this.db.get(`workspaces/${workspaceId}`) as Doc;
      this.destroy(`seal:${workspaceId}`);
      for (const [path, invite] of this.db.docs) {
        if (path.startsWith(`workspaces/${workspaceId}/invites/`) && invite.status === 'pending') {
          invite.status = 'revoked';
        }
      }
      ws.memberIds = [];
      ws.roles = {};
      ws.deletingAt = this.nowMs;
      ws.deletionJobId = jobId;
    }
    return decision;
  }
  async transaction<T>(fn: (tx: DeletionMembershipTx) => Promise<T>): Promise<T> {
    this.step('transaction');
    const writes: Array<() => void> = [];
    const wsDoc = (id: string) => this.db.get(`workspaces/${id}`);
    const tx: DeletionMembershipTx = {
      getWorkspace: async (id) => {
        const ws = wsDoc(id);
        if (!ws) return null;
        return {
          name: String(ws.name ?? ''),
          ownerId: String(ws.ownerId ?? ''),
          memberIds: [...((ws.memberIds as string[]) ?? [])],
          roles: { ...((ws.roles as Record<string, WorkspaceRole>) ?? {}) },
        };
      },
      listMemberJoins: async (id) =>
        [...this.db.docs.entries()]
          .filter(([p]) => p.startsWith(`workspaces/${id}/members/`) && isDocPath(p))
          .map(([p, d]) => ({
            uid: p.split('/')[3] as string,
            joinedAtMs: typeof d.joinedAt === 'number' ? d.joinedAt : 0,
          })),
      listUnavailableUids: async (uids) => {
        const unavailable = new Map<string, Unavailable>();
        for (const uid of uids) {
          const status = this.db.get(`users/${uid}`)?.accountStatus;
          if (this.db.get(`deletionJobs/${accountJobId(uid)}`) !== undefined) {
            unavailable.set(uid, 'leaving');
          } else if (status !== undefined && status !== 'approved') {
            unavailable.set(uid, 'unapproved');
          }
        }
        return unavailable;
      },
      transferOwnership: (id, newOwner, oldOwner) => {
        writes.push(() => {
          const ws = wsDoc(id) as Doc;
          const roles = ws.roles as Record<string, WorkspaceRole>;
          ws.ownerId = newOwner;
          roles[newOwner] = 'owner';
          roles[oldOwner] = 'admin';
          const newDoc = this.db.get(`workspaces/${id}/members/${newOwner}`);
          if (newDoc) newDoc.role = 'owner';
          const oldDoc = this.db.get(`workspaces/${id}/members/${oldOwner}`);
          if (oldDoc) oldDoc.role = 'admin';
        });
      },
      removeMember: (id, uid) => {
        writes.push(() => {
          const ws = wsDoc(id) as Doc;
          delete (ws.roles as Record<string, WorkspaceRole>)[uid];
          ws.memberIds = (ws.memberIds as string[]).filter((m) => m !== uid);
          this.destroy(`member:${id}/${uid}`);
          this.db.delete(`workspaces/${id}/members/${uid}`);
        });
      },
    };
    const result = await fn(tx);
    this.step('transaction-commit');
    for (const write of writes) write();
    return result;
  }
  async listMemberships(uid: string, after: string | null, limit: number) {
    return this.db
      .list('collection', 'workspaces')
      .filter(([, d]) => Array.isArray(d.memberIds) && d.memberIds.includes(uid))
      .map(([path, d]) => ({
        workspaceId: path.split('/')[1] as string,
        ownerId: String(d.ownerId ?? ''),
        role: ((d.roles as Record<string, WorkspaceRole>) ?? {})[uid] ?? null,
      }))
      .filter((m) => (after ? m.workspaceId > after : true))
      .slice(0, limit);
  }
  async deleteWorkspaceTree(workspaceId: string): Promise<void> {
    this.step('deleteWorkspaceTree');
    this.destroy(`workspaces/${workspaceId}`);
    this.db.deleteTree(`workspaces/${workspaceId}`);
  }
  async listTeamsWithMember(uid: string, after: string | null, limit: number) {
    return this.db
      .list('group', 'teams')
      .filter(([path, d]) => (d.memberUids as string[])?.includes(uid) && (!after || path > after))
      .slice(0, limit)
      .map(([path]) => {
        const segs = segments(path);
        return { path, workspaceId: segs[1] as string, teamId: segs[3] as string };
      });
  }
  async removeFromTeams(workspaceId: string, teamIds: string[], uid: string): Promise<void> {
    for (const id of teamIds) {
      const team = this.db.get(`workspaces/${workspaceId}/teams/${id}`);
      if (team) team.memberUids = (team.memberUids as string[]).filter((m) => m !== uid);
    }
  }

  // --- the person's rows

  async deleteUsageRows(uid: string): Promise<number> {
    const ids = [`apiUsage/${uid}`, `mcpUsage/${uid}`];
    for (const path of this.db.docs.keys()) {
      if (path.startsWith(`users/${uid}/apiTokens/`)) ids.push(`apiUsage/${path.split('/').pop()}`);
    }
    for (const [path, d] of this.db.list('group', 'incomingHooks')) {
      if (d.createdBy === uid) ids.push(`apiUsage/hook_${path.split('/').pop()}`);
    }
    for (const id of ids) this.db.delete(id);
    return ids.length;
  }
  async deleteFriendRows(uid: string, limit: number): Promise<{ removed: number; more: boolean }> {
    const own = [...this.db.docs.keys()].filter((p) => p.startsWith(`users/${uid}/friends/`));
    let removed = 0;
    const drop = (path: string) => {
      removed += 1;
      this.db.delete(path);
    };
    for (const path of own.slice(0, limit)) {
      const friend = path.split('/').pop() as string;
      drop(path);
      drop(`users/${friend}/friends/${uid}`);
    }
    let more = own.length > limit;
    for (const field of ['fromUid', 'toUid']) {
      const rows = this.db.list('collection', 'friendRequests').filter(([, d]) => d[field] === uid);
      for (const [path, data] of rows.slice(0, limit)) {
        const id = path.split('/').pop() as string;
        drop(path);
        if (field === 'fromUid' && typeof data.toUid === 'string') {
          drop(`users/${data.toUid}/friendRequestStates/${id}`);
        }
        if (
          field === 'toUid' &&
          typeof data.fromUid === 'string' &&
          typeof data.outboxKey === 'string'
        ) {
          drop(`users/${data.fromUid}/sentFriendRequests/${data.outboxKey}`);
        }
      }
      if (rows.length > limit) more = true;
      const cooldowns = this.db
        .list('collection', 'friendRequestCooldowns')
        .filter(([, d]) => d[field] === uid);
      for (const [path] of cooldowns.slice(0, limit)) drop(path);
      if (cooldowns.length > limit) more = true;
    }
    for (const path of [...this.db.docs.keys()]) {
      if (
        path.startsWith(`users/${uid}/friendRequestStates/`) ||
        path.startsWith(`users/${uid}/sentFriendRequests/`)
      ) {
        drop(path);
      }
    }
    for (const [path] of this.db
      .list('collection', 'friendRequestJobs')
      .filter(([, d]) => d.fromUid === uid)) {
      drop(path);
    }
    return { removed, more };
  }
  async deleteWebhooks(paths: ReadonlyArray<string>): Promise<void> {
    for (const path of paths) {
      const [, boardId, , id] = segments(path);
      this.destroy(path);
      this.db.delete(path);
      this.db.delete(`boards/${boardId}/webhookSecrets/${id}`);
      for (const [p, d] of this.db.list('collection', 'webhookDeliveries')) {
        if (d.webhookId === id && d.boardId === boardId) this.db.delete(p);
      }
    }
  }
  async deleteIncomingHooks(paths: ReadonlyArray<string>): Promise<void> {
    for (const path of paths) {
      const [, boardId, , id] = segments(path);
      this.destroy(path);
      this.db.delete(path);
      this.db.delete(`apiUsage/hook_${id}`);
      for (const [p, d] of this.db.list('collection', 'incomingHookIndex')) {
        if (d.hookId === id && d.boardId === boardId) this.db.delete(p);
      }
      await this.deleteIdempotencyRows(`hook_${id}_`, 1000);
    }
  }
  async deleteIdempotencyRows(prefix: string, limit: number): Promise<number> {
    const rows = this.db
      .list('collection', 'apiIdempotency')
      .filter(([path]) => (path.split('/')[1] as string).startsWith(prefix))
      .slice(0, limit);
    for (const [path] of rows) this.db.delete(path);
    return rows.length;
  }
  async deleteUserTree(uid: string): Promise<void> {
    this.step('deleteUserTree');
    // PROFILE-1: the person's picture objects (every version, by prefix) go first; a retry finds the user tree and runs again.
    this.destroy(`storage:avatars/${uid}/`);
    this.destroy(`users/${uid}`);
    this.db.deleteTree(`users/${uid}`);
  }

  // --- the Inbox

  async listInboxThreadIds(uid: string, limit: number): Promise<string[]> {
    return this.db
      .list('collection', 'inbox')
      .filter(([, d]) => d.senderUid === uid)
      .map(([path]) => path.split('/')[1] as string)
      .slice(0, limit);
  }
  async deleteInboxThread(threadId: string): Promise<void> {
    this.step('deleteInboxThread');
    this.destroy(`inbox/${threadId}`);
    this.db.deleteTree(`inbox/${threadId}`);
    this.db.deleteTree(`inboxNotes/${threadId}`);
    this.db.deleteTree(`inboxAudit/${threadId}`);
  }
  async deleteInboxLimits(uid: string): Promise<void> {
    this.destroy(`inboxLimits/${uid}`);
    this.db.delete(`inboxLimits/${uid}`);
  }
  async listAdminUids(): Promise<string[]> {
    return [...this.auth.entries()].filter(([, u]) => u.claims.admin === true).map(([uid]) => uid);
  }

  // --- Auth

  lock = {
    clearClaims: async (uid: string) => {
      this.log.push('lock:claims');
      const user = this.auth.get(uid);
      if (user) user.claims = {};
    },
    disable: async (uid: string) => {
      this.log.push('lock:disabled');
      const user = this.auth.get(uid);
      if (user) user.disabled = true;
    },
    markBlocked: async (uid: string) => {
      this.log.push('lock:status');
      const user = this.db.get(`users/${uid}`);
      if (user) user.accountStatus = 'blocked';
    },
    revokeRefreshTokens: async (uid: string) => {
      this.log.push('lock:refresh-tokens');
      const user = this.auth.get(uid);
      if (user) user.refreshRevoked = true;
    },
    revokeApiTokens: async (uid: string) => {
      this.log.push('lock:api-tokens');
      for (const [path, d] of this.db.docs) {
        if (path.startsWith(`users/${uid}/apiTokens/`)) d.revokedAt = this.nowMs;
      }
    },
    revokeMcpGrants: async (uid: string) => {
      this.log.push('lock:mcp-grants');
      for (const [path, d] of this.db.docs) {
        if (path.startsWith(`users/${uid}/mcpGrants/`)) d.revokedAt = this.nowMs;
      }
    },
  };
  async deleteAuthUser(uid: string): Promise<void> {
    this.step('deleteAuthUser');
    this.log.push('destroy:auth-user');
    const user = this.auth.get(uid);
    if (user) {
      user.deleted = true;
      user.deletedAt = this.nowMs;
    }
  }

  // --- the daily safety net

  safetyNet(): SafetyNetStore {
    const jobs = () => this.db.list('collection', 'deletionJobs');
    return {
      listSweepsDue: async (nowMs, limit) =>
        jobs()
          .filter(([, j]) => j.status === 'sweep-pending' && (j.notBefore as number) <= nowMs)
          .map(([p]) => p.split('/')[1] as string)
          .slice(0, limit),
      listStalled: async (nowMs, staleMs, limit) =>
        jobs()
          .filter(
            ([, j]) =>
              j.status === 'failed' ||
              (j.status === 'running' && (j.updatedAt as number) < nowMs - staleMs),
          )
          .map(([p]) => p.split('/')[1] as string)
          .slice(0, limit),
      startSweep: async (jobId, nowMs) => {
        const job = this.db.get(`deletionJobs/${jobId}`);
        if (!job || job.status !== 'sweep-pending' || (job.notBefore as number) > nowMs)
          return false;
        Object.assign(job, {
          status: 'running',
          phase: 'sweep',
          sub: {},
          errors: 0,
          lastError: null,
          runs: (job.runs as number) + 1,
          updatedAt: nowMs,
        });
        return true;
      },
      nudge: async (jobId, nowMs, staleMs) => {
        const job = this.db.get(`deletionJobs/${jobId}`);
        if (!job) return false;
        const stale = (job.updatedAt as number) < nowMs - staleMs;
        if (!(job.status === 'failed' || (job.status === 'running' && stale))) return false;
        Object.assign(job, {
          status: 'running',
          errors: 0,
          nudgedAt: nowMs,
          runs: (job.runs as number) + 1,
          updatedAt: nowMs,
        });
        return true;
      },
    };
  }
}
