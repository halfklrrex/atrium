import { runDeletionSlice } from './deletion-jobs';
import type { DeletionDeps, JobState } from './deletion-jobs';
import { runDeletionSafetyNet } from './deletion-safety-net';
import type { Doc, FakeDeletionStore } from './deletion-fake-store';

/**
 * A world for the deletion tests: three people (fictional, example.com), five workspaces, and every
 * kind of row the engine has to find. A is the person who deletes their account.
 */

export const A = 'uidAvery';
export const B = 'uidBlake';
export const C = 'uidCasey';
export const A_EMAIL = 'avery@example.com';
export const A_NAME = 'Avery Quinn';

export const WS_SHARED = 'wsShared'; // A owns it, B and C are members: A gives it to B.
export const WS_SOLO = 'wsSolo'; // A owns it alone: deleted with the account.
export const WS_DEL = 'wsDel'; // A owns it, B is a member: A chooses to delete it.
export const WS_OTHER = 'wsOther'; // B owns it, A is a viewer: A leaves.

export const ACCOUNT_JOB = `account-${A}`;

const member = (name: string, role: string, joinedAt: number): Doc => ({
  displayName: name,
  email: `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`,
  role,
  joinedAt,
});

function board(
  workspaceId: string,
  kind: string,
  access: Record<string, string>,
  extra: Doc = {},
): Doc {
  return {
    workspaceId,
    kind,
    access,
    accessUids: Object.keys(access),
    name: 'A board',
    state: 'active',
    ...extra,
  };
}

