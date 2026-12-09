import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type { DocumentData, DocumentReference, Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type * as AdminModule from '../../../functions/src/lib/admin';
import type * as AdminDeletionModule from '../../../functions/src/lib/admin-deletion';
import type * as FakeModule from '../../../functions/src/lib/deletion-fake-store';
import type * as FixtureModule from '../../../functions/src/lib/deletion-fixture';
import type * as JobsModule from '../../../functions/src/lib/deletion-jobs';
import type * as SafetyNetModule from '../../../functions/src/lib/deletion-safety-net';
import { createTestEnv } from './helpers';

/**
 * The deletion engine's Admin SDK adapter against the Firestore and Storage emulators (GDPR-2 PR 4).
 * A differential test: the same world is deleted twice, once through the in-memory store the unit
 * tests use and once through `adminDeletionStore` on the emulator, and the two end states must be
 * equal. It also checks the writes the unit tests cannot see: the scrubs leave `updatedAt` alone, the
 * seal is written first, a duplicate slice is dropped by the `runs` check, and the Storage prefix
 * goes before a board's documents. Auth is not part of it (no Auth emulator): the lock and the Auth
 * user delete are stubbed. The callables that start a job arrive in the next PR. Runs through
 * `pnpm test:rules`.
 */

let env: RulesTestEnvironment;
let admin: typeof AdminModule;
let adminDeletion: typeof AdminDeletionModule;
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
  fakeModule = await import('../../../functions/src/lib/deletion-fake-store');
  fixture = await import('../../../functions/src/lib/deletion-fixture');
  jobs = await import('../../../functions/src/lib/deletion-jobs');
  safetyNet = await import('../../../functions/src/lib/deletion-safety-net');
  firestore = admin.db();
});

beforeEach(async () => {
  await env.clearFirestore();
});

afterAll(async () => {
  await env?.cleanup();
});

/** Every document in the database, by path, with Timestamps as milliseconds. */
async function dump(parent?: DocumentReference, out: Record<string, DocumentData> = {}) {
  const collections = parent ? await parent.listCollections() : await firestore.listCollections();
  for (const collection of collections) {
    for (const ref of await collection.listDocuments()) {
      const snap = await ref.get();
      if (snap.exists) out[ref.path] = normalize(snap.data() ?? {}) as DocumentData;
      await dump(ref, out);
    }
  }
  return out;
}

function normalize(value: unknown): unknown {
  if (value instanceof Timestamp) return value.toMillis();
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalize(v)]));
  }
  return value;
}

/** What differs legitimately: server timestamps the real adapter writes, the audit row's size. */
function comparable(snapshot: Record<string, DocumentData>): Record<string, DocumentData> {
  const out: Record<string, DocumentData> = {};
  for (const [path, data] of Object.entries(snapshot)) {
    if (path.startsWith('system/deletionAudit/')) {
      out['system/deletionAudit/entries/*'] = { kind: data.kind };
    } else if (path.startsWith('workspaces/')) {
      const { updatedAt: _updatedAt, ...rest } = data;
      out[path] = rest;
    } else {
      out[path] = data;
    }
  }
  return out;
}

