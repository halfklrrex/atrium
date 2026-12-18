import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HttpsError } from 'firebase-functions/v2/https';
import { describe, expect, it } from 'vitest';
import {
  ARCHIVE_CALL_MIN_INTERVAL_MS,
  WORKSPACE_ARCHIVED_REASON,
  assertEntityWorkspaceActiveWith,
  assertWorkspaceActiveWith,
  decideArchive,
  isEntityWorkspaceArchivedWith,
  setWorkspaceArchived,
  type ArchiveDecision,
  type ArchiveEntityKind,
  type ArchiveState,
  type WorkspaceArchiveDeps,
  type WorkspaceArchiveReader,
  type WorkspaceArchiveStore,
} from './workspace-archive';

const NOW = 1_800_000_000_000;
const OWNER = 'uidOwner';
const ADMIN = 'uidAdmin';
const MEMBER = 'uidMember';
const VIEWER = 'uidViewer';
const STRANGER = 'uidStranger';

interface Ws extends ArchiveState {
  archivedBy?: string | null;
  updatedAt?: number;
}

class FakeStore implements WorkspaceArchiveStore {
  calls: string[] = [];
  workspaces = new Map<string, Ws>();
  lastCallAt = new Map<string, number>();

  constructor() {
    this.workspaces.set('w1', {
      roles: { [OWNER]: 'owner', [ADMIN]: 'admin', [MEMBER]: 'member', [VIEWER]: 'viewer' },
    });
  }

  async claimCall(uid: string, nowMs: number, minIntervalMs: number) {
    this.calls.push('claim');
    const last = this.lastCallAt.get(uid);
    if (last !== undefined && nowMs - last < minIntervalMs) {
      return { claimed: false, retryAfterMs: minIntervalMs - (nowMs - last) };
    }
    this.lastCallAt.set(uid, nowMs);
    return { claimed: true, retryAfterMs: 0 };
  }

  async update(
    workspaceId: string,
    uid: string,
    archived: boolean,
    decide: (ws: ArchiveState | null) => ArchiveDecision,
    write: boolean,
  ) {
    this.calls.push(write ? 'write' : 'dry');
    const ws = this.workspaces.get(workspaceId);
    const decision = decide(ws ? { ...ws } : null);
    if (write && decision.kind === 'write' && ws) {
      ws.archivedAt = archived ? NOW : null;
      ws.archivedBy = archived ? uid : null;
      ws.updatedAt = NOW;
    }
    return decision;
  }
}

function world() {
  const store = new FakeStore();
  const logs: string[] = [];
  const clock = { now: NOW };
  const deps: WorkspaceArchiveDeps = {
    store,
    now: () => clock.now,
    log: (event) => logs.push(event),
  };
  return { deps, store, logs, clock };
}

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    const e = error as HttpsError;
    return { code: e.code, details: e.details as { reason?: string } | undefined };
  }
  throw new Error('expected a refusal');
};

