import { HttpsError } from 'firebase-functions/v2/https';
import type { DeletionDecision, WorkspaceRole } from '@atrium/shared';
import { describe, expect, it } from 'vitest';
import { workspaceJobId, type PlanInput, type SealState } from './account-deletion';
import type { CallerActor } from './actor';
import { accountDeletionEnabled } from './deletion-flag';
import {
  DELETION_CALL_MIN_INTERVAL_MS,
  deleteAccount,
  deleteWorkspace,
  type DeletionRequestDeps,
  type DeletionRequestStore,
  type WorkspaceDecision,
} from './deletion-requests';

const NOW = 1_800_000_000_000;
const ME = 'uidAvery';
const BLAKE = 'uidBlake';
const CASEY = 'uidCasey';
const DREW = 'uidDrew';

interface Ws {
  name: string;
  ownerId: string;
  roles: Record<string, WorkspaceRole>;
  deletionJobId: string | null;
  pendingInvites: number;
  /** WS-archive-1: an archived workspace is still deletable. */
  archivedAt?: Date | null;
  archivedBy?: string | null;
}

class FakeStore implements DeletionRequestStore {
  calls: string[] = [];
  workspaces = new Map<string, Ws>();
  jobs = new Map<string, Record<string, unknown>>();
  lastCallAt = new Map<string, number>();
  admins: string[] = [];
  lockedAt: number | null = null;
  lockFails = false;

  constructor() {
    this.workspaces.set('shared', {
      name: 'Family Plans',
      ownerId: ME,
      roles: { [ME]: 'owner', [BLAKE]: 'admin', [CASEY]: 'member' },
      deletionJobId: null,
      pendingInvites: 2,
    });
    this.workspaces.set('solo', {
      name: 'Scratch',
      ownerId: ME,
      roles: { [ME]: 'owner' },
      deletionJobId: null,
      pendingInvites: 0,
    });
  }

  blocked = new Set<string>();

  async claimCall(uid: string, nowMs: number, minIntervalMs: number, kind: 'plan' | 'write') {
    this.calls.push(`claim-${kind}`);
    const key = `${kind}:${uid}`;
    const last = this.lastCallAt.get(key);
    if (last !== undefined && nowMs - last < minIntervalMs) {
      return { claimed: false, retryAfterMs: minIntervalMs - (nowMs - last) };
    }
    this.lastCallAt.set(key, nowMs);
    return { claimed: true, retryAfterMs: 0 };
  }
  async getCallerState(uid: string) {
    this.calls.push('caller-state');
    return { accountOk: !this.blocked.has(uid), jobExists: this.jobs.has(`account-${uid}`) };
  }
  async leavingUids(uids: string[]) {
    this.calls.push('leaving');
    return new Set(uids.filter((u) => this.jobs.has(`account-${u}`)));
  }
  async ineligibleUids(uids: string[]) {
    this.calls.push('ineligible');
    return new Set(uids.filter((u) => this.blocked.has(u) || this.jobs.has(`account-${u}`)));
  }
  async loadPlanInput(uid: string, isLastSiteAdmin: boolean): Promise<PlanInput> {
    this.calls.push('plan');
    return {
      uid,
      workspaces: [...this.workspaces.entries()]
        .filter(([, w]) => uid in w.roles)
        .map(([id, w]) => ({
          workspaceId: id,
          name: w.name,
          icon: 'W' as never,
          color: '#6161ff',
          ownerId: w.ownerId,
          roles: w.roles,
        })),
      memberDocs: {},
      boardCounts: {},
      isLastSiteAdmin,
    };
  }
  async listAdminUids() {
    this.calls.push('admins');
    return this.admins;
  }
  async createAccountJob(input: { uid: string } & Record<string, unknown>) {
    this.calls.push('create-job');
    if (this.jobs.has(`account-${input.uid}`)) return 'exists' as const;
    this.jobs.set(`account-${input.uid}`, { ...input, phase: 'lock', lockedAt: null });
    return 'created' as const;
  }
  lock = {
    clearClaims: async () => void this.calls.push('claims'),
    disable: async () => void this.calls.push('disabled'),
    markBlocked: async (uid: string) => {
      this.blocked.add(uid);
      this.calls.push('status');
    },
    revokeRefreshTokens: async () => {
      if (this.lockFails) throw new Error('auth down');
      this.calls.push('refresh-tokens');
    },
    revokeApiTokens: async () => void this.calls.push('api-tokens'),
    revokeMcpGrants: async () => void this.calls.push('mcp-grants'),
  };
  async markLocked(uid: string, nowMs: number) {
    this.calls.push('marked-locked');
    const job = this.jobs.get(`account-${uid}`);
    if (job && job.lockedAt === null) {
      job.lockedAt = nowMs;
      if (job.phase === 'lock') job.phase = 'inbox';
    }
  }
  async sealWorkspaceJob(
    workspaceId: string,
    uid: string,
    decide: (ws: (SealState & { name: string }) | null, jobUid: string | null) => WorkspaceDecision,
    write: boolean,
  ) {
    this.calls.push(write ? 'seal-write' : 'seal-dry');
    const ws = this.workspaces.get(workspaceId);
    const job = this.jobs.get(workspaceJobId(workspaceId));
    const decision = decide(ws ? { ...ws } : null, typeof job?.uid === 'string' ? job.uid : null);
    if (decision === 'seal' && write && ws) {
      ws.pendingInvites = 0;
      ws.roles = {};
      ws.deletionJobId = workspaceJobId(workspaceId);
      this.jobs.set(workspaceJobId(workspaceId), { uid, phase: 'boards', kind: 'workspace' });
    }
    return decision;
  }
}

