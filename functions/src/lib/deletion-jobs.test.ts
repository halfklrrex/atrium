import { DELETED_USER_NAME, DELETION_JOB_MAX_ERRORS } from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';
import { describe, expect, it } from 'vitest';
import { assertAccountNotDeleting } from './account-deletion';
import { FakeDeletionStore, type Doc } from './deletion-fake-store';
import {
  A,
  A_EMAIL,
  A_NAME,
  ACCOUNT_JOB,
  B,
  C,
  WS_DEL,
  WS_OTHER,
  WS_SHARED,
  WS_SOLO,
  accountJob,
  depsFor,
  drive,
  seedWorld,
  testLogger,
} from './deletion-fixture';
import { runDeletionSlice, type JobState } from './deletion-jobs';

/** Counts in the audit row can undercount after a crash (the lost slice's work is not counted twice). */
const withoutAuditCounts = (snapshot: Record<string, Doc>) =>
  Object.fromEntries(
    Object.entries(snapshot).map(([path, data]) =>
      path.startsWith('system/deletionAudit/')
        ? ['system/deletionAudit/entries/*', { ...data, counts: null }]
        : [path, data],
    ),
  );

const fresh = (over: Partial<JobState> = {}) => {
  const store = seedWorld(new FakeDeletionStore());
  accountJob(store, over);
  return store;
};

const paths = (store: FakeDeletionStore, prefix: string) =>
  [...store.db.docs.keys()].filter((p) => p === prefix || p.startsWith(`${prefix}/`));
const exists = (store: FakeDeletionStore, path: string) => store.db.get(path) !== undefined;
const doc = (store: FakeDeletionStore, path: string): Doc => {
  const data = store.db.get(path);
  if (!data) throw new Error(`missing ${path}`);
  return data;
};

/** Everything an account deletion leaves: a clean run to compare the interrupted runs with. */
async function cleanRun() {
  const store = fresh();
  const result = await drive(store, ACCOUNT_JOB, depsFor(store));
  expect(result.outcome).toBe('gone');
  return store;
}

