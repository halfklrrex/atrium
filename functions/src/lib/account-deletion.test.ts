import type { DeletionDecision, WorkspaceRole } from '@atrium/shared';
import { describe, expect, it } from 'vitest';
import {
  LOCK_ORDER,
  assertConfirmWord,
  assertNotLastSiteAdmin,
  assertRecentSignIn,
  computeDeletionPlan,
  decideSeal,
  isLastSiteAdmin,
  isSealedBy,
  leaveInTransaction,
  lockAccount,
  pickFallbackOwner,
  planAccessCleanup,
  transferAndLeaveInTransaction,
  validateDecisions,
  type AccountLockPorts,
  type DeletionMembershipTx,
  type PlanInput,
} from './account-deletion';

const ME = 'uidAvery';
const BLAKE = 'uidBlake';
const CASEY = 'uidCasey';
const DREW = 'uidDrew';
const NOW = 1_800_000_000_000;

const ws = (
  id: string,
  ownerId: string,
  roles: Record<string, WorkspaceRole>,
): PlanInput['workspaces'][number] => ({
  workspaceId: id,
  name: `Workspace ${id}`,
  icon: 'W' as never,
  color: '#6161ff',
  ownerId,
  roles,
});

const planInput = (over: Partial<PlanInput> = {}): PlanInput => ({
  uid: ME,
  workspaces: [
    ws('shared', ME, { [ME]: 'owner', [CASEY]: 'member', [BLAKE]: 'admin', [DREW]: 'viewer' }),
    ws('solo', ME, { [ME]: 'owner' }),
    ws('theirs', BLAKE, { [BLAKE]: 'owner', [ME]: 'member' }),
  ],
  memberDocs: {
    shared: [
      { uid: CASEY, displayName: 'Casey Ng', email: 'casey@example.com' },
      { uid: BLAKE, displayName: 'Blake Rivera', email: 'blake@example.com' },
    ],
  },
  boardCounts: { shared: 7 },
  isLastSiteAdmin: false,
  ...over,
});

describe('computeDeletionPlan', () => {
  it('separates shared, solo and member-of workspaces', () => {
    const plan = computeDeletionPlan(planInput());
    expect(plan.ownedShared.map((w) => w.workspaceId)).toEqual(['shared']);
    expect(plan.ownedSolo).toEqual([{ workspaceId: 'solo', name: 'Workspace solo' }]);
    expect(plan.memberOfCount).toBe(1);
    expect(plan.isLastSiteAdmin).toBe(false);
    expect(plan.ownedShared[0]?.boardCount).toBe(7);
  });

  it('lists the other members admins first, without the person', () => {
    const [shared] = computeDeletionPlan(planInput()).ownedShared;
    expect(shared?.otherMembers.map((m) => [m.uid, m.role])).toEqual([
      [BLAKE, 'admin'],
      [CASEY, 'member'],
      [DREW, 'viewer'],
    ]);
    expect(shared?.otherMembers[2]).toMatchObject({ displayName: null, email: null });
  });

  it('carries the last site admin flag', () => {
    expect(computeDeletionPlan(planInput({ isLastSiteAdmin: true })).isLastSiteAdmin).toBe(true);
  });

  it('a person with no workspaces has an empty plan', () => {
    expect(computeDeletionPlan(planInput({ workspaces: [] }))).toEqual({
      ownedShared: [],
      ownedSolo: [],
      memberOfCount: 0,
      isLastSiteAdmin: false,
    });
  });
});