const actor = (
  over: Partial<CallerActor> = {},
  claims: Record<string, unknown> = {},
): CallerActor => ({
  uid: ME,
  email: 'Avery@Example.com',
  emailVerified: true,
  displayName: 'Avery Quinn',
  photoURL: null,
  accountStatus: 'approved',
  claims: { acct: 'approved', auth_time: NOW / 1000 - 60, ...claims },
  ...over,
});

const world = (over: Partial<DeletionRequestDeps> = {}) => {
  const store = new FakeStore();
  const logs: string[] = [];
  let now = NOW;
  const deps: DeletionRequestDeps = {
    store,
    enabled: () => true,
    now: () => now,
    log: (event) => logs.push(event),
    ...over,
  };
  return { store, deps, logs, advance: (ms: number) => (now += ms) };
};

const transfer: DeletionDecision = {
  workspaceId: 'shared',
  action: 'transfer',
  newOwnerUid: BLAKE,
};
const start = (decisions: unknown[] = [transfer], confirm: unknown = 'DELETE') => ({
  action: 'start',
  confirm,
  decisions,
});

async function reason(promise: Promise<unknown>): Promise<{ code: string; reason?: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpsError) {
      return {
        code: error.code,
        reason: (error.details as { reason?: string } | undefined)?.reason,
      };
    }
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the kill switch', () => {
  it('reads ACCOUNT_DELETION_ENABLED on every call and ships off', () => {
    const before = process.env.ACCOUNT_DELETION_ENABLED;
    delete process.env.ACCOUNT_DELETION_ENABLED;
    expect(accountDeletionEnabled()).toBe(false);
    process.env.ACCOUNT_DELETION_ENABLED = 'false';
    expect(accountDeletionEnabled()).toBe(false);
    process.env.ACCOUNT_DELETION_ENABLED = 'true';
    expect(accountDeletionEnabled()).toBe(true);
    if (before === undefined) delete process.env.ACCOUNT_DELETION_ENABLED;
    else process.env.ACCOUNT_DELETION_ENABLED = before;
  });

  it('answers unavailable before touching anything, for all three actions', async () => {
    const { deps, store } = world({ enabled: () => false });
    for (const data of [{ action: 'plan' }, start()]) {
      expect(await reason(deleteAccount(deps, actor(), data))).toEqual({
        code: 'unavailable',
        reason: 'kill-switch',
      });
    }
    const ws = await reason(
      deleteWorkspace(deps, actor(), { workspaceId: 'solo', confirmName: 'Scratch' }),
    );
    expect(ws).toEqual({ code: 'unavailable', reason: 'kill-switch' });
    expect(store.calls).toEqual([]);
    expect(store.jobs.size).toBe(0);
  });
});