/** Seeds the world into the store and returns it. */
export function seedWorld(store: FakeDeletionStore): FakeDeletionStore {
  const { db } = store;
  for (const uid of [A, B, C]) store.addUser(uid);

  // --- users
  db.set(`users/${A}`, { displayName: A_NAME, email: A_EMAIL });
  db.set(`users/${A}/favorites/bSolo`, { boardId: 'bSolo', workspaceId: WS_SOLO });
  db.set(`users/${A}/recents/bOtherMain`, { boardId: 'bOtherMain', workspaceId: WS_OTHER });
  db.set(`users/${A}/notifications/n1`, { workspaceId: WS_OTHER, actorId: B, actorName: 'Blake' });
  db.set(`users/${A}/pushTokens/t1`, { token: 'secret-token' });
  db.set(`users/${A}/mcpGrants/g1`, { revokedAt: null });
  db.set(`users/${A}/apiTokens/tok1`, { revokedAt: null });
  db.set(`users/${B}`, { displayName: 'Blake Rivera', email: 'blake@example.com' });
  db.set(`users/${B}/favorites/bDel`, { boardId: 'bDel', workspaceId: WS_DEL });
  db.set(`users/${B}/favorites/bOtherMain`, { boardId: 'bOtherMain', workspaceId: WS_OTHER });
  db.set(`users/${B}/notifications/nB1`, { workspaceId: WS_DEL, actorId: C, actorName: 'Casey' });
  db.set(`users/${B}/notifications/nB2`, {
    workspaceId: WS_OTHER,
    actorId: A,
    actorName: A_NAME,
    actorPhotoURL: 'https://example.com/a.png',
    kind: 'mention',
    readAt: 5,
  });
  db.set(`users/${C}`, { displayName: 'Casey Ng', email: 'casey@example.com' });

  // --- workspace shared: A owner, B admin, C member; A transfers it to B
  db.set(`workspaces/${WS_SHARED}`, {
    name: 'Shared',
    ownerId: A,
    memberIds: [A, B, C],
    roles: { [A]: 'owner', [B]: 'admin', [C]: 'member' },
  });
  db.set(`workspaces/${WS_SHARED}/members/${A}`, member(A_NAME, 'owner', 1));
  db.set(`workspaces/${WS_SHARED}/members/${B}`, member('Blake Rivera', 'admin', 2));
  db.set(`workspaces/${WS_SHARED}/members/${C}`, member('Casey Ng', 'member', 3));
  db.set(`boards/bMain`, board(WS_SHARED, 'main', { [A]: 'owner' }));
  db.set(`boards/bPrivA`, board(WS_SHARED, 'private', { [A]: 'owner' }));
  db.set(
    `boards/bPrivShared`,
    board(WS_SHARED, 'private', { [A]: 'owner', [C]: 'editor', [B]: 'viewer' }),
  );
  db.set(`boards/bShareable`, board(WS_SHARED, 'shareable', { [A]: 'owner', [B]: 'viewer' }));
  db.set(`dashboards/dPrivA`, board(WS_SHARED, 'private', { [A]: 'owner' }));
  db.set(`dashboards/dMain`, board(WS_SHARED, 'main', { [A]: 'owner' }));
  db.set(`docs/docPrivA`, board(WS_SHARED, 'private', { [A]: 'owner' }));
  db.set(`docs/docShared`, board(WS_SHARED, 'shareable', { [A]: 'owner', [B]: 'editor' }));
  db.set(`workspaces/${WS_SHARED}/teams/t1`, { name: 'Core', memberUids: [A, C], updatedAt: 'T0' });

  // --- workspace solo: only A
  db.set(`workspaces/${WS_SOLO}`, {
    name: 'Solo',
    ownerId: A,
    memberIds: [A],
    roles: { [A]: 'owner' },
  });
  db.set(`workspaces/${WS_SOLO}/members/${A}`, member(A_NAME, 'owner', 1));
  db.set(`workspaces/${WS_SOLO}/folders/f1`, { name: 'Folder' });
  db.set(`boards/bSolo`, board(WS_SOLO, 'main', { [A]: 'owner' }));
  db.set(`boards/bSolo/items/i1`, { name: 'Task' });
  db.set(`boards/bSolo/items/i1/updates/u1`, { authorId: A, content: 'mine' });
  db.set(`dashboards/dSolo`, board(WS_SOLO, 'main', { [A]: 'owner' }));
  db.set(`docs/docSolo`, board(WS_SOLO, 'main', { [A]: 'owner' }));
  db.set(`docs/docSolo/content/body`, { text: 'secret' });

  // --- workspace to delete: A owner, B member
  db.set(`workspaces/${WS_DEL}`, {
    name: 'Delete me',
    ownerId: A,
    memberIds: [A, B],
    roles: { [A]: 'owner', [B]: 'member' },
  });
  db.set(`workspaces/${WS_DEL}/members/${A}`, member(A_NAME, 'owner', 1));
  db.set(`workspaces/${WS_DEL}/members/${B}`, member('Blake Rivera', 'member', 2));
  db.set(`workspaces/${WS_DEL}/invites/iDel`, { email: 'x@example.com', status: 'pending' });
  db.set(`boards/bDel`, board(WS_DEL, 'main', { [A]: 'owner' }));
  db.set(`boards/bDelTrash`, board(WS_DEL, 'main', { [A]: 'owner' }, { state: 'deleted' }));
  db.set(`dashboards/dDel`, board(WS_DEL, 'main', { [A]: 'owner' }));
  db.set(`docs/docDel`, board(WS_DEL, 'main', { [A]: 'owner' }));

  // --- workspace other: B owner, A viewer, C member
  db.set(`workspaces/${WS_OTHER}`, {
    name: 'Other',
    ownerId: B,
    memberIds: [B, A, C],
    roles: { [B]: 'owner', [A]: 'viewer', [C]: 'member' },
  });
  db.set(`workspaces/${WS_OTHER}/members/${B}`, member('Blake Rivera', 'owner', 1));
  db.set(`workspaces/${WS_OTHER}/members/${A}`, member(A_NAME, 'viewer', 2));
  db.set(`workspaces/${WS_OTHER}/members/${C}`, member('Casey Ng', 'member', 3));
  db.set(`workspaces/${WS_OTHER}/teams/t2`, { name: 'Ops', memberUids: [A, B], updatedAt: 'T0' });
  db.set(`workspaces/${WS_OTHER}/invites/iSent`, {
    email: 'drew@example.com',
    invitedBy: A,
    invitedByName: A_NAME,
    status: 'pending',
  });
  db.set(`workspaces/${WS_OTHER}/invites/iSentAccepted`, {
    email: 'erin@example.com',
    invitedBy: A,
    invitedByName: A_NAME,
    status: 'accepted',
  });
  db.set(`workspaces/${WS_OTHER}/invites/iToA`, {
    email: A_EMAIL,
    invitedBy: B,
    invitedByName: 'Blake Rivera',
    status: 'pending',
  });
  db.set(`boards/bOtherMain`, board(WS_OTHER, 'main', { [B]: 'owner' }));
  db.set(`boards/bOtherMain/items/i1`, { name: 'Item', createdBy: A });
  db.set(`boards/bOtherMain/items/i1/updates/u1`, {
    authorId: A,
    authorName: A_NAME,
    authorPhotoUrl: 'https://example.com/a.png',
    content: 'hello <b>world</b>',
    updatedAt: 111,
    createdAt: 100,
    likes: [A, B],
  });
  db.set(`boards/bOtherMain/items/i1/updates/u2`, {
    authorId: B,
    authorName: 'Blake Rivera',
    content: 'by B',
    updatedAt: 222,
    likes: [A],
  });
  db.set(`boards/bOtherMain/items/i1/updates/u1/replies/r1`, {
    authorId: A,
    authorName: A_NAME,
    authorPhotoUrl: null,
    content: 'reply',
    updatedAt: 333,
    likes: [A],
  });
  db.set(`boards/bOtherMain/activity/a1`, {
    actorId: A,
    actorName: A_NAME,
    actorPhotoUrl: 'https://example.com/a.png',
    data: { targetUid: B, targetName: 'Blake Rivera' },
    createdAt: 10,
  });
  db.set(`boards/bOtherMain/activity/a2`, {
    actorId: B,
    actorName: 'Blake Rivera',
    actorPhotoUrl: null,
    data: { targetUid: A, targetName: A_NAME },
    createdAt: 11,
  });
  db.set(`boards/bOtherMain/views/v1`, { ownerId: A, name: 'Mine' });
  db.set(`boards/bOtherMain/views/v2`, { ownerId: null, name: 'Shared' });
  db.set(`boards/bOtherMain/automations/au1`, { runAs: A, createdBy: A, enabled: true });
  db.set(`boards/bOtherMain/automations/au2`, { runAs: B, createdBy: B, enabled: true });
  db.set(`boards/bOtherMain/presence/${A}`, { uid: A });
  db.set(`boards/bOtherMain/presence/${B}`, { uid: B });
  db.set(`boards/bOtherMain/webhooks/wh1`, { createdBy: A, url: 'https://example.com/hook' });
  db.set(`boards/bOtherMain/webhookSecrets/wh1`, { secret: 'shh' });
  db.set(`webhookDeliveries/del1`, { webhookId: 'wh1', boardId: 'bOtherMain', payload: '{}' });
  db.set(`boards/bOtherMain/incomingHooks/ih1`, { createdBy: A });
  db.set(`incomingHookIndex/hash1`, { boardId: 'bOtherMain', hookId: 'ih1' });
  db.set(`apiUsage/hook_ih1`, { calls: 1 });
  db.set(`apiIdempotency/hook_ih1_k`, { state: 'done' });
  db.set(`boards/bAOnly`, board(WS_OTHER, 'private', { [A]: 'owner' }));
  db.set(`boards/bOtherPriv`, board(WS_OTHER, 'private', { [B]: 'owner', [A]: 'viewer' }));
  db.set(
    `boards/bNoOwner`,
    board(WS_OTHER, 'private', { [A]: 'owner', [C]: 'viewer', [B]: 'editor' }),
  );
  db.set(`docs/docOtherPrivA`, board(WS_OTHER, 'private', { [A]: 'owner' }));
  db.set(`docs/docOtherShared`, board(WS_OTHER, 'shareable', { [B]: 'owner', [A]: 'editor' }));
  db.set(`docs/docOtherShared/presence/${A}`, { uid: A });
  db.set(`dashboards/dOtherNoOwner`, board(WS_OTHER, 'shareable', { [A]: 'owner', [C]: 'viewer' }));

  // --- the person's own rows
  db.set(`apiTokenIndex/h1`, { uid: A, tokenId: 'tok1' });
  db.set(`apiTokenIndex/h2`, { uid: B, tokenId: 'tokB' });
  db.set(`calendarFeedIndex/cf1`, { uid: A, feedId: 'feedA' });
  db.set(`calendarFeedIndex/cf2`, { uid: B, feedId: 'feedB' });
  db.set(`users/${A}/calendarFeeds/feedA`, { name: 'My work' });
  db.set(`mcpTokens/m1`, { uid: A });
  db.set(`mcpAuthRequests/r1`, { uid: A });
  db.set(`mcpAuthRequests/r2`, { uid: B });
  db.set(`apiUsage/${A}`, { calls: 3 });
  db.set(`apiUsage/tok1`, { calls: 2 });
  db.set(`apiUsage/${B}`, { calls: 9 });
  db.set(`mcpUsage/${A}`, { calls: 1 });
  db.set(`apiIdempotency/${A}_k1`, { state: 'done', body: '{}' });
  db.set(`apiIdempotency/${B}_k1`, { state: 'done', body: '{}' });
  // FRIENDS-1: A is friends with B (both sides), has asked C, and was asked by B.
  db.set(`users/${A}/friends/${B}`, { displayName: 'Blake', email: 'blake@example.com' });
  db.set(`users/${B}/friends/${A}`, { displayName: A_NAME, email: A_EMAIL });
  db.set(`users/${B}/friends/${C}`, { displayName: 'Casey', email: 'casey@example.com' });
  const KEY_AC = 'a'.repeat(64);
  const KEY_BA = 'b'.repeat(64);
  const KEY_BC = 'c'.repeat(64);
  db.set(`friendRequests/${A}_${C}`, {
    fromUid: A,
    toUid: C,
    outboxKey: KEY_AC,
    status: 'pending',
  });
  db.set(`friendRequests/${B}_${A}`, {
    fromUid: B,
    toUid: A,
    outboxKey: KEY_BA,
    status: 'pending',
  });
  // The senders' outboxes (A's row names C's email; B's rows name A and C), and a queued job of A's.
  db.set(`users/${A}/sentFriendRequests/${KEY_AC}`, { toEmail: 'casey@example.com' });
  db.set(`users/${B}/sentFriendRequests/${KEY_BA}`, { toEmail: A_EMAIL });
  db.set(`users/${B}/sentFriendRequests/${KEY_BC}`, { toEmail: 'casey@example.com' });
  db.set(`friendRequestJobs/jobA`, { fromUid: A, email: 'casey@example.com' });
  db.set(`friendRequestJobs/jobB`, { fromUid: B, email: 'casey@example.com' });
  // A declined the request from B (their marker), and C declined the one from A (marker + cooldown).
  db.set(`users/${A}/friendRequestStates/${B}_${A}`, { state: 'declined' });
  db.set(`users/${C}/friendRequestStates/${A}_${C}`, { state: 'declined' });
  db.set(`friendRequestCooldowns/${B}_${A}`, { fromUid: B, toUid: A });
  db.set(`friendRequestCooldowns/${A}_${C}`, { fromUid: A, toUid: C });
  db.set(`friendRequestCooldowns/${B}_${C}`, { fromUid: B, toUid: C });
  db.set(`friendRequests/${B}_${C}`, {
    fromUid: B,
    toUid: C,
    outboxKey: KEY_BC,
    status: 'pending',
  });
  db.set(`inbox/th1`, { senderUid: A, subject: 'Help' });
  db.set(`inbox/th1/messages/m1`, { text: 'hi' });
  db.set(`inboxNotes/th1`, { note: 'x' });
  db.set(`inboxAudit/th1/entries/e1`, { adminUid: B });
  db.set(`inbox/th2`, { senderUid: B, subject: 'Other' });
  db.set(`inboxLimits/${A}`, { updatedAt: 1 });
  db.set(`inboxLimits/${B}`, { updatedAt: 1 });
  return store;
}