describe('validateDecisions', () => {
  const plan = computeDeletionPlan(planInput());
  const transfer: DeletionDecision = {
    workspaceId: 'shared',
    action: 'transfer',
    newOwnerUid: BLAKE,
  };

  it('turns the decisions into transfers and a delete list (solo workspaces included)', () => {
    expect(validateDecisions(plan, [transfer], ME)).toEqual({
      transfers: [{ workspaceId: 'shared', newOwnerUid: BLAKE }],
      deleteWorkspaces: ['solo'],
    });
    expect(validateDecisions(plan, [{ workspaceId: 'shared', action: 'delete' }], ME)).toEqual({
      transfers: [],
      deleteWorkspaces: ['shared', 'solo'],
    });
  });

  const planChanged = (decisions: DeletionDecision[], p = plan) => {
    try {
      validateDecisions(p, decisions, ME);
    } catch (error) {
      return {
        code: (error as { code: string }).code,
        details: (error as { details: unknown }).details,
      };
    }
    return null;
  };

  it('refuses with plan-changed when a decision is missing, extra or doubled', () => {
    const expected = { code: 'failed-precondition', details: { reason: 'plan-changed' } };
    expect(planChanged([])).toEqual(expected);
    expect(planChanged([transfer, { workspaceId: 'solo', action: 'delete' }])).toEqual(expected);
    expect(planChanged([transfer, transfer])).toEqual(expected);
  });

  it('refuses a new owner who left, who is the caller, or who never was a member', () => {
    const expected = { code: 'failed-precondition', details: { reason: 'plan-changed' } };
    expect(planChanged([{ ...transfer, newOwnerUid: 'uidGone' } as DeletionDecision])).toEqual(
      expected,
    );
    expect(planChanged([{ ...transfer, newOwnerUid: ME } as DeletionDecision])).toEqual(expected);
  });

  it('a plan that became empty (everyone left) needs no decision', () => {
    const solo = computeDeletionPlan(
      planInput({ workspaces: [ws('shared', ME, { [ME]: 'owner' })] }),
    );
    expect(validateDecisions(solo, [], ME)).toEqual({
      transfers: [],
      deleteWorkspaces: ['shared'],
    });
    // ...and a stale decision for it is plan-changed.
    expect(planChanged([transfer], solo)).not.toBeNull();
  });
});

describe('start validation helpers', () => {
  it('needs the typed word exactly', () => {
    expect(() => assertConfirmWord('DELETE')).not.toThrow();
    for (const word of ['delete', 'DELETE ', '', 'DELET']) {
      expect(() => assertConfirmWord(word)).toThrow(/confirmation/);
    }
  });

  it('accepts a sign-in of 9 minutes and refuses one of 11', () => {
    const at = (minutesAgo: number) => NOW / 1000 - minutesAgo * 60;
    expect(() => assertRecentSignIn(at(9), NOW)).not.toThrow();
    expect(() => assertRecentSignIn(at(10), NOW)).not.toThrow();
    expect(() => assertRecentSignIn(at(11), NOW)).toThrow();
    for (const bad of [undefined, null, 'x', Number.NaN]) {
      expect(() => assertRecentSignIn(bad, NOW)).toThrow();
    }
    try {
      assertRecentSignIn(at(11), NOW);
    } catch (error) {
      expect((error as { details: unknown }).details).toEqual({ reason: 'recent-sign-in' });
    }
  });

  it('the last site admin is the only admin, and only when the caller is one', () => {
    expect(isLastSiteAdmin(true, [ME], ME)).toBe(true);
    expect(isLastSiteAdmin(true, [ME, BLAKE], ME)).toBe(false);
    expect(isLastSiteAdmin(false, [BLAKE], ME)).toBe(false);
    expect(isLastSiteAdmin(true, [], ME)).toBe(true);
    expect(() => assertNotLastSiteAdmin(false)).not.toThrow();
    expect(() => assertNotLastSiteAdmin(true)).toThrow(/only site admin/);
  });
});

describe('lockAccount', () => {
  const ports = (log: string[], failAt?: string): AccountLockPorts => {
    const step = (name: string) => async () => {
      if (name === failAt) throw new Error('boom');
      log.push(name);
    };
    return {
      clearClaims: step('claims'),
      disable: step('disabled'),
      markBlocked: step('status'),
      revokeRefreshTokens: step('refresh-tokens'),
      revokeApiTokens: step('api-tokens'),
      revokeMcpGrants: step('mcp-grants'),
    };
  };

  it('runs claims, disabled, refresh tokens, API tokens, MCP grants in that order', async () => {
    const log: string[] = [];
    await lockAccount(ports(log), ME);
    expect(log).toEqual([...LOCK_ORDER]);
    expect(log).toEqual([
      'claims',
      'disabled',
      'status',
      'refresh-tokens',
      'api-tokens',
      'mcp-grants',
    ]);
  });

  it('stops at the first failure so the caller can repeat the whole lock', async () => {
    const log: string[] = [];
    await expect(lockAccount(ports(log, 'refresh-tokens'), ME)).rejects.toThrow('boom');
    expect(log).toEqual(['claims', 'disabled', 'status']);
  });
});