describe('deleteAccount plan', () => {
  it('returns the plan for the caller only', async () => {
    const { deps } = world();
    const plan = await deleteAccount(deps, actor(), { action: 'plan' });
    expect(plan).toMatchObject({
      ownedSolo: [{ workspaceId: 'solo' }],
      isLastSiteAdmin: false,
      memberOfCount: 0,
    });
    expect('ownedShared' in plan && plan.ownedShared.map((w) => w.workspaceId)).toEqual(['shared']);
  });

  it('reports the last site admin', async () => {
    const { deps, store } = world();
    store.admins = [ME];
    const plan = await deleteAccount(deps, actor({}, { admin: true }), { action: 'plan' });
    expect(plan).toMatchObject({ isLastSiteAdmin: true });
  });

  it('ignores a uid in the input: unknown keys are refused, the plan is the caller own', async () => {
    const { deps } = world();
    const refusal = await reason(deleteAccount(deps, actor(), { action: 'plan', uid: BLAKE }));
    expect(refusal.code).toBe('invalid-argument');
  });

  it('is rate limited', async () => {
    const { deps, advance } = world();
    await deleteAccount(deps, actor(), { action: 'plan' });
    expect(await reason(deleteAccount(deps, actor(), { action: 'plan' }))).toEqual({
      code: 'resource-exhausted',
      reason: 'too-many-requests',
    });
    advance(DELETION_CALL_MIN_INTERVAL_MS);
    await expect(deleteAccount(deps, actor(), { action: 'plan' })).resolves.toBeDefined();
  });
});

describe('deleteAccount start: refusals create nothing and lock nothing', () => {
  const refuses = async (
    data: unknown,
    expected: { code: string; reason?: string },
    options: { actor?: CallerActor; setup?: (s: FakeStore) => void } = {},
  ) => {
    const { deps, store } = world();
    options.setup?.(store);
    expect(await reason(deleteAccount(deps, options.actor ?? actor(), data))).toEqual(expected);
    expect(store.jobs.size).toBe(0);
    expect(store.calls).not.toContain('claims');
  };

  it('a wrong or missing confirmation word', async () => {
    const expected = { code: 'invalid-argument', reason: 'confirm-mismatch' };
    await refuses(start([transfer], 'delete'), expected);
    await refuses(start([transfer], ''), expected);
    await refuses({ action: 'start', decisions: [transfer] }, expected);
  });

  it('a stale sign-in (11 minutes) but accepts 9 minutes', async () => {
    const stale = actor({}, { auth_time: NOW / 1000 - 11 * 60 });
    await refuses(
      start(),
      { code: 'failed-precondition', reason: 'recent-sign-in' },
      { actor: stale },
    );
    const noTime = actor({ claims: { acct: 'approved' } });
    await refuses(
      start(),
      { code: 'failed-precondition', reason: 'recent-sign-in' },
      { actor: noTime },
    );
    const { deps, store } = world();
    const fresh = actor({}, { auth_time: NOW / 1000 - 9 * 60 });
    await deleteAccount(deps, fresh, start());
    expect(store.jobs.has(`account-${ME}`)).toBe(true);
  });

  it('the last site admin', async () => {
    await refuses(
      start(),
      { code: 'failed-precondition', reason: 'last-site-admin' },
      { actor: actor({}, { admin: true }), setup: (s) => (s.admins = [ME]) },
    );
  });

  it('a new owner who is not a member of the workspace', async () => {
    await refuses(
      start([{ workspaceId: 'shared', action: 'transfer', newOwnerUid: 'uidStranger' }]),
      { code: 'failed-precondition', reason: 'plan-changed' },
    );
  });

  it('a new owner who is the caller', async () => {
    await refuses(start([{ workspaceId: 'shared', action: 'transfer', newOwnerUid: ME }]), {
      code: 'failed-precondition',
      reason: 'plan-changed',
    });
  });

  it('decisions that miss an owned shared workspace, or name one the caller does not own', async () => {
    await refuses(start([]), { code: 'failed-precondition', reason: 'plan-changed' });
    await refuses(start([transfer, { workspaceId: 'someoneElses', action: 'delete' }]), {
      code: 'failed-precondition',
      reason: 'plan-changed',
    });
  });

  it('a malformed request and a smuggled uid', async () => {
    await refuses(
      { action: 'start', confirm: 'DELETE' },
      { code: 'invalid-argument', reason: undefined },
    );
    await refuses({ ...start(), uid: BLAKE }, { code: 'invalid-argument', reason: undefined });
  });
});