describe('an account deletion on a full fixture', () => {
  it('finishes, and removes the person everywhere the spec lists', async () => {
    const store = await cleanRun();
    const { db } = store;

    // The Inbox, the user tree and the Auth user.
    expect(exists(store, 'inbox/th1')).toBe(false);
    expect(paths(store, 'inbox/th1')).toEqual([]);
    expect(exists(store, 'inboxNotes/th1')).toBe(false);
    expect(paths(store, 'inboxAudit/th1')).toEqual([]);
    expect(exists(store, 'inbox/th2')).toBe(true);
    expect(exists(store, `inboxLimits/${A}`)).toBe(false);
    expect(exists(store, `inboxLimits/${B}`)).toBe(true);
    expect(paths(store, `users/${A}`)).toEqual([]);
    expect(exists(store, `users/${B}`)).toBe(true);
    expect(store.auth.get(A)?.deleted).toBe(true);
    expect(store.auth.get(A)?.disabled).toBe(true);
    expect(store.auth.get(A)?.claims).toEqual({});

    // The shared workspace was given to B: B owns it, A is gone from it, nothing else changed.
    const shared = doc(store, `workspaces/${WS_SHARED}`);
    expect(shared.ownerId).toBe(B);
    expect(shared.roles).toEqual({ [B]: 'owner', [C]: 'member' });
    expect(shared.memberIds).toEqual([B, C]);
    expect(exists(store, `workspaces/${WS_SHARED}/members/${A}`)).toBe(false);
    expect(doc(store, `workspaces/${WS_SHARED}/members/${B}`).role).toBe('owner');
    expect(doc(store, `workspaces/${WS_SHARED}/teams/t1`).memberUids).toEqual([C]);

    // Access cleanup: an orphan private board is deleted; a board with other explicit members stays
    // and gets an owner; a main board only loses the person.
    expect(exists(store, 'boards/bPrivA')).toBe(false);
    expect(exists(store, 'boards/bPrivShared')).toBe(true);
    expect(doc(store, 'boards/bPrivShared').access).toEqual({ [C]: 'owner', [B]: 'viewer' });
    expect(doc(store, 'boards/bPrivShared').accessUids).toEqual([C, B]);
    expect(doc(store, 'boards/bShareable').access).toEqual({ [B]: 'owner' });
    expect(doc(store, 'boards/bMain').access).toEqual({});
    expect(exists(store, 'dashboards/dPrivA')).toBe(false);
    expect(exists(store, 'dashboards/dMain')).toBe(true);
    expect(exists(store, 'docs/docPrivA')).toBe(false);
    expect(doc(store, 'docs/docShared').access).toEqual({ [B]: 'owner' });

    // The solo and the chosen-for-deletion workspaces are gone with everything in them.
    for (const ws of [WS_SOLO, WS_DEL]) {
      expect(paths(store, `workspaces/${ws}`)).toEqual([]);
    }
    for (const id of ['bSolo', 'bDel', 'bDelTrash'])
      expect(paths(store, `boards/${id}`)).toEqual([]);
    for (const id of ['dSolo', 'dDel']) expect(exists(store, `dashboards/${id}`)).toBe(false);
    for (const id of ['docSolo', 'docDel']) expect(paths(store, `docs/${id}`)).toEqual([]);
    expect(exists(store, `users/${B}/favorites/bDel`)).toBe(false);
    expect(exists(store, `users/${B}/notifications/nB1`)).toBe(false);
    expect(exists(store, `users/${B}/favorites/bOtherMain`)).toBe(true);

    // The workspace A only visited: A leaves, the rest stays.
    const other = doc(store, `workspaces/${WS_OTHER}`);
    expect(other.roles).toEqual({ [B]: 'owner', [C]: 'member' });
    expect(other.memberIds).toEqual([B, C]);
    expect(exists(store, `workspaces/${WS_OTHER}/members/${A}`)).toBe(false);
    expect(doc(store, `workspaces/${WS_OTHER}/teams/t2`).memberUids).toEqual([B]);
    expect(exists(store, 'boards/bAOnly')).toBe(false);
    expect(doc(store, 'boards/bOtherPriv').access).toEqual({ [B]: 'owner' });
    expect(doc(store, 'boards/bNoOwner').access).toEqual({ [C]: 'viewer', [B]: 'owner' });
    expect(exists(store, 'docs/docOtherPrivA')).toBe(false);
    expect(doc(store, 'docs/docOtherShared').access).toEqual({ [B]: 'owner' });
    expect(exists(store, `docs/docOtherShared/presence/${A}`)).toBe(false);
    expect(exists(store, 'dashboards/dOtherNoOwner')).toBe(true);
    expect(doc(store, 'dashboards/dOtherNoOwner').access).toEqual({ [C]: 'owner' });

    // Invites: the ones A sent are revoked (pending) and scrubbed; the one addressed to A is deleted.
    expect(doc(store, `workspaces/${WS_OTHER}/invites/iSent`)).toMatchObject({
      status: 'revoked',
      invitedByName: DELETED_USER_NAME,
    });
    expect(doc(store, `workspaces/${WS_OTHER}/invites/iSentAccepted`)).toMatchObject({
      status: 'accepted',
      invitedByName: DELETED_USER_NAME,
    });
    expect(exists(store, `workspaces/${WS_OTHER}/invites/iToA`)).toBe(false);

    // Friends (FRIENDS-1): both sides of every friendship and every request that names the person
    // are gone; other people's friendships and requests are untouched.
    for (const path of [
      `users/${B}/friends/${A}`,
      `friendRequests/${A}_${C}`,
      `friendRequests/${B}_${A}`,
      `users/${A}/friendRequestStates/${B}_${A}`,
      `users/${C}/friendRequestStates/${A}_${C}`,
      `friendRequestCooldowns/${B}_${A}`,
      `friendRequestCooldowns/${A}_${C}`,
      // A's own outbox and A's queued job.
      `users/${A}/sentFriendRequests/${'a'.repeat(64)}`,
      `friendRequestJobs/jobA`,
    ]) {
      expect(exists(store, path), path).toBe(false);
    }
    expect(exists(store, `users/${B}/friends/${C}`)).toBe(true);
    expect(exists(store, `friendRequests/${B}_${C}`)).toBe(true);
    expect(exists(store, `friendRequestCooldowns/${B}_${C}`)).toBe(true);
    expect(exists(store, `users/${B}/sentFriendRequests/${'c'.repeat(64)}`)).toBe(true);
    // Other senders' rows that name A stay (they expire alone); a vanishing row would reveal an account.
    expect(exists(store, `users/${B}/sentFriendRequests/${'b'.repeat(64)}`)).toBe(true);
    expect(exists(store, `friendRequestJobs/jobB`)).toBe(true);

    // Personal rows.
    for (const path of [
      'apiTokenIndex/h1',
      'calendarFeedIndex/cf1',
      `users/${A}/calendarFeeds/feedA`,
      'mcpTokens/m1',
      'mcpAuthRequests/r1',
      `apiUsage/${A}`,
      'apiUsage/tok1',
      `mcpUsage/${A}`,
      `apiIdempotency/${A}_k1`,
      'boards/bOtherMain/webhooks/wh1',
      'boards/bOtherMain/webhookSecrets/wh1',
      'webhookDeliveries/del1',
      'boards/bOtherMain/incomingHooks/ih1',
      'incomingHookIndex/hash1',
      'apiUsage/hook_ih1',
      'apiIdempotency/hook_ih1_k',
      'boards/bOtherMain/views/v1',
      `boards/bOtherMain/presence/${A}`,
    ]) {
      expect(exists(store, path), path).toBe(false);
    }
    for (const path of [
      'apiTokenIndex/h2',
      'calendarFeedIndex/cf2',
      'mcpAuthRequests/r2',
      `apiUsage/${B}`,
      `apiIdempotency/${B}_k1`,
      'boards/bOtherMain/views/v2',
      `boards/bOtherMain/presence/${B}`,
    ]) {
      expect(exists(store, path), path).toBe(true);
    }

    // Recipes run as the person are switched off; others are not.
    expect(doc(store, 'boards/bOtherMain/automations/au1')).toMatchObject({ enabled: false });
    expect(doc(store, 'boards/bOtherMain/automations/au2')).toMatchObject({ enabled: true });

    // One audit row, no job left.
    expect(paths(store, `deletionJobs/${ACCOUNT_JOB}`)).toEqual([]);
    expect(paths(store, 'system/deletionAudit/entries')).toHaveLength(1);
    expect(db.docs.size).toBeGreaterThan(0);
  });

  it('scrubs the name copies and never touches content or updatedAt', async () => {
    const store = await cleanRun();
    expect(doc(store, 'boards/bOtherMain/items/i1/updates/u1')).toEqual({
      authorId: A,
      authorName: DELETED_USER_NAME,
      authorPhotoUrl: null,
      content: 'hello <b>world</b>',
      updatedAt: 111,
      createdAt: 100,
      likes: [B],
    });
    expect(doc(store, 'boards/bOtherMain/items/i1/updates/u2')).toEqual({
      authorId: B,
      authorName: 'Blake Rivera',
      content: 'by B',
      updatedAt: 222,
      likes: [],
    });
    expect(doc(store, 'boards/bOtherMain/items/i1/updates/u1/replies/r1')).toEqual({
      authorId: A,
      authorName: DELETED_USER_NAME,
      authorPhotoUrl: null,
      content: 'reply',
      updatedAt: 333,
      likes: [],
    });
    expect(doc(store, 'boards/bOtherMain/activity/a1')).toEqual({
      actorId: A,
      actorName: DELETED_USER_NAME,
      actorPhotoUrl: null,
      data: { targetUid: B, targetName: 'Blake Rivera' },
      createdAt: 10,
    });
    expect(doc(store, 'boards/bOtherMain/activity/a2')).toEqual({
      actorId: B,
      actorName: 'Blake Rivera',
      actorPhotoUrl: null,
      data: { targetUid: A, targetName: DELETED_USER_NAME },
      createdAt: 11,
    });
    // Another person's bell: the actor copy is scrubbed, the rest of the notification is not.
    expect(doc(store, `users/${B}/notifications/nB2`)).toEqual({
      workspaceId: WS_OTHER,
      actorId: A,
      actorName: DELETED_USER_NAME,
      actorPhotoURL: null,
      kind: 'mention',
      readAt: 5,
    });
  });

  it('writes an audit row with counts only, and logs no names or emails', async () => {
    const store = fresh();
    const logger = testLogger();
    await drive(store, ACCOUNT_JOB, depsFor(store, logger));
    const rows = paths(store, 'system/deletionAudit/entries');
    expect(rows).toHaveLength(1);
    const row = doc(store, rows[0] as string);
    expect(Object.keys(row).sort()).toEqual(['counts', 'finishedAt', 'kind', 'startedAt']);
    // Job ids carry the uid by design (the spec logs them); nothing else may.
    const text = JSON.stringify([row, rows, logger.lines]).replaceAll(ACCOUNT_JOB, '');
    for (const secret of [
      A,
      B,
      C,
      A_EMAIL,
      A_NAME,
      WS_SHARED,
      WS_SOLO,
      WS_DEL,
      WS_OTHER,
      'example.com',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    const counts = row.counts as Record<string, number>;
    expect(counts.threads).toBe(1);
    expect(counts.transferred).toBe(1);
    expect(counts.workspaces).toBe(2);
  });
});

describe('the lock comes first', () => {
  it('locks before anything is deleted, in the spec order', async () => {
    const store = fresh({ phase: 'lock', lockedAt: null });
    await drive(store, ACCOUNT_JOB, depsFor(store));
    const lockOps = store.log.filter((l) => l.startsWith('lock:'));
    expect(lockOps).toEqual([
      'lock:claims',
      'lock:disabled',
      'lock:status',
      'lock:refresh-tokens',
      'lock:api-tokens',
      'lock:mcp-grants',
    ]);
    const firstDestroy = store.log.findIndex((l) => l.startsWith('destroy:'));
    expect(store.log.lastIndexOf('lock:mcp-grants')).toBeLessThan(firstDestroy);
  });

  it('runs the lock first even when the job says a later phase but has no lockedAt', async () => {
    const store = fresh({ phase: 'workspaces', lockedAt: null });
    await runDeletionSlice(depsFor(store), ACCOUNT_JOB);
    expect(store.log.filter((l) => l.startsWith('destroy:'))).toEqual([]);
    expect(store.log).toContain('lock:mcp-grants');
    const job = doc(store, `deletionJobs/${ACCOUNT_JOB}`);
    expect(job.lockedAt).toBe(store.nowMs);
    // It goes back to the phase it was in, now that sign-in is impossible.
    expect(job.phase).toBe('workspaces');
  });

  it('marks the account blocked in the lock, so the API, MCP and hooks stop acting as the person', async () => {
    const store = fresh({ phase: 'lock', lockedAt: null });
    expect(doc(store, `users/${A}`).accountStatus).toBeUndefined();
    await runDeletionSlice(depsFor(store), ACCOUNT_JOB);
    expect(doc(store, `users/${A}`).accountStatus).toBe('blocked');
  });

  it('revokes API tokens and connected apps in the lock', async () => {
    const store = fresh({ phase: 'lock', lockedAt: null });
    await runDeletionSlice(depsFor(store), ACCOUNT_JOB);
    expect(doc(store, `users/${A}/apiTokens/tok1`).revokedAt).not.toBeNull();
    expect(doc(store, `users/${A}/mcpGrants/g1`).revokedAt).not.toBeNull();
    expect(store.auth.get(A)).toMatchObject({ disabled: true, refreshRevoked: true, claims: {} });
  });
});

describe('workspaces are sealed first and only when the person owns them', () => {
  it('seals every deleted workspace before the first thing inside it is deleted', async () => {
    const store = fresh();
    await drive(store, ACCOUNT_JOB, depsFor(store));
    for (const [ws, inside] of [
      [WS_DEL, ['boards/bDel', 'dashboards/dDel', 'docs/docDel', `workspaces/${WS_DEL}`]],
      [WS_SOLO, ['boards/bSolo', 'dashboards/dSolo', 'docs/docSolo', `workspaces/${WS_SOLO}`]],
    ] as const) {
      const seal = store.log.indexOf(`destroy:seal:${ws}`);
      expect(seal, ws).toBeGreaterThanOrEqual(0);
      for (const path of inside) {
        const at = store.log.findIndex((l) => l.endsWith(path) || l.includes(`${path}/`));
        expect(at, path).toBeGreaterThan(seal);
      }
    }
  });

  it('revokes the pending invites in the seal, so none can bring a member in afterwards', async () => {
    const store = fresh();
    store.db.set(`workspaces/${WS_DEL}/invites/iDone`, {
      email: 'y@example.com',
      status: 'accepted',
    });
    const deps = depsFor(store, undefined, { maxSliceOps: 1 });
    for (let i = 0; i < 200 && !doc(store, `workspaces/${WS_DEL}`).deletionJobId; i += 1) {
      await runDeletionSlice(deps, ACCOUNT_JOB);
    }
    expect(doc(store, `workspaces/${WS_DEL}`).deletionJobId).toBe(ACCOUNT_JOB);
    expect(doc(store, `workspaces/${WS_DEL}/invites/iDel`).status).toBe('revoked');
    expect(doc(store, `workspaces/${WS_DEL}/invites/iDone`).status).toBe('accepted');
  });

  it('never deletes a workspace the person does not own, or that was transferred', async () => {
    // wsOther belongs to B; wsShared was transferred to B; both are (wrongly) in the delete list.
    const store = fresh({ deleteWorkspaces: [WS_OTHER, WS_SHARED, WS_SOLO] });
    await drive(store, ACCOUNT_JOB, depsFor(store));
    expect(exists(store, `workspaces/${WS_OTHER}`)).toBe(true);
    expect(exists(store, `workspaces/${WS_SHARED}`)).toBe(true);
    expect(exists(store, 'boards/bOtherMain')).toBe(true);
    expect(exists(store, 'boards/bMain')).toBe(true);
    expect(store.log).not.toContain(`destroy:seal:${WS_OTHER}`);
    expect(store.log).not.toContain(`destroy:seal:${WS_SHARED}`);
    expect(exists(store, `workspaces/${WS_SOLO}`)).toBe(false);
  });

  it('never deletes inside a workspace that another job sealed', async () => {
    const store = fresh();
    doc(store, `workspaces/${WS_DEL}`).deletionJobId = 'workspace-other';
    const result = await drive(store, ACCOUNT_JOB, depsFor(store));
    expect(exists(store, `workspaces/${WS_DEL}`)).toBe(true);
    expect(exists(store, 'boards/bDel')).toBe(true);
    // The person still owns it (they are a member) but it cannot be sealed: an error, never a loop.
    expect(result.outcome).toBe('failed');
    expect(doc(store, `deletionJobs/${ACCOUNT_JOB}`).lastError).toBe(
      'memberships: owned-workspace-unsealable',
    );
  });

  it('a workspace whose owner fields disagree ends in an error, not in a loop', async () => {
    const store = fresh();
    // `ownerId` says A, `roles` says admin: the memberships step and the seal must agree it is stuck.
    store.db.set('workspaces/wsBroken', {
      name: 'Broken',
      ownerId: A,
      memberIds: [A, B],
      roles: { [A]: 'admin', [B]: 'owner' },
    });
    const logger = testLogger();
    const result = await drive(store, ACCOUNT_JOB, depsFor(store, logger));
    expect(result.outcome).toBe('failed');
    expect(doc(store, `deletionJobs/${ACCOUNT_JOB}`).lastError).toBe('workspaces: owner-conflict');
    expect(exists(store, 'workspaces/wsBroken')).toBe(true);
    expect(doc(store, 'workspaces/wsBroken').deletionJobId).toBeUndefined();
  });

  it('deletes a workspace found in memberships that the person owns', async () => {
    const store = fresh();
    // Created after `start`, inside the token window: not in the plan.
    store.db.set('workspaces/wsLate', {
      name: 'Late',
      ownerId: A,
      memberIds: [A, B],
      roles: { [A]: 'owner', [B]: 'member' },
    });
    store.db.set('workspaces/wsLate/members/uidAvery', { role: 'owner' });
    store.db.set('boards/bLate', {
      workspaceId: 'wsLate',
      kind: 'main',
      access: { [A]: 'owner' },
      accessUids: [A],
    });
    const result = await drive(store, ACCOUNT_JOB, depsFor(store));
    expect(result.outcome).toBe('gone');
    expect(paths(store, 'workspaces/wsLate')).toEqual([]);
    expect(exists(store, 'boards/bLate')).toBe(false);
  });
});

describe('the transfer', () => {
  it('falls back to the best remaining member when the chosen owner left', async () => {
    const store = fresh();
    // B left; C (member) and a new admin D remain: the admin wins.
    const ws = doc(store, `workspaces/${WS_SHARED}`);
    ws.memberIds = [A, C, 'uidDrew'];
    ws.roles = { [A]: 'owner', [C]: 'member', uidDrew: 'admin' };
    store.db.set(`workspaces/${WS_SHARED}/members/uidDrew`, { role: 'admin', joinedAt: 9 });
    await drive(store, ACCOUNT_JOB, depsFor(store));
    const after = doc(store, `workspaces/${WS_SHARED}`);
    expect(after.ownerId).toBe('uidDrew');
    expect(after.roles).toEqual({ [C]: 'member', uidDrew: 'owner' });
    expect(after.memberIds).not.toContain(A);
  });

  it('skips a chosen owner who started their own deletion, and the next member inherits', async () => {
    const store = fresh();
    store.db.set(`deletionJobs/account-${B}`, { status: 'running' });
    await drive(store, ACCOUNT_JOB, depsFor(store));
    const after = doc(store, `workspaces/${WS_SHARED}`);
    expect(after.ownerId).toBe(C);
    expect(after.roles).toEqual({ [B]: 'admin', [C]: 'owner' });
    expect(after.memberIds).not.toContain(A);
  });

  it('skips a chosen owner whose account is blocked or pending, but not a missing user document', async () => {
    for (const status of ['blocked', 'pending']) {
      const store = fresh();
      store.db.set(`users/${B}`, { ...doc(store, `users/${B}`), accountStatus: status });
      await drive(store, ACCOUNT_JOB, depsFor(store));
      expect(doc(store, `workspaces/${WS_SHARED}`).ownerId).toBe(C);
    }
    const store = fresh();
    store.db.delete(`users/${B}`);
    await drive(store, ACCOUNT_JOB, depsFor(store));
    expect(doc(store, `workspaces/${WS_SHARED}`).ownerId).toBe(B);
  });

  it('does not delete the workspace when the only other members are blocked or pending', async () => {
    const store = fresh();
    store.db.set(`users/${B}`, { accountStatus: 'blocked' });
    store.db.set(`users/${C}`, { accountStatus: 'pending' });
    await drive(store, ACCOUNT_JOB, depsFor(store));
    const ws = doc(store, `workspaces/${WS_SHARED}`);
    expect(ws.ownerId).toBe(A);
    expect(ws.deletionJobId).toBeUndefined();
    expect(exists(store, 'boards/bMain')).toBe(true);
    expect(doc(store, `deletionJobs/${ACCOUNT_JOB}`).lastError).toContain('no-eligible-owner');
  });

  it('deletes the workspace when every other member is leaving, never when one can inherit', async () => {
    const store = fresh();
    store.db.set(`deletionJobs/account-${B}`, { status: 'running' });
    store.db.set(`deletionJobs/account-${C}`, { status: 'running' });
    const result = await drive(store, ACCOUNT_JOB, depsFor(store));
    expect(result.outcome).toBe('gone');
    expect(paths(store, `workspaces/${WS_SHARED}`)).toEqual([]);
    const other = fresh();
    other.db.set(`deletionJobs/account-${B}`, { status: 'running' });
    await drive(other, ACCOUNT_JOB, depsFor(other));
    expect(exists(other, `workspaces/${WS_SHARED}`)).toBe(true);
  });

  it('deletes the workspace when nobody else is left', async () => {
    const store = fresh();
    const ws = doc(store, `workspaces/${WS_SHARED}`);
    ws.memberIds = [A];
    ws.roles = { [A]: 'owner' };
    const result = await drive(store, ACCOUNT_JOB, depsFor(store));
    expect(result.outcome).toBe('gone');
    expect(paths(store, `workspaces/${WS_SHARED}`)).toEqual([]);
    expect(exists(store, 'boards/bMain')).toBe(false);
  });

  it('is atomic with the removal: a failure at commit changes nothing', async () => {
    const store = fresh({ phase: 'transfers' });
    store.failOn = (op) => op === 'transaction-commit';
    await runDeletionSlice(depsFor(store), ACCOUNT_JOB);
    const ws = doc(store, `workspaces/${WS_SHARED}`);
    expect(ws.ownerId).toBe(A);
    expect(ws.roles).toEqual({ [A]: 'owner', [B]: 'admin', [C]: 'member' });
    expect(exists(store, `workspaces/${WS_SHARED}/members/${A}`)).toBe(true);
  });

  it('skips a transfer when the person no longer owns the workspace', async () => {
    const store = fresh();
    // Somebody already made B the owner (an earlier slice that died before it wrote progress).
    const ws = doc(store, `workspaces/${WS_SHARED}`);
    ws.ownerId = B;
    ws.roles = { [B]: 'owner', [C]: 'member' };
    ws.memberIds = [B, C];
    const result = await drive(store, ACCOUNT_JOB, depsFor(store));
    expect(result.outcome).toBe('gone');
    expect(doc(store, `workspaces/${WS_SHARED}`).ownerId).toBe(B);
    expect(doc(store, `workspaces/${WS_SHARED}`).memberIds).toEqual([B, C]);
  });
});

describe('access cleanup never deletes what another explicit member can still see', () => {
  it('keeps boards, dashboards and docs that still have explicit members', async () => {
    const store = await cleanRun();
    for (const path of [
      'boards/bPrivShared',
      'boards/bShareable',
      'boards/bOtherPriv',
      'boards/bNoOwner',
      'docs/docShared',
      'docs/docOtherShared',
      'dashboards/dOtherNoOwner',
    ]) {
      expect(exists(store, path), path).toBe(true);
    }
    for (const path of ['boards/bPrivA', 'boards/bAOnly', 'dashboards/dPrivA', 'docs/docPrivA']) {
      expect(exists(store, path), path).toBe(false);
    }
  });

  it("deletes the person's picture objects (by prefix) before the user tree, and only theirs", async () => {
    const store = await cleanRun();
    const avatar = store.log.indexOf(`destroy:storage:avatars/${A}/`);
    const tree = store.log.indexOf(`destroy:users/${A}`);
    expect(avatar).toBeGreaterThanOrEqual(0);
    expect(avatar).toBeLessThan(tree);
    expect(store.log.some((l) => l.startsWith('destroy:storage:avatars/') && !l.includes(A))).toBe(
      false,
    );
  });

  it('deletes the Storage prefix of an orphan board before its documents', async () => {
    const store = await cleanRun();
    const storage = store.log.indexOf('destroy:storage:boards/bPrivA/');
    const docs = store.log.indexOf('destroy:boards/bPrivA');
    expect(storage).toBeGreaterThanOrEqual(0);
    expect(storage).toBeLessThan(docs);
  });
});

describe('the friends step', () => {
  it('removes both sides of more friendships than one page holds, and every request', async () => {
    const store = fresh({ phase: 'personal' });
    for (let i = 0; i < 60; i += 1) {
      const f = `uidFriend${i}`;
      store.db.set(`users/${A}/friends/${f}`, { displayName: f });
      store.db.set(`users/${f}/friends/${A}`, { displayName: A_NAME });
      store.db.set(`users/${f}/friends/${B}`, { displayName: 'Blake' });
      store.db.set(`friendRequests/${A}_req${i}`, { fromUid: A, toUid: `req${i}` });
      store.db.set(`friendRequests/req${i}_${A}`, { fromUid: `req${i}`, toUid: A });
    }
    const result = await drive(store, ACCOUNT_JOB, depsFor(store));
    expect(result.outcome).toBe('gone');
    for (let i = 0; i < 60; i += 1) {
      expect(exists(store, `users/uidFriend${i}/friends/${A}`)).toBe(false);
      expect(exists(store, `users/uidFriend${i}/friends/${B}`)).toBe(true);
      expect(exists(store, `friendRequests/${A}_req${i}`)).toBe(false);
      expect(exists(store, `friendRequests/req${i}_${A}`)).toBe(false);
    }
  });
});

describe('access cleanup does not stop at entities it left unchanged', () => {
  it('reaches the ones behind a full page of unchanged entities', async () => {
    const store = fresh({ phase: 'personal' });
    // 30 boards in a workspace the person is not in (the `access` step scans every workspace).
    const ids = Array.from({ length: 30 }, (_, i) => `zz${String(i).padStart(2, '0')}`);
    for (const id of ids) {
      store.db.set(`boards/${id}`, {
        workspaceId: 'wsStranger',
        kind: 'shareable',
        access: { [A]: 'viewer', [B]: 'owner' },
        accessUids: [A, B],
      });
    }
    // The first 26 cannot be cleaned (an injected race): they stay as they are, whatever is asked.
    const real = store.cleanupAccessEntity.bind(store);
    store.cleanupAccessEntity = async (kind, id, uid) =>
      ids.indexOf(id) >= 0 && ids.indexOf(id) < 26 ? ('none' as const) : real(kind, id, uid);
    const result = await drive(store, ACCOUNT_JOB, depsFor(store));
    expect(result.outcome).toBe('gone');
    for (const id of ids.slice(26)) {
      expect(doc(store, `boards/${id}`).accessUids, id).toEqual([B]);
    }
  });
});

describe('the final step', () => {
  it('waits for notBefore, deletes the Auth user last, and only after the sweep pass', async () => {
    const store = fresh();
    const deps = depsFor(store);
    // First pass: run until the job waits.
    for (let i = 0; i < 200; i += 1) {
      const job = store.db.get(`deletionJobs/${ACCOUNT_JOB}`);
      if (job?.status !== 'running') break;
      await runDeletionSlice(deps, ACCOUNT_JOB);
    }
    const waiting = doc(store, `deletionJobs/${ACCOUNT_JOB}`);
    expect(waiting.status).toBe('sweep-pending');
    // 65 minutes after the lock.
    expect(waiting.notBefore).toBe(store.nowMs + 65 * 60 * 1000);
    expect(store.auth.get(A)?.deleted).toBe(false);
    // The worker ignores a job that is waiting.
    expect(await runDeletionSlice(deps, ACCOUNT_JOB)).toBe('skipped');

    // A forced start before notBefore finds nothing to do and never deletes the user.
    waiting.status = 'running';
    waiting.phase = 'sweep';
    waiting.sub = { phase: 'sweep' };
    await runDeletionSlice(deps, ACCOUNT_JOB);
    expect(store.auth.get(A)?.deleted).toBe(false);
    expect(doc(store, `deletionJobs/${ACCOUNT_JOB}`).status).toBe('sweep-pending');

    // After the wait the whole sweep runs, and the Auth user goes last.
    const result = await drive(store, ACCOUNT_JOB, deps);
    expect(result.outcome).toBe('gone');
    expect(store.auth.get(A)?.deleted).toBe(true);
    expect(store.log[store.log.length - 1]).toBe('destroy:auth-user');
    expect(store.auth.get(A)?.deletedAt).toBeGreaterThanOrEqual(store.nowMs - 1);
  });

  it('the sweep removes what the person made inside the token window', async () => {
    const store = fresh();
    const deps = depsFor(store);
    for (let i = 0; i < 200; i += 1) {
      if (store.db.get(`deletionJobs/${ACCOUNT_JOB}`)?.status !== 'running') break;
      await runDeletionSlice(deps, ACCOUNT_JOB);
    }
    // A client with a valid token wrote after the first pass.
    store.db.set(`inbox/thLate`, { senderUid: A, subject: 'late' });
    store.db.set(`users/${A}/favorites/late`, { workspaceId: WS_OTHER });
    store.db.set('boards/bOtherMain/items/i1/updates/uLate', {
      authorId: A,
      authorName: A_NAME,
      authorPhotoUrl: null,
      content: 'late',
    });
    store.db.set('workspaces/wsLate2', {
      name: 'Late',
      ownerId: A,
      memberIds: [A],
      roles: { [A]: 'owner' },
    });
    const result = await drive(store, ACCOUNT_JOB, deps);
    expect(result.outcome).toBe('gone');
    expect(exists(store, 'inbox/thLate')).toBe(false);
    expect(paths(store, `users/${A}`)).toEqual([]);
    expect(doc(store, 'boards/bOtherMain/items/i1/updates/uLate').authorName).toBe(
      DELETED_USER_NAME,
    );
    expect(paths(store, 'workspaces/wsLate2')).toEqual([]);
  });

  it('deletes recorded boards a second time in the sweep', async () => {
    const store = fresh();
    const deps = depsFor(store);
    for (let i = 0; i < 200; i += 1) {
      if (store.db.get(`deletionJobs/${ACCOUNT_JOB}`)?.status !== 'running') break;
      await runDeletionSlice(deps, ACCOUNT_JOB);
    }
    const recorded = paths(store, `deletionJobs/${ACCOUNT_JOB}/boards`);
    expect(recorded.map((p) => p.split('/').pop()).sort()).toEqual(['bDel', 'bDelTrash', 'bSolo']);
    // A straggler written by a trigger that raced the seal.
    store.db.set('boards/bSolo/items/straggler', { name: 'late' });
    await drive(store, ACCOUNT_JOB, deps);
    expect(exists(store, 'boards/bSolo/items/straggler')).toBe(false);
  });
});

describe('slices', () => {
  it('resumes from every cursor: one operation per slice reaches the same end state', async () => {
    const clean = await cleanRun();
    const store = fresh();
    const result = await drive(
      store,
      ACCOUNT_JOB,
      depsFor(store, testLogger(), { maxSliceOps: 1 }),
    );
    expect(result.outcome).toBe('gone');
    expect(result.slices).toBeGreaterThan(60);
    expect(withoutAuditCounts(store.db.snapshot())).toEqual(
      withoutAuditCounts(clean.db.snapshot()),
    );
    expect(store.auth).toEqual(clean.auth);
  });

  it('a duplicate or concurrent slice is dropped by the runs check', async () => {
    const store = fresh({ phase: 'inbox' });
    const deps = depsFor(store);
    const results = await Promise.all([
      runDeletionSlice(deps, ACCOUNT_JOB),
      runDeletionSlice(deps, ACCOUNT_JOB),
    ]);
    expect([...results].sort()).toEqual(['dropped', 'progressed']);
    const job = doc(store, `deletionJobs/${ACCOUNT_JOB}`);
    expect(job.runs).toBe(1);
    // The work was done once: the thread count is not doubled.
    expect((job.counts as Record<string, number>).threads).toBe(1);
  });

  it('reads the job from the database, not from anything passed in', async () => {
    const store = fresh();
    expect(await runDeletionSlice(depsFor(store), 'account-nobody')).toBe('skipped');
    doc(store, `deletionJobs/${ACCOUNT_JOB}`).status = 'failed';
    expect(await runDeletionSlice(depsFor(store), ACCOUNT_JOB)).toBe('skipped');
  });

  it('marks the job failed after 20 consecutive errors, logging only a code', async () => {
    const store = fresh();
    store.failOn = (op) => op === 'deleteInboxThread';
    const logger = testLogger();
    const deps = depsFor(store, logger);
    let last = '';
    for (let i = 0; i < DELETION_JOB_MAX_ERRORS; i += 1) {
      last = await runDeletionSlice(deps, ACCOUNT_JOB);
      if (i < DELETION_JOB_MAX_ERRORS - 1) {
        expect(last).toBe('errored');
        expect(doc(store, `deletionJobs/${ACCOUNT_JOB}`).errors).toBe(i + 1);
      }
    }
    expect(last).toBe('failed');
    const job = doc(store, `deletionJobs/${ACCOUNT_JOB}`);
    expect(job.status).toBe('failed');
    expect(job.lastError).toBe('inbox: 14');
    const errors = logger.lines.filter((l) => l.includes('Deletion job failed'));
    expect(errors).toEqual([
      JSON.stringify(['Deletion job failed.', { jobId: ACCOUNT_JOB, phase: 'inbox', code: '14' }]),
    ]);
    // A failed job is not run again until the daily net restarts it.
    expect(await runDeletionSlice(deps, ACCOUNT_JOB)).toBe('skipped');
  });

  it('resets the error count after a good slice', async () => {
    const store = fresh();
    let failing = true;
    store.failOn = (op) => failing && op === 'deleteInboxThread';
    const deps = depsFor(store);
    for (let i = 0; i < 5; i += 1) await runDeletionSlice(deps, ACCOUNT_JOB);
    expect(doc(store, `deletionJobs/${ACCOUNT_JOB}`).errors).toBe(5);
    failing = false;
    await runDeletionSlice(deps, ACCOUNT_JOB);
    expect(doc(store, `deletionJobs/${ACCOUNT_JOB}`).errors).toBe(0);
    expect(doc(store, `deletionJobs/${ACCOUNT_JOB}`).lastError).toBeNull();
  });

  it('kill the worker after every phase and it still finishes', async () => {
    const clean = await cleanRun();
    // Count the commits of a clean run, then crash at each one in turn: the work of that slice is
    // done, its progress is lost, and the platform retries the slice.
    const counter = fresh();
    let commits = 0;
    const original = counter.commitProgress.bind(counter);
    counter.commitProgress = async (...args) => {
      commits += 1;
      return original(...args);
    };
    await drive(counter, ACCOUNT_JOB, depsFor(counter));
    expect(commits).toBeGreaterThan(15);

    for (let crashAt = 1; crashAt <= commits; crashAt += 1) {
      const store = fresh();
      let seen = 0;
      const commit = store.commitProgress.bind(store);
      store.commitProgress = async (...args) => {
        seen += 1;
        if (seen === crashAt) throw new Error('killed');
        return commit(...args);
      };
      const result = await drive(store, ACCOUNT_JOB, depsFor(store));
      expect(result.outcome, `crash at commit ${crashAt}`).toBe('gone');
      expect(result.crashes).toBe(1);
      expect(withoutAuditCounts(store.db.snapshot()), `crash at commit ${crashAt}`).toEqual(
        withoutAuditCounts(clean.db.snapshot()),
      );
      expect(store.auth.get(A)?.deleted).toBe(true);
    }
  });
});

describe('a workspace deletion job', () => {
  const WS_JOB = `workspace-${WS_DEL}`;
  const create = (store: FakeDeletionStore, over: Partial<JobState> = {}) => {
    store.db.set(`deletionJobs/${WS_JOB}`, {
      kind: 'workspace',
      uid: A,
      email: null,
      workspaceId: WS_DEL,
      transfers: [],
      deleteWorkspaces: [],
      status: 'running',
      phase: 'boards',
      sub: {},
      runs: 0,
      errors: 0,
      lastError: null,
      counts: {},
      lockedAt: null,
      notBefore: null,
      auditId: null,
      createdAt: store.nowMs,
      updatedAt: store.nowMs,
      ...over,
    } as unknown as Doc);
  };

  it('the sweep removes favorites, recents and notifications written while it ran', async () => {
    const store = seedWorld(new FakeDeletionStore());
    expect(await store.sealWorkspace(WS_DEL, WS_JOB, A)).toBe('seal');
    create(store);
    const deps = depsFor(store);
    // Run until the workspace is gone and the job waits for its sweep.
    for (let i = 0; i < 500 && doc(store, `deletionJobs/${WS_JOB}`).status === 'running'; i += 1) {
      await runDeletionSlice(deps, WS_JOB);
    }
    expect(doc(store, `deletionJobs/${WS_JOB}`).status).toBe('sweep-pending');
    expect(exists(store, `workspaces/${WS_DEL}`)).toBe(false);
    // A session that still had the workspace open wrote these after the first pass.
    store.db.set(`users/${B}/favorites/bLateFav`, { boardId: 'bLate', workspaceId: WS_DEL });
    store.db.set(`users/${B}/recents/bLateRecent`, { boardId: 'bLate', workspaceId: WS_DEL });
    store.db.set(`users/${C}/notifications/nLate`, { workspaceId: WS_DEL, actorId: B });
    store.db.set(`users/${C}/notifications/nKeep`, { workspaceId: WS_OTHER, actorId: B });
    const result = await drive(store, WS_JOB, deps);
    expect(result.outcome).toBe('gone');
    expect(exists(store, `users/${B}/favorites/bLateFav`)).toBe(false);
    expect(exists(store, `users/${B}/recents/bLateRecent`)).toBe(false);
    expect(exists(store, `users/${C}/notifications/nLate`)).toBe(false);
    expect(exists(store, `users/${C}/notifications/nKeep`)).toBe(true);
  });

  it('stops between boards when the slice budget is spent, and resumes after the last one', async () => {
    const store = seedWorld(new FakeDeletionStore());
    for (const id of ['bDelA', 'bDelB', 'bDelC']) {
      store.db.set(`boards/${id}`, {
        workspaceId: WS_DEL,
        kind: 'main',
        access: {},
        accessUids: [],
      });
    }
    expect(await store.sealWorkspace(WS_DEL, WS_JOB, A)).toBe('seal');
    create(store, { phase: 'boards' });
    const boardsLeft = () =>
      store.db.list('collection', 'boards').filter(([, d]) => d.workspaceId === WS_DEL).length;
    expect(boardsLeft()).toBe(5);
    // One board costs 20 operations: a budget of 20 allows exactly one board per slice.
    const deps = depsFor(store, undefined, { maxSliceOps: 20 });
    expect(await runDeletionSlice(deps, WS_JOB)).toBe('progressed');
    expect(boardsLeft()).toBe(4);
    expect(await runDeletionSlice(deps, WS_JOB)).toBe('progressed');
    expect(boardsLeft()).toBe(3);
    const result = await drive(store, WS_JOB, deps);
    expect(result.outcome).toBe('gone');
    expect(boardsLeft()).toBe(0);
  });

  it('removes the workspace and everything pointing at it, and nothing else', async () => {
    const store = seedWorld(new FakeDeletionStore());
    // The callable seals in its own transaction before it creates the job.
    expect(await store.sealWorkspace(WS_DEL, WS_JOB, A)).toBe('seal');
    create(store);
    const before = store.db.snapshot();
    const result = await drive(store, WS_JOB, depsFor(store));
    expect(result.outcome).toBe('gone');
    expect(paths(store, `workspaces/${WS_DEL}`)).toEqual([]);
    for (const id of ['bDel', 'bDelTrash']) expect(paths(store, `boards/${id}`)).toEqual([]);
    expect(exists(store, 'dashboards/dDel')).toBe(false);
    expect(exists(store, 'docs/docDel')).toBe(false);
    expect(exists(store, `users/${B}/favorites/bDel`)).toBe(false);
    expect(exists(store, `users/${B}/notifications/nB1`)).toBe(false);
    // Everything that did not belong to it is untouched.
    const after = store.db.snapshot();
    for (const [path, data] of Object.entries(before)) {
      const belongs =
        path.includes(WS_DEL) ||
        /^(boards\/(bDel|bDelTrash)|dashboards\/dDel|docs\/docDel)/.test(path) ||
        path === `users/${B}/favorites/bDel` ||
        path === `users/${B}/notifications/nB1` ||
        path.startsWith('deletionJobs/') ||
        path.startsWith('system/');
      if (!belongs) expect(after[path], path).toEqual(data);
    }
    expect(paths(store, 'system/deletionAudit/entries')).toHaveLength(1);
    expect(store.log.some((l) => l === 'destroy:auth-user')).toBe(false);
  });

  it('does nothing to a workspace it did not seal and the requester does not own', async () => {
    const store = seedWorld(new FakeDeletionStore());
    store.db.set(`deletionJobs/workspace-${WS_OTHER}`, {
      kind: 'workspace',
      uid: A, // A is only a viewer there
      email: null,
      workspaceId: WS_OTHER,
      transfers: [],
      deleteWorkspaces: [],
      status: 'running',
      phase: 'seal',
      sub: {},
      runs: 0,
      errors: 0,
      lastError: null,
      counts: {},
      lockedAt: null,
      notBefore: null,
      auditId: null,
      createdAt: store.nowMs,
      updatedAt: store.nowMs,
    } as unknown as Doc);
    const result = await drive(store, `workspace-${WS_OTHER}`, depsFor(store));
    expect(result.outcome).toBe('gone');
    expect(exists(store, `workspaces/${WS_OTHER}`)).toBe(true);
    expect(exists(store, 'boards/bOtherMain')).toBe(true);
    expect(store.log.filter((l) => l.startsWith('destroy:'))).toEqual([]);
  });
});

describe('the bootstrap guard', () => {
  const reader = (store: FakeDeletionStore) => ({
    accountJobExists: async (uid: string) =>
      store.db.get(`deletionJobs/account-${uid}`) !== undefined,
  });

  it('refuses a person whose deletion is running, with the reason the web maps to a sign-out', async () => {
    const store = fresh();
    await expect(assertAccountNotDeleting(reader(store), A)).rejects.toMatchObject({
      code: 'permission-denied',
      details: { reason: 'account-deleting' },
    });
    await expect(assertAccountNotDeleting(reader(store), A)).rejects.toBeInstanceOf(HttpsError);
  });

  it('lets everyone else through', async () => {
    const store = fresh();
    await expect(assertAccountNotDeleting(reader(store), B)).resolves.toBeUndefined();
  });
});