describe('pickFallbackOwner', () => {
  const joins = [
    { uid: BLAKE, joinedAtMs: 30 },
    { uid: CASEY, joinedAtMs: 20 },
    { uid: DREW, joinedAtMs: 10 },
  ];
  it('prefers the highest role, then the earliest join, then the smallest uid', () => {
    expect(
      pickFallbackOwner(
        { [ME]: 'owner', [CASEY]: 'member', [BLAKE]: 'admin', [DREW]: 'viewer' },
        joins,
        ME,
      ),
    ).toBe(BLAKE);
    expect(
      pickFallbackOwner({ [ME]: 'owner', [CASEY]: 'member', [BLAKE]: 'member' }, joins, ME),
    ).toBe(CASEY);
    expect(pickFallbackOwner({ [ME]: 'owner', [CASEY]: 'member', [BLAKE]: 'member' }, [], ME)).toBe(
      BLAKE,
    );
  });
  it('is null when nobody else is left', () => {
    expect(pickFallbackOwner({ [ME]: 'owner' }, joins, ME)).toBeNull();
  });
  it('skips excluded members and keeps the order for the rest', () => {
    const roles = { [ME]: 'owner', [CASEY]: 'member', [BLAKE]: 'admin', [DREW]: 'member' } as const;
    expect(pickFallbackOwner(roles, joins, ME, new Map([[BLAKE, 'leaving']]))).toBe(DREW);
    expect(
      pickFallbackOwner(
        roles,
        joins,
        ME,
        new Map([
          [BLAKE, 'leaving'],
          [DREW, 'leaving'],
        ]),
      ),
    ).toBe(CASEY);
    expect(
      pickFallbackOwner(
        roles,
        joins,
        ME,
        new Map([
          [BLAKE, 'leaving'],
          [DREW, 'leaving'],
          [CASEY, 'leaving'],
        ]),
      ),
    ).toBeNull();
  });
});

/** A transaction that buffers writes and records the order of reads and writes. */
function fakeTx(
  workspace: { ownerId: string; roles: Record<string, WorkspaceRole> } | null,
  joins: Array<{ uid: string; joinedAtMs: number }> = [],
  unavailable: Record<string, 'leaving' | 'unapproved'> = {},
) {
  const events: string[] = [];
  const tx: DeletionMembershipTx = {
    async getWorkspace() {
      events.push('read:workspace');
      return workspace
        ? {
            name: 'W',
            ownerId: workspace.ownerId,
            memberIds: Object.keys(workspace.roles),
            roles: workspace.roles,
          }
        : null;
    },
    async listMemberJoins() {
      events.push('read:joins');
      return joins;
    },
    async listUnavailableUids(uids) {
      events.push('read:unavailable');
      return new Map(uids.flatMap((u) => (unavailable[u] ? ([[u, unavailable[u]]] as const) : [])));
    },
    transferOwnership: (_ws, to, from) => void events.push(`write:transfer:${from}->${to}`),
    removeMember: (_ws, uid) => void events.push(`write:remove:${uid}`),
  };
  return { tx, events };
}