describe('deleteAccount start', () => {
  it('creates the job from the validated choices, locks in order, then marks the job locked', async () => {
    const { deps, store, logs } = world();
    store.workspaces.get('shared')!.roles[DREW] = 'viewer';
    const result = await deleteAccount(deps, actor(), start());
    expect(result).toEqual({ status: 'started' });
    const job = store.jobs.get(`account-${ME}`)!;
    expect(job).toMatchObject({
      uid: ME,
      email: 'avery@example.com',
      transfers: [{ workspaceId: 'shared', newOwnerUid: BLAKE }],
      deleteWorkspaces: ['solo'],
      phase: 'inbox',
      lockedAt: NOW,
    });
    const i = (name: string) => store.calls.indexOf(name);
    expect(i('create-job')).toBeLessThan(i('claims'));
    expect(
      ['claims', 'disabled', 'status', 'refresh-tokens', 'api-tokens', 'mcp-grants'].map(i),
    ).toEqual([...Array(6).keys()].map((n) => i('claims') + n));
    expect(i('marked-locked')).toBeGreaterThan(i('mcp-grants'));
    expect(logs).toEqual(['account deletion started']);
    // No name, email or id in the log lines.
    expect(logs.join(' ')).not.toMatch(/avery|uid|example/i);
  });

  it('the uid always comes from the caller', async () => {
    const { deps, store } = world();
    await deleteAccount(deps, actor({ uid: CASEY, email: null }), start([]));
    expect([...store.jobs.keys()]).toEqual([`account-${CASEY}`]);
  });

  it('a delete decision puts the shared workspace on the deletion list', async () => {
    const { deps, store } = world();
    await deleteAccount(deps, actor(), start([{ workspaceId: 'shared', action: 'delete' }]));
    expect(store.jobs.get(`account-${ME}`)).toMatchObject({
      transfers: [],
      deleteWorkspaces: ['shared', 'solo'],
    });
  });

  it('a duplicate start finds the job, creates nothing new and repeats the lock', async () => {
    const { deps, store, advance } = world();
    await deleteAccount(deps, actor(), start());
    const first = { ...store.jobs.get(`account-${ME}`)! };
    store.calls.length = 0;
    advance(DELETION_CALL_MIN_INTERVAL_MS);
    // Even with decisions that would now be refused: the job already exists.
    await expect(deleteAccount(deps, actor(), start([]))).resolves.toEqual({ status: 'started' });
    expect(store.calls).not.toContain('create-job');
    expect(store.calls).toContain('claims');
    expect(store.jobs.get(`account-${ME}`)).toEqual(first);
  });

  it('a retry still needs a recent sign-in and the typed word', async () => {
    const { deps, advance } = world();
    await deleteAccount(deps, actor(), start());
    advance(DELETION_CALL_MIN_INTERVAL_MS);
    const stale = actor({}, { auth_time: NOW / 1000 - 3600 });
    expect((await reason(deleteAccount(deps, stale, start()))).reason).toBe('recent-sign-in');
    expect((await reason(deleteAccount(deps, actor(), start([], 'no')))).reason).toBe(
      'confirm-mismatch',
    );
  });

  it('a failing lock throws, but the job already exists for the worker to finish', async () => {
    const { deps, store } = world();
    store.lockFails = true;
    await expect(deleteAccount(deps, actor(), start())).rejects.toThrow('auth down');
    expect(store.jobs.has(`account-${ME}`)).toBe(true);
    expect(store.calls).not.toContain('marked-locked');
  });

  it('start is rate limited too', async () => {
    const { deps } = world();
    await deleteAccount(deps, actor(), start());
    expect((await reason(deleteAccount(deps, actor(), start()))).code).toBe('resource-exhausted');
  });
});

