import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type { Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type * as AdminModule from '../../../functions/src/lib/admin';
import type * as AdapterModule from '../../../functions/src/lib/admin-workspace-archive';
import type * as ArchiveModule from '../../../functions/src/lib/workspace-archive';
import { createTestEnv } from './helpers';

/**
 * `setWorkspaceArchived` and the archive guard through their Admin SDK adapters against the Firestore
 * emulator (WS-archive-1): the real transaction writes, the real reads, the real rate-limit slot.
 * Runs through `pnpm test:rules`.
 */

let env: RulesTestEnvironment;
let admin: typeof AdminModule;
let adapter: typeof AdapterModule;
let archive: typeof ArchiveModule;
let firestore: Firestore;

beforeAll(async () => {
  process.env.GCLOUD_PROJECT = 'demo-atrium-rules';
  process.env.FIREBASE_CONFIG = JSON.stringify({
    projectId: 'demo-atrium-rules',
    storageBucket: 'demo-atrium-rules.appspot.com',
  });
  env = await createTestEnv();
  admin = await import('../../../functions/src/lib/admin');
  adapter = await import('../../../functions/src/lib/admin-workspace-archive');
  archive = await import('../../../functions/src/lib/workspace-archive');
  firestore = admin.db();
});

afterAll(async () => {
  await env?.cleanup();
});

const OWNER = 'uidOwner';
const MEMBER = 'uidMember';
const clock = { now: Date.now() };

beforeEach(async () => {
  await env.clearFirestore();
  await firestore.doc('users/uidOwner').set({ displayName: 'Avery Quinn' });
  await firestore.doc('workspaces/w1').set({
    name: 'Home',
    ownerId: OWNER,
    roles: { [OWNER]: 'owner', [MEMBER]: 'member' },
    memberIds: [OWNER, MEMBER],
  });
  await firestore.doc('boards/b1').set({ workspaceId: 'w1', name: 'Chores' });
  await firestore.doc('docs/d1').set({ workspaceId: 'w1', name: 'Plans' });
  await firestore.doc('dashboards/x1').set({ workspaceId: 'w1', name: 'Overview' });
  clock.now += 10_000;
});

const run = (uid: string, archived: boolean) =>
  archive.setWorkspaceArchived(
    { store: adapter.adminWorkspaceArchiveStore(firestore), now: () => clock.now, log: () => {} },
    uid,
    { workspaceId: 'w1', archived },
  );

const reader = () => adapter.adminWorkspaceArchiveReader(firestore);

describe('setWorkspaceArchived against the emulator', () => {
  it('archives with a server timestamp and the caller, then restores both to null', async () => {
    await run(OWNER, true);
    const archived = (await firestore.doc('workspaces/w1').get()).data()!;
    expect(archived.archivedAt).toBeInstanceOf(Timestamp);
    expect(archived.archivedBy).toBe(OWNER);
    expect(archived.updatedAt).toBeInstanceOf(Timestamp);
    // The members and roles are untouched.
    expect(archived.roles).toEqual({ [OWNER]: 'owner', [MEMBER]: 'member' });

    // Undo right after Archive: a restore is never rate limited.
    await run(OWNER, false);
    const restored = (await firestore.doc('workspaces/w1').get()).data()!;
    expect(restored.archivedAt).toBeNull();
    expect(restored.archivedBy).toBeNull();
  });

  it('refuses a member and writes nothing; a repeat is a no-op', async () => {
    await expect(run(MEMBER, true)).rejects.toMatchObject({ code: 'permission-denied' });
    expect((await firestore.doc('workspaces/w1').get()).data()!.archivedAt).toBeUndefined();
    await run(OWNER, true);
    const first = (await firestore.doc('workspaces/w1').get()).data()!.archivedAt as Timestamp;
    await run(OWNER, true);
    const second = (await firestore.doc('workspaces/w1').get()).data()!.archivedAt as Timestamp;
    expect(second.toMillis()).toBe(first.toMillis());
  });

  it('claims the rate-limit slot even when users/{uid} does not exist yet', async () => {
    await firestore.doc('users/uidOwner').delete();
    await run(OWNER, true);
    expect((await firestore.doc('users/uidOwner').get()).data()!.lastArchiveCallAt).toBeInstanceOf(
      Timestamp,
    );
    await run(OWNER, false);
    await expect(run(OWNER, true)).rejects.toMatchObject({ code: 'resource-exhausted' });
  });

  it('refuses a sealed workspace', async () => {
    await firestore.doc('workspaces/w1').update({ deletionJobId: 'workspace-w1' });
    await expect(run(OWNER, true)).rejects.toMatchObject({
      code: 'failed-precondition',
      details: { reason: 'workspace-deleting' },
    });
  });

  it('rate limits archiving twice through users/{uid}.lastArchiveCallAt, restore excepted', async () => {
    await run(OWNER, true);
    await run(OWNER, false);
    await expect(run(OWNER, true)).rejects.toMatchObject({ code: 'resource-exhausted' });
    expect((await firestore.doc('users/uidOwner').get()).data()!.lastArchiveCallAt).toBeInstanceOf(
      Timestamp,
    );
  });
});

describe('the guard against the emulator', () => {
  it('follows boards, docs and dashboards to the workspace, and lets go on restore', async () => {
    const r = reader();
    await expect(archive.assertWorkspaceActiveWith(r, 'w1')).resolves.toBeUndefined();
    await run(OWNER, true);
    await expect(archive.assertWorkspaceActiveWith(r, 'w1')).rejects.toMatchObject({
      details: { reason: 'workspace-archived' },
    });
    for (const [kind, id] of [
      ['board', 'b1'],
      ['doc', 'd1'],
      ['dashboard', 'x1'],
    ] as const) {
      await expect(archive.assertEntityWorkspaceActiveWith(r, kind, id)).rejects.toMatchObject({
        code: 'failed-precondition',
      });
    }
    await expect(
      archive.assertEntityWorkspaceActiveWith(r, 'board', 'gone'),
    ).resolves.toBeUndefined();
    clock.now += archive.ARCHIVE_CALL_MIN_INTERVAL_MS;
    await run(OWNER, false);
    await expect(
      archive.assertEntityWorkspaceActiveWith(r, 'board', 'b1'),
    ).resolves.toBeUndefined();
  });
});