describe('transferAndLeaveInTransaction', () => {
  const roles: Record<string, WorkspaceRole> = {
    [ME]: 'owner',
    [BLAKE]: 'admin',
    [CASEY]: 'member',
  };

  it('transfers to the chosen member and removes the old owner in the same transaction', async () => {
    const { tx, events } = fakeTx({ ownerId: ME, roles });
    expect(await transferAndLeaveInTransaction(tx, 'ws', ME, CASEY)).toEqual({
      kind: 'transferred',
      newOwnerUid: CASEY,
      fallback: false,
    });
    expect(events).toEqual([
      'read:workspace',
      'read:joins',
      'read:unavailable',
      `write:transfer:${ME}->${CASEY}`,
      `write:remove:${ME}`,
    ]);
  });

  it('falls back when the chosen member left, or is the caller', async () => {
    for (const preferred of ['uidGone', ME]) {
      const { tx } = fakeTx({ ownerId: ME, roles });
      expect(await transferAndLeaveInTransaction(tx, 'ws', ME, preferred)).toEqual({
        kind: 'transferred',
        newOwnerUid: BLAKE,
        fallback: true,
      });
    }
  });

  it('falls back when the chosen member is leaving or not approved', async () => {
    const { tx, events } = fakeTx({ ownerId: ME, roles }, [], { [CASEY]: 'leaving' });
    expect(await transferAndLeaveInTransaction(tx, 'ws', ME, CASEY)).toEqual({
      kind: 'transferred',
      newOwnerUid: BLAKE,
      fallback: true,
    });
    expect(events).toContain(`write:transfer:${ME}->${BLAKE}`);
  });

  it('follows the fallback order past every unavailable member', async () => {
    const four: Record<string, WorkspaceRole> = {
      [ME]: 'owner',
      [BLAKE]: 'admin',
      [CASEY]: 'member',
      [DREW]: 'member',
    };
    const joins = [
      { uid: CASEY, joinedAtMs: 20 },
      { uid: DREW, joinedAtMs: 10 },
    ];
    const { tx } = fakeTx({ ownerId: ME, roles: four }, joins, {
      [BLAKE]: 'leaving',
      [CASEY]: 'unapproved',
    });
    expect(await transferAndLeaveInTransaction(tx, 'ws', ME, BLAKE)).toEqual({
      kind: 'transferred',
      newOwnerUid: DREW,
      fallback: true,
    });
  });

  it('says delete, writing nothing, when every other member is unavailable', async () => {
    const { tx, events } = fakeTx({ ownerId: ME, roles }, [], {
      [BLAKE]: 'leaving',
      [CASEY]: 'leaving',
    });
    expect(await transferAndLeaveInTransaction(tx, 'ws', ME, CASEY)).toEqual({ kind: 'delete' });
    expect(events.filter((e) => e.startsWith('write:'))).toEqual([]);
  });

  it('neither transfers nor deletes when a blocked or pending member remains', async () => {
    for (const reasons of [
      { [BLAKE]: 'unapproved', [CASEY]: 'unapproved' },
      { [BLAKE]: 'leaving', [CASEY]: 'unapproved' },
    ] as const) {
      const { tx, events } = fakeTx({ ownerId: ME, roles }, [], { ...reasons });
      expect(await transferAndLeaveInTransaction(tx, 'ws', ME, CASEY)).toEqual({
        kind: 'no-eligible-owner',
      });
      expect(events.filter((e) => e.startsWith('write:'))).toEqual([]);
    }
  });

  it('says delete when nobody else is left, writing nothing', async () => {
    const { tx, events } = fakeTx({ ownerId: ME, roles: { [ME]: 'owner' } });
    expect(await transferAndLeaveInTransaction(tx, 'ws', ME, BLAKE)).toEqual({ kind: 'delete' });
    expect(events.filter((e) => e.startsWith('write:'))).toEqual([]);
  });

  it('skips a workspace the person does not own (any more), writing nothing', async () => {
    for (const workspace of [
      null,
      {
        ownerId: BLAKE,
        roles: { [BLAKE]: 'owner', [ME]: 'admin' } as Record<string, WorkspaceRole>,
      },
    ]) {
      const { tx, events } = fakeTx(workspace);
      expect(await transferAndLeaveInTransaction(tx, 'ws', ME, BLAKE)).toEqual({ kind: 'skipped' });
      expect(events.filter((e) => e.startsWith('write:'))).toEqual([]);
    }
  });

  it('reads before it writes', async () => {
    const { tx, events } = fakeTx({ ownerId: ME, roles });
    await transferAndLeaveInTransaction(tx, 'ws', ME, BLAKE);
    const firstWrite = events.findIndex((e) => e.startsWith('write:'));
    expect(events.slice(firstWrite).every((e) => e.startsWith('write:'))).toBe(true);
  });
});

describe('leaveInTransaction', () => {
  it('removes a member, reports an absent one, and refuses an owner', async () => {
    const member = fakeTx({ ownerId: BLAKE, roles: { [BLAKE]: 'owner', [ME]: 'viewer' } });
    expect(await leaveInTransaction(member.tx, 'ws', ME)).toBe('removed');
    expect(member.events).toContain(`write:remove:${ME}`);
    const absent = fakeTx({ ownerId: BLAKE, roles: { [BLAKE]: 'owner' } });
    expect(await leaveInTransaction(absent.tx, 'ws', ME)).toBe('absent');
    const owner = fakeTx({ ownerId: ME, roles: { [ME]: 'owner' } });
    expect(await leaveInTransaction(owner.tx, 'ws', ME)).toBe('owner');
    expect(owner.events.filter((e) => e.startsWith('write:'))).toEqual([]);
    expect(await leaveInTransaction(fakeTx(null).tx, 'ws', ME)).toBe('absent');
  });
  it('asks the same ownership question as the seal: a damaged owner field is not left either', async () => {
    const damaged: Array<{ ownerId: string; roles: Record<string, WorkspaceRole> }> = [
      { ownerId: ME, roles: { [ME]: 'admin' } },
      { ownerId: BLAKE, roles: { [BLAKE]: 'owner', [ME]: 'owner' } },
    ];
    for (const ws of damaged) {
      const t = fakeTx(ws);
      expect(await leaveInTransaction(t.tx, 'ws', ME)).toBe('owner');
      expect(t.events.filter((e) => e.startsWith('write:'))).toEqual([]);
      expect(decideSeal({ ...ws, deletionJobId: null }, 'job', ME)).toBe('conflict');
    }
  });
});