describe('deleteWorkspace', () => {
  const input = { workspaceId: 'shared', confirmName: 'Family Plans' };

  it('the owner seals and starts the job; members lose access at once', async () => {
    const { deps, store, logs } = world();
    await expect(deleteWorkspace(deps, actor(), input)).resolves.toEqual({ status: 'started' });
    const ws = store.workspaces.get('shared')!;
    expect(ws).toMatchObject({ roles: {}, deletionJobId: 'workspace-shared', pendingInvites: 0 });
    expect(store.jobs.get('workspace-shared')).toMatchObject({ uid: ME, phase: 'boards' });
    expect(logs.join(' ')).not.toMatch(/family|shared/i);
  });

  it('an archived workspace is still deleted by its owner (WS-archive-1)', async () => {
    const { deps, store } = world();
    Object.assign(store.workspaces.get('shared')!, { archivedAt: new Date(NOW), archivedBy: ME });
    await expect(deleteWorkspace(deps, actor(), input)).resolves.toEqual({ status: 'started' });
    expect(store.workspaces.get('shared')).toMatchObject({ deletionJobId: 'workspace-shared' });
    expect(store.jobs.get('workspace-shared')).toMatchObject({ uid: ME, phase: 'boards' });
  });

  it('the typed name is trimmed and case-insensitive', async () => {
    const { deps } = world();
    await expect(
      deleteWorkspace(deps, actor(), { ...input, confirmName: '  family PLANS ' }),
    ).resolves.toEqual({ status: 'started' });
  });

  it('a wrong or empty name seals nothing', async () => {
    for (const confirmName of ['Family', '', '   ']) {
      const { deps, store } = world();
      expect(await reason(deleteWorkspace(deps, actor(), { ...input, confirmName }))).toEqual({
        code: 'invalid-argument',
        reason: 'confirm-mismatch',
      });
      expect(store.jobs.size).toBe(0);
      expect(store.workspaces.get('shared')!.deletionJobId).toBeNull();
    }
  });

  it('an admin or member (not the owner) is refused with not-owner and nothing changes', async () => {
    for (const uid of [BLAKE, CASEY]) {
      const { deps, store } = world();
      expect(await reason(deleteWorkspace(deps, actor({ uid, email: null }), input))).toEqual({
        code: 'permission-denied',
        reason: 'not-owner',
      });
      expect(store.jobs.size).toBe(0);
      expect(Object.keys(store.workspaces.get('shared')!.roles)).toHaveLength(3);
    }
  });

  it('a person outside the workspace gets the same refusal as a member', async () => {
    const { deps } = world();
    expect(
      await reason(deleteWorkspace(deps, actor({ uid: 'uidStranger', email: null }), input)),
    ).toEqual({ code: 'permission-denied', reason: 'not-owner' });
  });

  it('a missing workspace is not-found', async () => {
    const { deps } = world();
    expect(
      (await reason(deleteWorkspace(deps, actor(), { ...input, workspaceId: 'nope' }))).code,
    ).toBe('not-found');
  });

  it('a duplicate call by the owner is idempotent; by anyone else it is refused', async () => {
    const { deps, store, advance } = world();
    await deleteWorkspace(deps, actor(), input);
    const job = { ...store.jobs.get('workspace-shared')! };
    advance(DELETION_CALL_MIN_INTERVAL_MS);
    await expect(deleteWorkspace(deps, actor(), input)).resolves.toEqual({ status: 'started' });
    expect(store.jobs.get('workspace-shared')).toEqual(job);
    expect(
      (await reason(deleteWorkspace(deps, actor({ uid: BLAKE, email: null }), input))).reason,
    ).toBe('not-owner');
  });

  it('a workspace sealed by an account job is not deletable by a workspace job', async () => {
    const { deps, store } = world();
    store.workspaces.get('shared')!.deletionJobId = `account-${ME}`;
    expect((await reason(deleteWorkspace(deps, actor(), input))).reason).toBe('not-owner');
    expect(store.jobs.size).toBe(0);
  });

  it('is rate limited', async () => {
    const { deps } = world();
    await deleteWorkspace(deps, actor(), { workspaceId: 'solo', confirmName: 'Scratch' });
    expect((await reason(deleteWorkspace(deps, actor(), input))).code).toBe('resource-exhausted');
  });

  it('uses the same seal gate as the worker: a workspace sealed by another job is refused', async () => {
    const { deps, store } = world();
    store.workspaces.get('shared')!.deletionJobId = 'workspace-other';
    expect((await reason(deleteWorkspace(deps, actor(), input))).reason).toBe('not-owner');
    expect(store.calls).not.toContain('seal-write');
  });
});