describe('setWorkspaceArchived', () => {
  it('the owner archives: archivedAt and archivedBy are set, and it logs an event name only', async () => {
    const { deps, store, logs } = world();
    await expect(
      setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: true }),
    ).resolves.toEqual({ ok: true, archived: true });
    expect(store.workspaces.get('w1')).toMatchObject({
      archivedAt: NOW,
      archivedBy: OWNER,
      updatedAt: NOW,
    });
    expect(logs).toEqual(['workspace archived']);
  });

  it('the owner restores: both fields go back to null', async () => {
    const { deps, store, logs } = world();
    await setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: true });
    await expect(
      setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: false }),
    ).resolves.toEqual({ ok: true, archived: false });
    expect(store.workspaces.get('w1')).toMatchObject({ archivedAt: null, archivedBy: null });
    expect(logs).toEqual(['workspace archived', 'workspace restored']);
  });

  it.each([ADMIN, MEMBER, VIEWER, STRANGER])(
    '%s is refused with not-owner and nothing is written',
    async (uid) => {
      const { deps, store } = world();
      expect(
        await code(setWorkspaceArchived(deps, uid, { workspaceId: 'w1', archived: true })),
      ).toEqual({
        code: 'permission-denied',
        details: { reason: 'not-owner' },
      });
      expect(store.workspaces.get('w1')!.archivedAt).toBeUndefined();
      expect(store.calls).toEqual(['dry']);
    },
  );

  it('is idempotent: archiving an archived workspace and restoring an active one both answer ok without writing', async () => {
    const { deps, store } = world();
    await expect(
      setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: false }),
    ).resolves.toEqual({ ok: true, archived: false });
    expect(store.calls).toEqual(['dry']);
    store.workspaces.get('w1')!.archivedAt = NOW - 5;
    store.calls = [];
    await expect(
      setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: true }),
    ).resolves.toEqual({ ok: true, archived: true });
    expect(store.calls).toEqual(['dry']);
    expect(store.workspaces.get('w1')!.archivedAt).toBe(NOW - 5);
  });

  it('refuses a workspace that is being deleted', async () => {
    const { deps, store } = world();
    store.workspaces.get('w1')!.deletionJobId = 'workspace-w1';
    expect(
      await code(setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: true })),
    ).toEqual({
      code: 'failed-precondition',
      details: { reason: 'workspace-deleting' },
    });
    store.workspaces.get('w1')!.deletionJobId = null;
    store.workspaces.get('w1')!.deletingAt = NOW;
    expect(
      (await code(setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: false }))).code,
    ).toBe('failed-precondition');
  });

  it('a sealed workspace reads as not-owner to everyone once the seal emptied its roles', () => {
    expect(decideArchive({ roles: {}, deletionJobId: 'workspace-w1' }, OWNER, true)).toEqual({
      kind: 'not-owner',
    });
    expect(
      decideArchive({ roles: { [OWNER]: 'owner' }, deletionJobId: 'workspace-w1' }, OWNER, true),
    ).toEqual({ kind: 'deleting' });
  });

  it('a missing workspace looks the same as one that is not yours, so existence cannot be probed', async () => {
    const { deps } = world();
    const missing = await code(
      setWorkspaceArchived(deps, STRANGER, { workspaceId: 'nope', archived: true }),
    );
    const foreign = await code(
      setWorkspaceArchived(deps, STRANGER, { workspaceId: 'w1', archived: true }),
    );
    expect(missing).toEqual(foreign);
    expect(missing).toEqual({ code: 'permission-denied', details: { reason: 'not-owner' } });
  });

  it('a non-owner learns nothing about a workspace that is being deleted', async () => {
    const { deps, store } = world();
    store.workspaces.get('w1')!.deletionJobId = 'workspace-w1';
    const refused = await code(
      setWorkspaceArchived(deps, MEMBER, { workspaceId: 'w1', archived: true }),
    );
    expect(refused.details).toEqual({ reason: 'not-owner' });
  });

  it('rate limits archiving twice within two seconds, with retryAfter', async () => {
    const { deps, clock, store } = world();
    store.workspaces.set('w2', { roles: { [OWNER]: 'owner' } });
    await setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: true });
    clock.now += 500;
    const refused = await code(
      setWorkspaceArchived(deps, OWNER, { workspaceId: 'w2', archived: true }),
    );
    expect(refused).toEqual({
      code: 'resource-exhausted',
      details: expect.objectContaining({ reason: 'too-many-requests', retryAfter: 2 }),
    });
    clock.now += ARCHIVE_CALL_MIN_INTERVAL_MS;
    await expect(
      setWorkspaceArchived(deps, OWNER, { workspaceId: 'w2', archived: true }),
    ).resolves.toEqual({ ok: true, archived: true });
  });

  it('restore is never rate limited: Undo right after Archive works', async () => {
    const { deps, store } = world();
    await setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: true });
    await expect(
      setWorkspaceArchived(deps, OWNER, { workspaceId: 'w1', archived: false }),
    ).resolves.toEqual({ ok: true, archived: false });
    expect(store.workspaces.get('w1')!.archivedAt).toBeNull();
    expect(store.calls.filter((c) => c === 'claim')).toHaveLength(1);
  });

  it.each([
    undefined,
    {},
    { workspaceId: 'w1' },
    { workspaceId: 'w1', archived: 'yes' },
    { workspaceId: 'a/b', archived: true },
    { workspaceId: '', archived: true },
    { workspaceId: 'x'.repeat(129), archived: true },
  ])('rejects bad input %j', async (data) => {
    const { deps, store } = world();
    expect((await code(setWorkspaceArchived(deps, OWNER, data))).code).toBe('invalid-argument');
    expect(store.calls).toEqual([]);
  });
});