describe('the deletion engine on the Admin SDK adapter', () => {
  it('ends in the same state as the in-memory store, and writes only what the spec lists', async () => {
    // The reference run.
    const fake = fixture.seedWorld(new fakeModule.FakeDeletionStore());
    fixture.accountJob(fake);
    const seeded = new Map(structuredClone([...fake.db.docs]));
    const reference = await fixture.drive(fake, fixture.ACCOUNT_JOB, fixture.depsFor(fake));
    expect(reference.outcome).toBe('gone');

    // The same world in the emulator.
    for (const [path, data] of seeded) await firestore.doc(path).set(data);

    const clock = { now: fake.nowMs - 1 };
    clock.now = Number(
      (seeded.get(`deletionJobs/${fixture.ACCOUNT_JOB}`) as DocumentData).createdAt,
    );
    const locked: string[] = [];
    const store = {
      ...adminDeletion.adminDeletionStore(firestore),
      lock: {
        clearClaims: async () => void locked.push('claims'),
        disable: async () => void locked.push('disabled'),
        markBlocked: async () => void locked.push('status'),
        revokeRefreshTokens: async () => void locked.push('refresh-tokens'),
        revokeApiTokens: async () => void locked.push('api-tokens'),
        revokeMcpGrants: async () => void locked.push('mcp-grants'),
      },
      deleteAuthUser: async () => void locked.push('auth-user-deleted'),
      listAdminUids: async () => [],
    };
    const deps = { store, now: () => clock.now, logger: { info() {}, error() {} } };
    const jobRef = firestore.doc(`deletionJobs/${fixture.ACCOUNT_JOB}`);
    let slices = 0;
    for (; slices < 3000; slices += 1) {
      const snap = await jobRef.get();
      if (!snap.exists) break;
      const status = snap.get('status');
      expect(status).not.toBe('failed');
      if (status === 'sweep-pending') {
        // The auth user is never deleted before the wait is over.
        expect(locked).not.toContain('auth-user-deleted');
        clock.now = Number(normalize(snap.get('notBefore'))) + 1;
        await safetyNet.runDeletionSafetyNet(
          adminDeletion.adminSafetyNetStore(firestore),
          clock.now,
          {
            info() {},
            error() {},
          },
        );
        continue;
      }
      await jobs.runDeletionSlice(deps, fixture.ACCOUNT_JOB);
    }
    expect((await jobRef.get()).data(), `after ${slices} slices`).toBeUndefined();
    expect(locked).toEqual(['auth-user-deleted']);

    const real = await dump();
    expect(comparable(real)).toEqual(comparable(fake.db.snapshot()));

    // The scrubs wrote the listed fields and nothing else.
    expect(real['boards/bOtherMain/items/i1/updates/u1']).toEqual({
      authorId: fixture.A,
      authorName: 'Deleted user',
      authorPhotoUrl: null,
      content: 'hello <b>world</b>',
      updatedAt: 111,
      createdAt: 100,
      likes: [fixture.B],
    });
    expect(real[`users/${fixture.B}/notifications/nB2`]).toMatchObject({
      actorName: 'Deleted user',
      actorPhotoURL: null,
      readAt: 5,
    });
    expect(real['boards/bOtherMain/activity/a2']?.data).toEqual({
      targetUid: fixture.A,
      targetName: 'Deleted user',
    });
    // The audit row is one document with a random id and no personal data.
    const audit = Object.entries(real).filter(([p]) => p.startsWith('system/deletionAudit/'));
    expect(audit).toHaveLength(1);
    expect(Object.keys(audit[0]?.[1] ?? {}).sort()).toEqual([
      'counts',
      'finishedAt',
      'kind',
      'startedAt',
    ]);
    expect(JSON.stringify(audit)).not.toContain(fixture.A);
  });

  it("deleteUserTree deletes every version of the person's picture and nobody else's (PROFILE-1)", async () => {
    const { getStorage } = await import('firebase-admin/storage');
    const bucket = getStorage().bucket();
    const png = Buffer.from('x');
    const names = ['avatars/gone_1/100.webp', 'avatars/gone_1/200.webp', 'avatars/keep_2/100.webp'];
    for (const name of names) await bucket.file(name).save(png, { resumable: false });
    await adminDeletion.adminDeletionStore(firestore).deleteUserTree('gone_1');
    const [files] = await bucket.getFiles({ prefix: 'avatars/' });
    expect(files.map((f) => f.name)).toEqual(['avatars/keep_2/100.webp']);
    await bucket.file('avatars/keep_2/100.webp').delete({ ignoreNotFound: true });
  });

  it('seals first, and the runs check drops a duplicate slice', async () => {
    const fake = fixture.seedWorld(new fakeModule.FakeDeletionStore());
    fixture.accountJob(fake, { phase: 'workspaces', deleteWorkspaces: [fixture.WS_DEL] });
    for (const [path, data] of fake.db.docs) await firestore.doc(path).set(data);
    const store = adminDeletion.adminDeletionStore(firestore);
    // One operation per slice: the seal is written and the workspace is still there.
    const deps = {
      store,
      now: () => Date.now(),
      logger: { info() {}, error() {} },
      maxSliceOps: 1,
    };

    // Two slices on the same job state: one writes, the other is dropped.
    const results = await Promise.all([
      jobs.runDeletionSlice(deps, fixture.ACCOUNT_JOB),
      jobs.runDeletionSlice(deps, fixture.ACCOUNT_JOB),
    ]);
    expect([...results].sort()).toEqual(['dropped', 'progressed']);
    const job = (await firestore.doc(`deletionJobs/${fixture.ACCOUNT_JOB}`).get()).data();
    expect(job?.runs).toBe(1);

    // The workspace is sealed by this job (and still there): no members, no roles.
    const ws = (await firestore.doc(`workspaces/${fixture.WS_DEL}`).get()).data();
    expect(ws).toMatchObject({ memberIds: [], roles: {}, deletionJobId: fixture.ACCOUNT_JOB });
    expect(ws?.deletingAt).toBeInstanceOf(Timestamp);
  });

  it('refuses to seal a workspace the person does not own', async () => {
    const fake = fixture.seedWorld(new fakeModule.FakeDeletionStore());
    for (const [path, data] of fake.db.docs) await firestore.doc(path).set(data);
    const store = adminDeletion.adminDeletionStore(firestore);
    expect(await store.sealWorkspace(fixture.WS_OTHER, 'account-x', fixture.A)).toBe('not-owner');
    expect(await store.sealWorkspace('nope', 'account-x', fixture.A)).toBe('missing');
    expect(await store.sealWorkspace(fixture.WS_DEL, 'account-x', fixture.A)).toBe('seal');
    expect(await store.sealWorkspace(fixture.WS_DEL, 'account-x', fixture.A)).toBe('already');
    expect(await store.sealWorkspace(fixture.WS_DEL, 'account-y', fixture.A)).toBe('foreign');
    const other = (await firestore.doc(`workspaces/${fixture.WS_OTHER}`).get()).data();
    expect(other?.memberIds).toHaveLength(3);
    expect(other?.deletionJobId).toBeUndefined();
  });

  it('reads which members can not inherit: not approved, or deleting their own account', async () => {
    const fake = fixture.seedWorld(new fakeModule.FakeDeletionStore());
    fake.db.set(`users/${fixture.B}`, { accountStatus: 'blocked' });
    fake.db.set(`deletionJobs/account-${fixture.C}`, { status: 'running' });
    for (const [path, data] of fake.db.docs) await firestore.doc(path).set(data);
    const store = adminDeletion.adminDeletionStore(firestore);
    const unavailable = await store.transaction((tx) =>
      tx.listUnavailableUids([fixture.B, fixture.C, 'uidNoUserDoc']),
    );
    expect(Object.fromEntries(unavailable)).toEqual({
      [fixture.B]: 'unapproved',
      [fixture.C]: 'leaving',
    });
    // The same read through the in-memory store, so the two adapters stay equal.
    const fromFake = await fake.transaction((tx) =>
      tx.listUnavailableUids([fixture.B, fixture.C, 'uidNoUserDoc']),
    );
    expect(Object.fromEntries(fromFake)).toEqual(Object.fromEntries(unavailable));
  });

  it('pages through collection-group and collection queries with a path cursor', async () => {
    const store = adminDeletion.adminDeletionStore(firestore);
    for (const board of ['b1', 'b2', 'b3']) {
      for (const item of ['i1', 'i2']) {
        await firestore
          .doc(`boards/${board}/items/${item}/updates/u1`)
          .set({ authorId: fixture.A, content: 'x' });
      }
    }
    await firestore.doc('boards/b1/items/i1/updates/u2').set({ authorId: fixture.B });
    await firestore.doc('mcpTokens/t1').set({ uid: fixture.A });
    await firestore.doc('mcpTokens/t2').set({ uid: fixture.A });
    await firestore.doc('mcpTokens/t3').set({ uid: fixture.B });
    const spec = {
      scope: 'group' as const,
      name: 'updates',
      field: 'authorId',
      op: '==' as const,
      value: fixture.A,
    };
    const seen: string[] = [];
    let after: string | null = null;
    for (let i = 0; i < 10; i += 1) {
      const page: string[] = await store.queryPaths(spec, after, 2);
      seen.push(...page);
      if (page.length < 2) break;
      after = page[page.length - 1] ?? null;
    }
    expect(seen).toEqual([
      'boards/b1/items/i1/updates/u1',
      'boards/b1/items/i2/updates/u1',
      'boards/b2/items/i1/updates/u1',
      'boards/b2/items/i2/updates/u1',
      'boards/b3/items/i1/updates/u1',
      'boards/b3/items/i2/updates/u1',
    ]);
    const tokens = {
      scope: 'collection' as const,
      name: 'mcpTokens',
      field: 'uid',
      op: '==' as const,
      value: fixture.A,
    };
    expect(await store.queryPaths(tokens, 'mcpTokens/t1', 5)).toEqual(['mcpTokens/t2']);
    // Array-contains on a collection group.
    await firestore.doc('boards/b1/items/i1/updates/u1').update({ likes: [fixture.A, fixture.B] });
    const likes = {
      scope: 'group' as const,
      name: 'updates',
      field: 'likes',
      op: 'array-contains' as const,
      value: fixture.B,
    };
    expect(await store.queryPaths(likes, null, 5)).toEqual(['boards/b1/items/i1/updates/u1']);
    // Nested field.
    await firestore.doc('boards/b1/activity/a1').set({ data: { targetUid: fixture.A } });
    const nested = {
      scope: 'group' as const,
      name: 'activity',
      field: 'data.targetUid',
      op: '==' as const,
      value: fixture.A,
    };
    expect(await store.queryPaths(nested, null, 5)).toEqual(['boards/b1/activity/a1']);
    // Team strip and membership listing with an id cursor.
    for (const id of ['w1', 'w2', 'w3']) {
      await firestore.doc(`workspaces/${id}`).set({
        ownerId: fixture.B,
        memberIds: [fixture.A, fixture.B],
        roles: { [fixture.A]: 'member', [fixture.B]: 'owner' },
      });
    }
    const first = await store.listMemberships(fixture.A, null, 2);
    expect(first.map((m) => m.workspaceId)).toEqual(['w1', 'w2']);
    expect((await store.listMemberships(fixture.A, 'w2', 2)).map((m) => m.workspaceId)).toEqual([
      'w3',
    ]);
    await store.recordBoard('job1', 'bA');
    await store.recordBoard('job1', 'bB');
    await store.recordBoard('job1', 'bA');
    expect(await store.listRecordedBoards('job1', 'bA', 5)).toEqual(['bB']);
  });
});