describe('fixer pass: locked, blocked and deleting accounts', () => {
  const input = { workspaceId: 'shared', confirmName: 'Family Plans' };

  it('M1: after A starts the deletion, A old token cannot delete the workspace A gave away', async () => {
    const { deps, store, advance } = world();
    await deleteAccount(deps, actor(), start());
    advance(DELETION_CALL_MIN_INTERVAL_MS);
    expect(await reason(deleteWorkspace(deps, actor(), input))).toEqual({
      code: 'permission-denied',
      reason: 'account-deleting',
    });
    expect(await reason(deleteAccount(deps, actor(), { action: 'plan' }))).toEqual({
      code: 'permission-denied',
      reason: 'account-deleting',
    });
    expect(store.jobs.has('workspace-shared')).toBe(false);
  });

  it('M1: a blocked account (no job yet) is refused for all three calls', async () => {
    const { deps, store } = world();
    store.blocked.add(ME);
    const expected = { code: 'permission-denied', reason: 'account-not-approved' };
    expect(await reason(deleteWorkspace(deps, actor(), input))).toEqual(expected);
    expect(await reason(deleteAccount(deps, actor(), { action: 'plan' }))).toEqual(expected);
    expect(await reason(deleteAccount(deps, actor(), start()))).toEqual(expected);
    expect(store.jobs.size).toBe(0);
  });

  it('M2: a workspace cannot be given to someone whose own deletion runs or who is blocked', async () => {
    const marks = [
      (s: FakeStore) => s.jobs.set(`account-${BLAKE}`, { uid: BLAKE }),
      (s: FakeStore) => s.blocked.add(BLAKE),
    ];
    for (const mark of marks) {
      const { deps, store, advance } = world();
      mark(store);
      const plan = await deleteAccount(deps, actor(), { action: 'plan' });
      if (!('ownedShared' in plan)) throw new Error('expected a plan');
      expect(plan.ownedShared[0]?.otherMembers.map((m) => m.uid)).toEqual([CASEY]);
      advance(DELETION_CALL_MIN_INTERVAL_MS);
      expect(await reason(deleteAccount(deps, actor(), start()))).toEqual({
        code: 'failed-precondition',
        reason: 'plan-changed',
      });
      expect(store.jobs.has(`account-${ME}`)).toBe(false);
    }
  });

  it('M1: a blocked member keeps the workspace shared; they are not offered, and A can still delete it', async () => {
    const { deps, store, advance } = world();
    store.blocked.add(BLAKE);
    store.blocked.add(CASEY);
    const plan = await deleteAccount(deps, actor(), { action: 'plan' });
    if (!('ownedShared' in plan)) throw new Error('expected a plan');
    expect(plan.ownedShared.map((w) => w.workspaceId)).toEqual(['shared']);
    expect(plan.ownedShared[0]?.otherMembers).toEqual([]);
    expect(plan.ownedSolo.map((w) => w.workspaceId)).toEqual(['solo']);
    advance(1);
    expect((await reason(deleteAccount(deps, actor(), start([transfer])))).reason).toBe(
      'plan-changed',
    );
    await deleteAccount(deps, actor(), start([{ workspaceId: 'shared', action: 'delete' }]));
    expect(store.jobs.get(`account-${ME}`)).toMatchObject({
      deleteWorkspaces: ['shared', 'solo'],
    });
  });

  it('M1: members who are leaving drop out; with nobody else left the workspace is solo', async () => {
    const { deps, store } = world();
    store.jobs.set(`account-${BLAKE}`, { uid: BLAKE });
    store.jobs.set(`account-${CASEY}`, { uid: CASEY });
    const plan = await deleteAccount(deps, actor(), { action: 'plan' });
    if (!('ownedShared' in plan)) throw new Error('expected a plan');
    expect(plan.ownedShared).toEqual([]);
    expect(plan.ownedSolo.map((w) => w.workspaceId).sort()).toEqual(['shared', 'solo']);
  });

  it('M2: plan-changed, then the dialog reload and the corrected start within 2 s are not rate limited', async () => {
    const { deps, store } = world();
    const bad = start([{ workspaceId: 'shared', action: 'transfer', newOwnerUid: 'uidStranger' }]);
    expect((await reason(deleteAccount(deps, actor(), bad))).reason).toBe('plan-changed');
    expect(store.calls.filter((c) => c.startsWith('claim'))).toEqual([]);
    await expect(deleteAccount(deps, actor(), { action: 'plan' })).resolves.toBeDefined();
    await expect(deleteAccount(deps, actor(), start())).resolves.toEqual({ status: 'started' });
  });

  it('M2: the last-site-admin refusal does not use the slot either', async () => {
    const { deps, store } = world();
    store.admins = [ME];
    expect((await reason(deleteAccount(deps, actor(), start()))).reason).toBe('last-site-admin');
    await expect(deleteAccount(deps, actor(), { action: 'plan' })).resolves.toBeDefined();
  });

  it('L1: a workspace id with a slash or other odd characters is invalid-argument', async () => {
    for (const workspaceId of ['a/b', '../x', 'a b', '', 'x'.repeat(129), 'ws.1']) {
      const { deps, store } = world();
      expect(
        (await reason(deleteWorkspace(deps, actor(), { workspaceId, confirmName: 'x' }))).code,
      ).toBe('invalid-argument');
      expect(store.calls).toEqual([]);
    }
  });

  it('L4: a wrong name or a non-owner does not use the rate-limit slot, and nothing is written', async () => {
    const { deps, store } = world();
    const wrong = { workspaceId: 'shared', confirmName: 'nope' };
    expect((await reason(deleteWorkspace(deps, actor(), wrong))).reason).toBe('confirm-mismatch');
    expect(
      (await reason(deleteWorkspace(deps, actor({ uid: BLAKE, email: null }), wrong))).reason,
    ).toBe('not-owner');
    expect(store.calls.filter((c) => c.startsWith('claim') || c === 'seal-write')).toEqual([]);
    await expect(
      deleteWorkspace(deps, actor(), { workspaceId: 'shared', confirmName: 'Family Plans' }),
    ).resolves.toEqual({ status: 'started' });
  });

  it('L1: the retry after recent-sign-in or confirm-mismatch does not use up the rate limit', async () => {
    const { deps, store } = world();
    const stale = actor({}, { auth_time: NOW / 1000 - 3600 });
    expect((await reason(deleteAccount(deps, stale, start()))).reason).toBe('recent-sign-in');
    expect((await reason(deleteAccount(deps, actor(), start([], 'x')))).reason).toBe(
      'confirm-mismatch',
    );
    expect(store.calls.filter((c) => c.startsWith('claim'))).toEqual([]);
    // The corrected retry at the same instant goes through.
    await expect(deleteAccount(deps, actor(), start())).resolves.toEqual({ status: 'started' });
  });

  it('L1: too-many-requests says how long to wait', async () => {
    const { deps, advance } = world();
    await deleteAccount(deps, actor(), { action: 'plan' });
    advance(500);
    const error = await deleteAccount(deps, actor(), { action: 'plan' }).catch((e: unknown) => e);
    expect((error as HttpsError).details).toEqual({ reason: 'too-many-requests', retryAfter: 2 });
  });

  it('L3: deleteWorkspace answers unavailable before parsing, and parses the raw input after', async () => {
    const off = world({ enabled: () => false });
    expect((await reason(deleteWorkspace(off.deps, actor(), { nonsense: true }))).code).toBe(
      'unavailable',
    );
    const on = world();
    expect((await reason(deleteWorkspace(on.deps, actor(), { nonsense: true }))).code).toBe(
      'invalid-argument',
    );
    expect((await reason(deleteWorkspace(on.deps, actor(), undefined))).code).toBe(
      'invalid-argument',
    );
    expect(on.store.calls).toEqual([]);
  });

  it('L2: the directory decides who the last admin is, not the token', async () => {
    const { deps, store } = world();
    store.admins = [ME];
    // No admin claim on the token, but the directory says the caller is the only admin.
    expect(await deleteAccount(deps, actor(), { action: 'plan' })).toMatchObject({
      isLastSiteAdmin: true,
    });
    // A stale admin claim with another admin in the directory: not the last.
    const other = world();
    other.store.admins = [BLAKE];
    expect(
      await deleteAccount(other.deps, actor({}, { admin: true }), { action: 'plan' }),
    ).toMatchObject({ isLastSiteAdmin: false });
  });
});
