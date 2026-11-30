import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type { Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type * as AdminModule from '../../../functions/src/lib/admin';
import type * as AdminDeletionModule from '../../../functions/src/lib/admin-deletion';
import type * as RequestStoreModule from '../../../functions/src/lib/admin-deletion-requests';
import type * as ActorModule from '../../../functions/src/lib/actor';
import type * as FakeModule from '../../../functions/src/lib/deletion-fake-store';
import type * as FixtureModule from '../../../functions/src/lib/deletion-fixture';
import type * as JobsModule from '../../../functions/src/lib/deletion-jobs';
import type * as RequestsModule from '../../../functions/src/lib/deletion-requests';
import type * as SafetyNetModule from '../../../functions/src/lib/deletion-safety-net';
import { createTestEnv } from './helpers';

/**
 * The `deleteAccount` and `deleteWorkspace` callables' Admin SDK adapter against the Firestore
 * emulator (GDPR-2 PR 5): the logic from `deletion-requests.ts` over `adminDeletionRequestStore`, then
 * the real worker (`runDeletionSlice` on `adminDeletionStore`) drives the job the callable created
 * until it is gone. Auth is not part of it (no Auth emulator): the lock and the Auth user delete are
 * recorded stubs. Runs through `pnpm test:rules`.
 */

let env: RulesTestEnvironment;
let admin: typeof AdminModule;
let adminDeletion: typeof AdminDeletionModule;
let requestStoreModule: typeof RequestStoreModule;
let requests: typeof RequestsModule;
let fakeModule: typeof FakeModule;
let fixture: typeof FixtureModule;
let jobs: typeof JobsModule;
let safetyNet: typeof SafetyNetModule;
let firestore: Firestore;

beforeAll(async () => {
  process.env.GCLOUD_PROJECT = 'demo-atrium-rules';
  process.env.FIREBASE_CONFIG = JSON.stringify({
    projectId: 'demo-atrium-rules',
    storageBucket: 'demo-atrium-rules.appspot.com',
  });
  env = await createTestEnv();
  admin = await import('../../../functions/src/lib/admin');
  adminDeletion = await import('../../../functions/src/lib/admin-deletion');
  requestStoreModule = await import('../../../functions/src/lib/admin-deletion-requests');
  requests = await import('../../../functions/src/lib/deletion-requests');
  fakeModule = await import('../../../functions/src/lib/deletion-fake-store');
  fixture = await import('../../../functions/src/lib/deletion-fixture');
  jobs = await import('../../../functions/src/lib/deletion-jobs');
  safetyNet = await import('../../../functions/src/lib/deletion-safety-net');
  firestore = admin.db();
});

beforeEach(async () => {
  await env.clearFirestore();
  const fake = fixture.seedWorld(new fakeModule.FakeDeletionStore());
  for (const [path, data] of fake.db.docs) await firestore.doc(path).set(data);
});

afterAll(async () => {
  await env?.cleanup();
});

const clock = { now: Date.now() };
const stamp = (): number => clock.now;

const actor = (uid: string, authAgeSeconds = 60): ActorModule.CallerActor => ({
  uid,
  email: uid === fixture.A ? fixture.A_EMAIL : null,
  emailVerified: true,
  displayName: null,
  photoURL: null,
  accountStatus: 'approved',
  claims: { acct: 'approved', auth_time: stamp() / 1000 - authAgeSeconds },
});

function setup(listAdminUids: () => Promise<string[]> = async () => []) {
  const calls: string[] = [];
  const store = {
    ...requestStoreModule.adminDeletionRequestStore(firestore),
    lock: {
      clearClaims: async () => void calls.push('claims'),
      disable: async () => void calls.push('disabled'),
      markBlocked: async () => void calls.push('status'),
      revokeRefreshTokens: async () => void calls.push('refresh-tokens'),
      revokeApiTokens: async () => void calls.push('api-tokens'),
      revokeMcpGrants: async () => void calls.push('mcp-grants'),
    },
    listAdminUids,
  };
  const deps: RequestsModule.DeletionRequestDeps = {
    store,
    enabled: () => true,
    now: stamp,
    log: () => undefined,
  };
  return { calls, deps };
}

/** Drives the real worker until the job document is gone, jumping the clock over the sweep wait. */
async function driveToEnd(jobId: string, calls: string[]): Promise<void> {
  const store = {
    ...adminDeletion.adminDeletionStore(firestore),
    lock: {
      clearClaims: async () => void calls.push('claims'),
      disable: async () => void calls.push('disabled'),
      markBlocked: async () => void calls.push('status'),
      revokeRefreshTokens: async () => void calls.push('refresh-tokens'),
      revokeApiTokens: async () => void calls.push('api-tokens'),
      revokeMcpGrants: async () => void calls.push('mcp-grants'),
    },
    deleteAuthUser: async () => void calls.push('auth-user-deleted'),
    listAdminUids: async () => [],
  };
  const deps = { store, now: stamp, logger: { info() {}, error() {} } };
  const ref = firestore.doc(`deletionJobs/${jobId}`);
  for (let slices = 0; slices < 3000; slices += 1) {
    const snap = await ref.get();
    if (!snap.exists) return;
    expect(snap.get('status')).not.toBe('failed');
    if (snap.get('status') === 'sweep-pending') {
      const notBefore: unknown = snap.get('notBefore');
      if (notBefore instanceof Timestamp) clock.now = Math.max(clock.now, notBefore.toMillis() + 1);
      await safetyNet.runDeletionSafetyNet(
        adminDeletion.adminSafetyNetStore(firestore),
        clock.now,
        { info() {}, error() {} },
      );
      continue;
    }
    await jobs.runDeletionSlice(deps, jobId);
  }
  throw new Error('the job did not finish');
}

const exists = async (path: string) => (await firestore.doc(path).get()).exists;

describe('deleteAccount on the Admin SDK adapter', () => {
  it('plan reads the caller own workspaces and the members to choose from', async () => {
    const { deps } = setup();
    const plan = await requests.deleteAccount(deps, actor(fixture.A), { action: 'plan' });
    if (!('ownedShared' in plan)) throw new Error('expected a plan');
    expect(plan.ownedShared.map((w) => w.workspaceId).sort()).toEqual(
      [fixture.WS_DEL, fixture.WS_SHARED].sort(),
    );
    const shared = plan.ownedShared.find((w) => w.workspaceId === fixture.WS_SHARED);
    expect(shared?.otherMembers.map((m) => m.uid).sort()).toEqual([fixture.B, fixture.C].sort());
    expect(plan.ownedSolo.map((w) => w.workspaceId)).toEqual([fixture.WS_SOLO]);
    expect(plan.memberOfCount).toBe(1);
    // The plan limit is written on the caller's user document, not anyone else's.
    expect(
      (await firestore.doc(`users/${fixture.A}`).get()).get('lastDeletionPlanAt'),
    ).toBeDefined();
    expect(
      (await firestore.doc(`users/${fixture.B}`).get()).get('lastDeletionPlanAt'),
    ).toBeUndefined();
  });

  it('start creates a valid job, locks, and the worker then finishes it', async () => {
    const { deps, calls } = setup();
    const result = await requests.deleteAccount(deps, actor(fixture.A), {
      action: 'start',
      confirm: 'DELETE',
      decisions: [
        { workspaceId: fixture.WS_SHARED, action: 'transfer', newOwnerUid: fixture.B },
        { workspaceId: fixture.WS_DEL, action: 'delete' },
      ],
    });
    expect(result).toEqual({ status: 'started' });
    expect(calls).toEqual([
      'claims',
      'disabled',
      'status',
      'refresh-tokens',
      'api-tokens',
      'mcp-grants',
    ]);

    const job = (await firestore.doc(`deletionJobs/${fixture.ACCOUNT_JOB}`).get()).data();
    expect(job).toMatchObject({
      kind: 'account',
      uid: fixture.A,
      email: fixture.A_EMAIL,
      transfers: [{ workspaceId: fixture.WS_SHARED, newOwnerUid: fixture.B }],
      deleteWorkspaces: [fixture.WS_DEL, fixture.WS_SOLO],
      status: 'running',
      phase: 'inbox',
      runs: 1,
    });
    expect(job?.lockedAt).toBeInstanceOf(Timestamp);
    // Exactly the fields of `deletionJobSchema`, nothing personal beyond the normalized email.
    expect(Object.keys(job ?? {}).sort()).toEqual(
      [
        'auditId',
        'counts',
        'createdAt',
        'deleteWorkspaces',
        'email',
        'errors',
        'kind',
        'lastError',
        'lockedAt',
        'notBefore',
        'phase',
        'runs',
        'status',
        'sub',
        'transfers',
        'uid',
        'updatedAt',
        'workspaceId',
      ].sort(),
    );

    // A duplicate start changes nothing about the job.
    clock.now += requests.DELETION_CALL_MIN_INTERVAL_MS;
    await requests.deleteAccount(deps, actor(fixture.A), {
      action: 'start',
      confirm: 'DELETE',
      decisions: [],
    });
    const again = (await firestore.doc(`deletionJobs/${fixture.ACCOUNT_JOB}`).get()).data();
    expect(again?.runs).toBe(1);
    expect(again?.transfers).toEqual(job?.transfers);

    await driveToEnd(fixture.ACCOUNT_JOB, calls);
    expect(calls.at(-1)).toBe('auth-user-deleted');
    expect(await exists(`users/${fixture.A}`)).toBe(false);
    expect(await exists(`workspaces/${fixture.WS_DEL}`)).toBe(false);
    expect(await exists(`workspaces/${fixture.WS_SOLO}`)).toBe(false);
    const shared = (await firestore.doc(`workspaces/${fixture.WS_SHARED}`).get()).data();
    expect(shared?.ownerId).toBe(fixture.B);
    expect(shared?.roles).toEqual(expect.objectContaining({ [fixture.B]: 'owner' }));
    expect(shared?.memberIds).not.toContain(fixture.A);
  });

  it('refusals before the write leave the database untouched, even the rate-limit field', async () => {
    const { deps, calls } = setup();
    await expect(
      requests.deleteAccount(deps, actor(fixture.A, 3600), {
        action: 'start',
        confirm: 'DELETE',
        decisions: [],
      }),
    ).rejects.toMatchObject({ details: { reason: 'recent-sign-in' } });
    clock.now += requests.DELETION_CALL_MIN_INTERVAL_MS;
    await expect(
      requests.deleteAccount(deps, actor(fixture.A), {
        action: 'start',
        confirm: 'DELETE',
        decisions: [
          { workspaceId: fixture.WS_SHARED, action: 'transfer', newOwnerUid: 'uidStranger' },
          { workspaceId: fixture.WS_DEL, action: 'delete' },
        ],
      }),
    ).rejects.toMatchObject({ details: { reason: 'plan-changed' } });
    expect(calls).toEqual([]);
    expect(await exists(`deletionJobs/${fixture.ACCOUNT_JOB}`)).toBe(false);
    const user = (await firestore.doc(`users/${fixture.A}`).get()).data();
    expect(user?.lastDeletionCallAt).toBeUndefined();
    expect(user?.lastDeletionPlanAt).toBeUndefined();
  });

  it('a blocked member stays in the shared workspace but is not offered; a member who is deleting drops out', async () => {
    const { deps } = setup();
    await firestore.doc(`users/${fixture.B}`).set({ accountStatus: 'blocked' }, { merge: true });
    await firestore.doc(`deletionJobs/account-${fixture.C}`).set({ uid: fixture.C });
    const plan = await requests.deleteAccount(deps, actor(fixture.A), { action: 'plan' });
    if (!('ownedShared' in plan)) throw new Error('expected a plan');
    // B is blocked: the workspace stays shared, B is not a candidate. C is deleting: not in the plan.
    const shared = plan.ownedShared.find((w) => w.workspaceId === fixture.WS_SHARED);
    expect(shared).toBeDefined();
    expect(shared?.otherMembers).toEqual([]);
    // Giving it to the blocked member is refused; deleting it is allowed.
    clock.now += requests.DELETION_CALL_MIN_INTERVAL_MS;
    await expect(
      requests.deleteAccount(deps, actor(fixture.A), {
        action: 'start',
        confirm: 'DELETE',
        decisions: [
          { workspaceId: fixture.WS_SHARED, action: 'transfer', newOwnerUid: fixture.B },
          { workspaceId: fixture.WS_DEL, action: 'delete' },
        ],
      }),
    ).rejects.toMatchObject({ details: { reason: 'plan-changed' } });
  });

  it('fails closed when the admin directory cannot be read', async () => {
    const { deps, calls } = setup(async () => {
      throw new Error('directory down');
    });
    await expect(
      requests.deleteAccount(deps, actor(fixture.A), {
        action: 'start',
        confirm: 'DELETE',
        decisions: [
          { workspaceId: fixture.WS_SHARED, action: 'transfer', newOwnerUid: fixture.B },
          { workspaceId: fixture.WS_DEL, action: 'delete' },
        ],
      }),
    ).rejects.toThrow('directory down');
    expect(calls).toEqual([]);
    expect(await exists(`deletionJobs/${fixture.ACCOUNT_JOB}`)).toBe(false);
  });
});

describe('deleteWorkspace on the Admin SDK adapter', () => {
  it('seals in one transaction with the job, revokes invites, and the worker finishes it', async () => {
    const { deps, calls } = setup();
    const input = { workspaceId: fixture.WS_DEL, confirmName: 'delete ME' };
    await expect(requests.deleteWorkspace(deps, actor(fixture.A), input)).resolves.toEqual({
      status: 'started',
    });
    const ws = (await firestore.doc(`workspaces/${fixture.WS_DEL}`).get()).data();
    expect(ws).toMatchObject({
      memberIds: [],
      roles: {},
      deletionJobId: `workspace-${fixture.WS_DEL}`,
    });
    expect(ws?.deletingAt).toBeInstanceOf(Timestamp);
    expect(
      (await firestore.doc(`workspaces/${fixture.WS_DEL}/invites/iDel`).get()).get('status'),
    ).toBe('revoked');
    const job = (await firestore.doc(`deletionJobs/workspace-${fixture.WS_DEL}`).get()).data();
    expect(job).toMatchObject({
      kind: 'workspace',
      uid: fixture.A,
      workspaceId: fixture.WS_DEL,
      phase: 'boards',
      status: 'running',
    });

    // The owner's retry is idempotent; nobody else gets in.
    clock.now += requests.DELETION_CALL_MIN_INTERVAL_MS;
    await expect(requests.deleteWorkspace(deps, actor(fixture.A), input)).resolves.toEqual({
      status: 'started',
    });
    await expect(requests.deleteWorkspace(deps, actor(fixture.B), input)).rejects.toMatchObject({
      details: { reason: 'not-owner' },
    });

    await driveToEnd(`workspace-${fixture.WS_DEL}`, calls);
    expect(await exists(`workspaces/${fixture.WS_DEL}`)).toBe(false);
    expect(await exists('boards/bDel')).toBe(false);
    expect(await exists('boards/bDelTrash')).toBe(false);
    expect(await exists('dashboards/dDel')).toBe(false);
    // Other workspaces are untouched, and the callable never touches Auth.
    expect(await exists(`workspaces/${fixture.WS_SHARED}`)).toBe(true);
    expect(await exists(`users/${fixture.A}`)).toBe(true);
    expect(calls).toEqual([]);
  });

  it('a leftover job that did not seal the workspace is a failed-precondition, not a crash', async () => {
    const { deps } = setup();
    await firestore.doc(`deletionJobs/workspace-${fixture.WS_DEL}`).set({ uid: 'someoneElse' });
    await expect(
      requests.deleteWorkspace(deps, actor(fixture.A), {
        workspaceId: fixture.WS_DEL,
        confirmName: 'Delete me',
      }),
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    const ws = (await firestore.doc(`workspaces/${fixture.WS_DEL}`).get()).data();
    expect(ws?.memberIds).toHaveLength(2);
  });

  it('a locked caller (job exists, status blocked) cannot delete a workspace with an old token', async () => {
    const { deps } = setup();
    await requests.deleteAccount(deps, actor(fixture.A), {
      action: 'start',
      confirm: 'DELETE',
      decisions: [
        { workspaceId: fixture.WS_SHARED, action: 'transfer', newOwnerUid: fixture.B },
        { workspaceId: fixture.WS_DEL, action: 'delete' },
      ],
    });
    clock.now += requests.DELETION_CALL_MIN_INTERVAL_MS;
    await expect(
      requests.deleteWorkspace(deps, actor(fixture.A), {
        workspaceId: fixture.WS_SHARED,
        confirmName: 'Shared',
      }),
    ).rejects.toMatchObject({ details: { reason: 'account-deleting' } });
  });

  it('a non-owner, a wrong name and a missing workspace change nothing', async () => {
    const { deps } = setup();
    await expect(
      requests.deleteWorkspace(deps, actor(fixture.C), {
        workspaceId: fixture.WS_SHARED,
        confirmName: 'anything',
      }),
    ).rejects.toMatchObject({ details: { reason: 'not-owner' } });
    clock.now += requests.DELETION_CALL_MIN_INTERVAL_MS;
    await expect(
      requests.deleteWorkspace(deps, actor(fixture.A), {
        workspaceId: fixture.WS_DEL,
        confirmName: 'wrong',
      }),
    ).rejects.toMatchObject({ details: { reason: 'confirm-mismatch' } });
    clock.now += requests.DELETION_CALL_MIN_INTERVAL_MS;
    await expect(
      requests.deleteWorkspace(deps, actor(fixture.A), { workspaceId: 'nope', confirmName: 'x' }),
    ).rejects.toMatchObject({ code: 'not-found' });
    const ws = (await firestore.doc(`workspaces/${fixture.WS_DEL}`).get()).data();
    expect(ws?.memberIds).toHaveLength(2);
    expect(await exists(`deletionJobs/workspace-${fixture.WS_DEL}`)).toBe(false);
  });
});