/** The job document the callable would create and lock (phase `inbox`, `lockedAt` set). */
export function accountJob(store: FakeDeletionStore, over: Partial<JobState> = {}): JobState {
  const job: JobState = {
    kind: 'account',
    uid: A,
    email: A_EMAIL,
    workspaceId: null,
    transfers: [{ workspaceId: WS_SHARED, newOwnerUid: B }],
    deleteWorkspaces: [WS_DEL, WS_SOLO],
    status: 'running',
    phase: 'inbox',
    sub: {},
    runs: 0,
    errors: 0,
    lastError: null,
    counts: {},
    lockedAt: store.nowMs,
    notBefore: null,
    auditId: null,
    createdAt: store.nowMs,
    updatedAt: store.nowMs,
    ...over,
  };
  store.db.set(`deletionJobs/${ACCOUNT_JOB}`, job as unknown as Doc);
  // The callable locks before it creates the job's first slice: claims cleared, user disabled.
  const user = store.auth.get(job.uid);
  if (user && job.lockedAt !== null) {
    user.claims = {};
    user.disabled = true;
    user.refreshRevoked = true;
  }
  return job;
}

export interface TestLogger {
  info: (message: string, data?: Record<string, unknown>) => void;
  error: (message: string, data?: Record<string, unknown>) => void;
  lines: string[];
}