class FakeReader implements WorkspaceArchiveReader {
  archived = new Set<string>();
  entities = new Map<string, string>();
  async isWorkspaceArchived(workspaceId: string) {
    return this.archived.has(workspaceId);
  }
  async workspaceIdOf(kind: ArchiveEntityKind, id: string) {
    return this.entities.get(`${kind}/${id}`) ?? null;
  }
}

describe('assertWorkspaceActive', () => {
  it('throws failed-precondition with reason workspace-archived for an archived workspace', async () => {
    const reader = new FakeReader();
    reader.archived.add('w1');
    const refused = await code(assertWorkspaceActiveWith(reader, 'w1'));
    expect(refused).toEqual({
      code: 'failed-precondition',
      details: { reason: WORKSPACE_ARCHIVED_REASON },
    });
    expect(WORKSPACE_ARCHIVED_REASON).toBe('workspace-archived');
  });

  it('does nothing for an active or a missing workspace', async () => {
    const reader = new FakeReader();
    await expect(assertWorkspaceActiveWith(reader, 'w1')).resolves.toBeUndefined();
    await expect(assertWorkspaceActiveWith(reader, 'nope')).resolves.toBeUndefined();
  });

  it('follows a board, doc or dashboard to its workspace', async () => {
    const reader = new FakeReader();
    reader.entities.set('board/b1', 'w1');
    reader.entities.set('doc/d1', 'w1');
    reader.entities.set('dashboard/x1', 'w2');
    reader.archived.add('w1');
    for (const [kind, id] of [
      ['board', 'b1'],
      ['doc', 'd1'],
    ] as const) {
      expect((await code(assertEntityWorkspaceActiveWith(reader, kind, id))).details).toEqual({
        reason: 'workspace-archived',
      });
      expect(await isEntityWorkspaceArchivedWith(reader, kind, id)).toBe(true);
    }
    await expect(
      assertEntityWorkspaceActiveWith(reader, 'dashboard', 'x1'),
    ).resolves.toBeUndefined();
    // A missing entity is not archived: the callable's own not-found follows.
    await expect(assertEntityWorkspaceActiveWith(reader, 'board', 'gone')).resolves.toBeUndefined();
    expect(await isEntityWorkspaceArchivedWith(reader, 'board', 'gone')).toBe(false);
  });

  it('restoring makes the same call pass again', async () => {
    const reader = new FakeReader();
    reader.entities.set('board/b1', 'w1');
    reader.archived.add('w1');
    await code(assertEntityWorkspaceActiveWith(reader, 'board', 'b1'));
    reader.archived.delete('w1');
    await expect(assertEntityWorkspaceActiveWith(reader, 'board', 'b1')).resolves.toBeUndefined();
  });
});

describe('what the archive guard must stay out of (D5)', () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (path: string) => readFileSync(join(src, path), 'utf8');

  it.each([
    'lib/deletion-requests.ts',
    'lib/deletion-jobs.ts',
    'lib/admin-deletion.ts',
    'lib/admin-deletion-requests.ts',
    'lib/account-deletion.ts',
    'lib/data-export.ts',
    'lib/admin-data-export.ts',
    'triggers/onDeletionJobWritten.ts',
    'callable/deleteWorkspace.ts',
    'callable/deleteAccount.ts',
    'callable/exportMyData.ts',
    'callable/leaveWorkspace.ts',
    'callable/leaveBoard.ts',
  ])('%s never reads the archive state', (file) => {
    expect(read(file)).not.toMatch(/archivedAt|workspace-archive|assert-workspace-active/);
  });
});