describe('the seal gate', () => {
  const owned = { ownerId: ME, roles: { [ME]: 'owner' as const }, deletionJobId: null };
  it('seals only a workspace the person owns and nobody sealed', () => {
    expect(decideSeal(owned, 'job', ME)).toBe('seal');
    expect(decideSeal(null, 'job', ME)).toBe('missing');
    expect(decideSeal({ ...owned, ownerId: BLAKE, roles: { [ME]: 'admin' } }, 'job', ME)).toBe(
      'not-owner',
    );
    expect(decideSeal({ ...owned, ownerId: BLAKE, roles: {} }, 'job', ME)).toBe('not-owner');
    // Only one of the two fields says the person owns it: never sealed, reported instead.
    expect(decideSeal({ ...owned, ownerId: BLAKE }, 'job', ME)).toBe('conflict');
    expect(decideSeal({ ...owned, roles: { [ME]: 'admin' } }, 'job', ME)).toBe('conflict');
    expect(decideSeal({ ...owned, deletionJobId: 'job' }, 'job', ME)).toBe('already');
    expect(decideSeal({ ...owned, deletionJobId: 'other' }, 'job', ME)).toBe('foreign');
  });
  it('an already sealed workspace passes even though its roles are empty', () => {
    expect(decideSeal({ ownerId: ME, roles: {}, deletionJobId: 'job' }, 'job', ME)).toBe('already');
    expect(isSealedBy({ deletionJobId: 'job' }, 'job')).toBe(true);
    expect(isSealedBy({ deletionJobId: 'other' }, 'job')).toBe(false);
    expect(isSealedBy({ deletionJobId: null }, 'job')).toBe(false);
    expect(isSealedBy(null, 'job')).toBe(false);
  });
});

describe('planAccessCleanup', () => {
  const e = (
    kind: 'main' | 'private' | 'shareable',
    access: Record<string, 'owner' | 'editor' | 'viewer'>,
  ) => ({ kind, access, accessUids: Object.keys(access) });

  it('does nothing when the person is not listed', () => {
    expect(planAccessCleanup(e('private', { [BLAKE]: 'owner' }), ME)).toEqual({ action: 'none' });
  });

  it('deletes a private or shareable entity left without any explicit member', () => {
    expect(planAccessCleanup(e('private', { [ME]: 'owner' }), ME)).toEqual({ action: 'delete' });
    expect(planAccessCleanup(e('shareable', { [ME]: 'editor' }), ME)).toEqual({ action: 'delete' });
  });

  it('never deletes an entity that still has another explicit member', () => {
    for (const kind of ['private', 'shareable'] as const) {
      for (const role of ['owner', 'editor', 'viewer'] as const) {
        const plan = planAccessCleanup(e(kind, { [ME]: 'owner', [BLAKE]: role }), ME);
        expect(plan.action).toBe('update');
      }
    }
  });

  it('a main entity only loses the person, even when nobody is left', () => {
    expect(planAccessCleanup(e('main', { [ME]: 'owner' }), ME)).toEqual({
      action: 'update',
      access: {},
      accessUids: [],
      newOwner: null,
    });
  });

  it('keeps the owners that remain', () => {
    expect(
      planAccessCleanup(e('private', { [ME]: 'owner', [BLAKE]: 'owner', [CASEY]: 'viewer' }), ME),
    ).toEqual({
      action: 'update',
      access: { [BLAKE]: 'owner', [CASEY]: 'viewer' },
      accessUids: [BLAKE, CASEY],
      newOwner: null,
    });
  });

  it('gives an ownerless entity to the highest remaining role, then the smallest uid', () => {
    const plan = planAccessCleanup(
      e('private', { [ME]: 'owner', [CASEY]: 'viewer', [DREW]: 'editor', [BLAKE]: 'editor' }),
      ME,
    );
    expect(plan).toMatchObject({ action: 'update', newOwner: BLAKE });
    expect(plan.action === 'update' && plan.access).toEqual({
      [CASEY]: 'viewer',
      [DREW]: 'editor',
      [BLAKE]: 'owner',
    });
    const viewers = planAccessCleanup(
      e('shareable', { [ME]: 'owner', [DREW]: 'viewer', [CASEY]: 'viewer' }),
      ME,
    );
    expect(viewers).toMatchObject({ newOwner: CASEY });
  });

  it('heals an accessUids list that disagrees with access', () => {
    const plan = planAccessCleanup(
      { kind: 'private', access: { [BLAKE]: 'owner' }, accessUids: [ME, BLAKE] },
      ME,
    );
    expect(plan).toEqual({
      action: 'update',
      access: { [BLAKE]: 'owner' },
      accessUids: [BLAKE],
      newOwner: null,
    });
  });
});