export function testLogger(): TestLogger {
  const lines: string[] = [];
  return {
    lines,
    info: (message, data) => void lines.push(JSON.stringify([message, data ?? null])),
    error: (message, data) => void lines.push(JSON.stringify([message, data ?? null])),
  };
}

export function depsFor(
  store: FakeDeletionStore,
  logger: TestLogger = testLogger(),
  over: Partial<DeletionDeps> = {},
): DeletionDeps {
  let n = 0;
  return {
    store,
    now: () => store.nowMs,
    logger,
    newId: () => `audit-${(n += 1)}`,
    ...over,
  };
}

export interface DriveResult {
  slices: number;
  crashes: number;
  outcome: 'gone' | 'failed' | 'stuck';
}

/**
 * Plays the platform: runs slices until the job is gone or failed. A job that is `sweep-pending` is
 * woken by the daily safety net after the clock passes `notBefore`. A slice that throws is a crash:
 * the platform retries it.
 */
export async function drive(
  store: FakeDeletionStore,
  jobId: string,
  deps: DeletionDeps,
  maxSlices = 5000,
): Promise<DriveResult> {
  let slices = 0;
  let crashes = 0;
  while (slices < maxSlices) {
    const job = store.db.get(`deletionJobs/${jobId}`);
    if (!job) return { slices, crashes, outcome: 'gone' };
    if (job.status === 'failed') return { slices, crashes, outcome: 'failed' };
    if (job.status === 'sweep-pending') {
      store.nowMs = Math.max(store.nowMs, job.notBefore as number) + 1;
      await runDeletionSafetyNet(store.safetyNet(), store.nowMs, { info() {}, error() {} });
      slices += 1;
      continue;
    }
    slices += 1;
    try {
      await runDeletionSlice(deps, jobId);
    } catch {
      crashes += 1;
    }
  }
  return { slices, crashes, outcome: 'stuck' };
}
