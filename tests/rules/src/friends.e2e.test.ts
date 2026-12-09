import { FRIEND_LIMITS, friendRequestId } from '@atrium/shared';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type * as FirebaseAdminAuth from 'firebase-admin/auth';
import type { CallableRequest } from 'firebase-functions/v2/https';
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
} from 'firebase/firestore';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AdminFriendsModule from '../../../functions/src/lib/admin-friends';
import type * as AdminModule from '../../../functions/src/lib/admin';
import type * as FriendsModule from '../../../functions/src/lib/friends';
import { createTestEnv } from './helpers';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';

/**
 * FRIENDS-1 end to end against the Firestore emulator: the real callables with the real Admin SDK
 * adapter (queries, transactions with reads before writes, Timestamps, notifications). Auth is a fake
 * with three approved accounts, one pending and one blocked, because `test:rules` starts no Auth
 * emulator. `sendFriendRequest` waits at least 1.2 seconds on purpose, so the callable is run only
 * a few times; the limits are checked through the logic with a clock that does not wait.
 */

const AUTH = {
  avery: { uid: 'avery', email: 'avery@example.com', name: 'Avery Quinn', acct: 'approved' },
  blake: { uid: 'blake', email: 'blake@example.com', name: 'Blake Rivera', acct: 'approved' },
  casey: { uid: 'casey', email: 'casey@example.com', name: 'Casey Moreno', acct: 'approved' },
  pat: { uid: 'pat', email: 'pat@example.com', name: 'Pat Pending', acct: undefined },
  bo: { uid: 'bo', email: 'bo@example.com', name: 'Bo Blocked', acct: 'blocked' },
} as const;
const users = Object.values(AUTH);

const record = (u: (typeof users)[number]) => ({
  uid: u.uid,
  email: u.email,
  emailVerified: true,
  displayName: u.name,
  photoURL: undefined,
  disabled: false,
  customClaims: u.acct ? { acct: u.acct } : {},
});

vi.mock('firebase-admin/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof FirebaseAdminAuth>()),
  getAuth: () => ({
    getUserByEmail: async (email: string) => {
      const u = users.find((x) => x.email === email);
      if (!u) throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
      return record(u);
    },
    getUser: async (uid: string) => {
      const u = users.find((x) => x.uid === uid);
      if (!u) throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
      return record(u);
    },
  }),
}));

type Callable = { run: (request: CallableRequest<unknown>) => Promise<unknown> };
let env: RulesTestEnvironment;
let send: Callable;
let respond: Callable;
let cancel: Callable;
let remove: Callable;
let adminModule: typeof AdminModule;
let adminFriends: typeof AdminFriendsModule;
let friends: typeof FriendsModule;

const call = (fn: Callable, who: (typeof users)[number], data: unknown) =>
  fn.run({
    data,
    auth: {
      uid: who.uid,
      token: {
        email: who.email,
        email_verified: true,
        name: who.name,
        ...(who.acct ? { acct: who.acct } : {}),
      },
    },
    rawRequest: {},
    acceptsStreaming: false,
  } as unknown as CallableRequest);

const refuses = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    return (error as { code: string }).code;
  }
  throw new Error('expected a refusal');
};

async function read(path: string): Promise<Record<string, unknown> | null> {
  let data: Record<string, unknown> | null = null;
  await env.withSecurityRulesDisabled(async (ctx) => {
    const snap = await getDoc(doc(ctx.firestore(), path));
    data = snap.exists() ? snap.data() : null;
  });
  return data;
}

async function count(path: string): Promise<number> {
  let n = 0;
  await env.withSecurityRulesDisabled(async (ctx) => {
    n = (await getDocs(collection(ctx.firestore(), path))).size;
  });
  return n;
}

beforeAll(async () => {
  process.env.GCLOUD_PROJECT = 'demo-atrium-rules';
  env = await createTestEnv();
  const pick = (module: Record<string, unknown>, name: string) => module[name] as Callable;
  send = pick(
    await import('../../../functions/src/callable/sendFriendRequest'),
    'sendFriendRequest',
  );
  respond = pick(
    await import('../../../functions/src/callable/respondFriendRequest'),
    'respondFriendRequest',
  );
  cancel = pick(
    await import('../../../functions/src/callable/cancelFriendRequest'),
    'cancelFriendRequest',
  );
  remove = pick(await import('../../../functions/src/callable/removeFriend'), 'removeFriend');
  adminModule = await import('../../../functions/src/lib/admin');
  adminFriends = await import('../../../functions/src/lib/admin-friends');
  friends = await import('../../../functions/src/lib/friends');
});
afterAll(async () => {
  await env.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    for (const u of users) {
      await setDoc(doc(fs, 'users', u.uid), { displayName: u.name, email: u.email });
    }
    // Avery picked her own name in Settings: friends see that one.
    await setDoc(
      doc(fs, 'users', 'avery'),
      { displayNameOverride: 'Ave Q', photoVersion: 7 },
      { merge: true },
    );
  });
});

const REQUEST = friendRequestId('avery', 'blake');
const keyOf = (email: string) => createHash('sha256').update(email).digest('hex');

/** What the trigger does for every queued job (the emulator run has no Functions emulator). */
async function deliver(): Promise<void> {
  const ids: string[] = [];
  await env.withSecurityRulesDisabled(async (ctx) => {
    const snap = await getDocs(collection(ctx.firestore(), 'friendRequestJobs'));
    snap.forEach((d) => ids.push(d.id));
  });
  const store = adminFriends.adminFriendsStore(adminModule.db());
  for (const id of ids) await friends.processFriendRequestJob(store, id);
}

/** The callable, then the trigger. */
async function sendAndDeliver(who: (typeof users)[number], email: string): Promise<unknown> {
  const out = await call(send, who, { email });
  await deliver();
  return out;
}

const asUser = (u: (typeof users)[number]) =>
  env.authenticatedContext(u.uid, { acct: 'approved' }).firestore();

/** Everything the sender can read about what they sent, as the rules allow it, normalized. */
async function senderView(u: (typeof users)[number], email: string) {
  const db = asUser(u);
  const rows = await assertSucceeds(getDocs(collection(db, 'users', u.uid, 'sentFriendRequests')));
  const row = rows.docs.find((d) => d.id === keyOf(email));
  const data = row?.data();
  return {
    rowCount: rows.size,
    row: row
      ? {
          idIsSha256: /^[0-9a-f]{64}$/.test(row.id),
          fields: Object.keys(data ?? {}).sort(),
          toEmailIsTheTypedOne: data?.toEmail === email,
          status: data?.status,
          lifetimeMs:
            (data?.expiresAt as Timestamp).toMillis() - (data?.createdAt as Timestamp).toMillis(),
        }
      : null,
  };
}

describe('friend callables against the emulator', () => {
  it('queues a job, then the trigger stores the request and rings the recipient bell', async () => {
    expect(await call(send, AUTH.avery, { email: 'Blake@Example.com' })).toEqual({ ok: true });
    // Right after the callable: the outbox row and the job, and nothing delivered yet.
    expect(await count('friendRequestJobs')).toBe(1);
    expect(await read(`friendRequests/${REQUEST}`)).toBeNull();
    expect(
      await read(`users/avery/sentFriendRequests/${keyOf('blake@example.com')}`),
    ).toMatchObject({ toEmail: 'blake@example.com', status: 'pending' });
    await deliver();
    expect(await count('friendRequestJobs')).toBe(0);
    const stored = await read(`friendRequests/${REQUEST}`);
    expect(stored).toMatchObject({
      fromUid: 'avery',
      toUid: 'blake',
      fromName: 'Ave Q',
      outboxKey: keyOf('blake@example.com'),
      status: 'pending',
    });
    expect(stored).not.toHaveProperty('toEmail');
    const created = (stored?.createdAt as Timestamp).toMillis();
    const expires = (stored?.expiresAt as Timestamp).toMillis();
    expect(expires - created).toBe(FRIEND_LIMITS.requestExpiryMs);
    expect(await count('users/blake/notifications')).toBe(1);
    expect(await count('users/avery/notifications')).toBe(0);
  });

  it('writes an outbox row for unknown, pending and blocked emails and delivers nothing; none for your own', async () => {
    for (const email of [
      'nobody@example.com',
      'pat@example.com',
      'bo@example.com',
      'avery@example.com',
    ]) {
      expect(await sendAndDeliver(AUTH.avery, email)).toEqual({ ok: true });
    }
    expect(await count('users/avery/sentFriendRequests')).toBe(3);
    expect(await count('friendRequests')).toBe(0);
    expect(await count('friendRequestJobs')).toBe(0);
    expect(await count('users/pat/notifications')).toBe(0);
    expect(await count('users/bo/notifications')).toBe(0);
  });

  it('refuses a caller who is not approved, and a malformed email', async () => {
    expect(await refuses(call(send, AUTH.pat, { email: 'blake@example.com' }))).toBe(
      'permission-denied',
    );
    expect(await refuses(call(send, AUTH.avery, { email: 'not-an-email' }))).toBe(
      'invalid-argument',
    );
  });

  it('the sender cannot tell an unknown email, a non-approved account, an approved one, or one that declined', async () => {
    // (d) needs blake to decline first, then the sender cancels and asks again.
    await sendAndDeliver(AUTH.avery, 'blake@example.com');
    await call(respond, AUTH.blake, { requestId: REQUEST, accept: false });
    await call(cancel, AUTH.avery, { key: keyOf('blake@example.com') });
    const cases = [
      'nobody@example.com',
      'pat@example.com',
      'casey@example.com',
      'blake@example.com',
    ];
    const responses: unknown[] = [];
    for (const email of cases) responses.push(await sendAndDeliver(AUTH.avery, email));
    expect(responses).toEqual(cases.map(() => ({ ok: true })));

    // Same outbox row for every case.
    const views = [];
    for (const email of cases) views.push((await senderView(AUTH.avery, email)).row);
    for (const v of views) expect(v).toEqual(views[0]);
    expect(views[0]).toEqual({
      idIsSha256: true,
      fields: ['createdAt', 'expiresAt', 'status', 'toEmail'],
      toEmailIsTheTypedOne: true,
      status: 'pending',
      lifetimeMs: FRIEND_LIMITS.requestExpiryMs,
    });
    expect((await senderView(AUTH.avery, 'x@example.com')).rowCount).toBe(4);

    // The sender cannot read any delivered request, by id or by query, whether or not one exists.
    const db = asUser(AUTH.avery);
    await assertFails(getDoc(doc(db, 'friendRequests', friendRequestId('avery', 'casey'))));
    await assertFails(getDoc(doc(db, 'friendRequests', friendRequestId('avery', 'nobody'))));
    await assertFails(
      getDocs(query(collection(db, 'friendRequests'), where('fromUid', '==', 'avery'))),
    );
    await assertFails(
      getDocs(query(collection(db, 'friendRequests'), where('toUid', '==', 'casey'))),
    );
    // The real recipient does read theirs.
    await assertSucceeds(
      getDocs(
        query(collection(asUser(AUTH.casey), 'friendRequests'), where('toUid', '==', 'casey')),
      ),
    );
    // Delivery itself differed (that is the point): only the approved, not-declined ones exist.
    expect(await read(`friendRequests/${friendRequestId('avery', 'casey')}`)).not.toBeNull();
    expect(await read(`friendRequests/${friendRequestId('avery', 'blake')}`)).toBeNull();
  });

  it('cancel and ask again leaves the same Sent row for an unknown email and for a real account', async () => {
    for (const email of ['nobody@example.com', 'casey@example.com']) {
      await sendAndDeliver(AUTH.avery, email);
      const first = await senderView(AUTH.avery, email);
      expect(await call(cancel, AUTH.avery, { key: keyOf(email) })).toEqual({ ok: true });
      expect((await senderView(AUTH.avery, email)).row).toBeNull();
      await sendAndDeliver(AUTH.avery, email);
      expect(await senderView(AUTH.avery, email)).toEqual(first);
    }
    expect(await count('users/casey/notifications')).toBe(1); // one bell, however often they ask
  });

  it('accept creates both friend docs from the effective identity and clears the Sent row', async () => {
    await sendAndDeliver(AUTH.avery, 'blake@example.com');
    expect(await call(respond, AUTH.blake, { requestId: REQUEST, accept: true })).toEqual({
      status: 'accepted',
    });
    expect(await read('users/blake/friends/avery')).toMatchObject({
      displayName: 'Ave Q',
      email: 'avery@example.com',
    });
    expect((await read('users/blake/friends/avery'))?.photoURL).toContain('/avatar/avery?v=7');
    expect(await read('users/avery/friends/blake')).toMatchObject({
      displayName: 'Blake Rivera',
      email: 'blake@example.com',
    });
    expect((await read(`friendRequests/${REQUEST}`))?.status).toBe('accepted');
    expect(await count('users/avery/sentFriendRequests')).toBe(0);
    expect(await refuses(call(respond, AUTH.blake, { requestId: REQUEST, accept: false }))).toBe(
      'not-found',
    );
    expect(await count('users/blake/friends')).toBe(1);
  });

  it('only the recipient answers; the sender and a stranger get the same refusal', async () => {
    await sendAndDeliver(AUTH.avery, 'blake@example.com');
    const bySender = await refuses(call(respond, AUTH.avery, { requestId: REQUEST, accept: true }));
    const byStranger = await refuses(
      call(respond, AUTH.casey, { requestId: REQUEST, accept: true }),
    );
    expect(bySender).toBe('not-found');
    expect(byStranger).toBe('not-found');
    expect((await read(`friendRequests/${REQUEST}`))?.status).toBe('pending');
    expect(await count('users/avery/friends')).toBe(0);
  });

  it('decline changes nothing the sender can read and records the decline server-side only', async () => {
    await sendAndDeliver(AUTH.avery, 'blake@example.com');
    const before = await read(`friendRequests/${REQUEST}`);
    const outboxBefore = await senderView(AUTH.avery, 'blake@example.com');
    expect(await call(respond, AUTH.blake, { requestId: REQUEST, accept: false })).toEqual({
      status: 'declined',
    });
    expect(await count('users/avery/friends')).toBe(0);
    expect(await read(`friendRequests/${REQUEST}`)).toEqual(before);
    expect(await senderView(AUTH.avery, 'blake@example.com')).toEqual(outboxBefore);
    const marker = await read(`users/blake/friendRequestStates/${REQUEST}`);
    expect(marker?.state).toBe('declined');
    const cooldown = await read(`friendRequestCooldowns/${REQUEST}`);
    const until = (cooldown?.cooldownUntil as Timestamp).toMillis() - Date.now();
    expect(until).toBeGreaterThan(FRIEND_LIMITS.resendCooldownMs - 60_000);
    expect(cooldown?.lastNotifiedAt).toBeTruthy();
    expect(await read(`users/avery/friendRequestStates/${REQUEST}`)).toBeNull();
    expect(await refuses(call(respond, AUTH.blake, { requestId: REQUEST, accept: true }))).toBe(
      'not-found',
    );
    // Taking it back removes the request and the marker, but not the cooldown.
    expect(await call(cancel, AUTH.avery, { key: keyOf('blake@example.com') })).toEqual({
      ok: true,
    });
    expect(await read(`friendRequests/${REQUEST}`)).toBeNull();
    expect(await read(`users/blake/friendRequestStates/${REQUEST}`)).toBeNull();
    expect(await read(`friendRequestCooldowns/${REQUEST}`)).not.toBeNull();
    // Asking again inside the cooldown: the sender sees a new row, nothing is delivered or rung.
    await sendAndDeliver(AUTH.avery, 'blake@example.com');
    expect((await senderView(AUTH.avery, 'blake@example.com')).row).not.toBeNull();
    expect(await read(`friendRequests/${REQUEST}`)).toBeNull();
    expect(await count('users/blake/notifications')).toBe(1);
  });

  it('a request to someone who already asked you is an accept (even after you declined); cancel and remove work', async () => {
    await sendAndDeliver(AUTH.blake, 'avery@example.com');
    const incoming = friendRequestId('blake', 'avery');
    await call(respond, AUTH.avery, { requestId: incoming, accept: false });
    expect(await read(`users/avery/friendRequestStates/${incoming}`)).not.toBeNull();
    await sendAndDeliver(AUTH.avery, 'blake@example.com');
    expect(await count('users/avery/friends')).toBe(1);
    expect(await count('users/blake/friends')).toBe(1);
    expect((await read(`friendRequests/${incoming}`))?.status).toBe('accepted');
    expect(await read(`users/avery/friendRequestStates/${incoming}`)).toBeNull();
    expect(await count('users/avery/sentFriendRequests')).toBe(0);
    expect(await count('users/blake/sentFriendRequests')).toBe(0);
    expect(await call(remove, AUTH.blake, { friendUid: 'avery' })).toEqual({ ok: true });
    expect(await count('users/avery/friends')).toBe(0);
    expect(await count('users/blake/friends')).toBe(0);
    expect(await call(remove, AUTH.blake, { friendUid: 'avery' })).toEqual({ ok: true });
    await sendAndDeliver(AUTH.avery, 'casey@example.com');
    const toCasey = friendRequestId('avery', 'casey');
    expect(await read(`friendRequests/${toCasey}`)).not.toBeNull();
    await call(cancel, AUTH.avery, { key: keyOf('casey@example.com') });
    expect(await read(`friendRequests/${toCasey}`)).toBeNull();
  });

  it('refuses paths and uids that are not plain ids', async () => {
    expect(await refuses(call(remove, AUTH.avery, { friendUid: 'blake/friends' }))).toBe(
      'invalid-argument',
    );
    expect(
      await refuses(call(respond, AUTH.blake, { requestId: 'avery_blake/x', accept: true })),
    ).toBe('invalid-argument');
    expect(await refuses(call(cancel, AUTH.avery, { key: 'avery_blake' }))).toBe(
      'invalid-argument',
    );
  });
});

describe('friend limits against the emulator', () => {
  const callerOf = (u: (typeof users)[number]) => ({
    uid: u.uid,
    email: u.email,
    emailVerified: true,
    displayName: u.name,
    photoURL: null,
  });

  it('allows ten requests an hour, then refuses with the same error for any email', async () => {
    const store = adminFriends.adminFriendsStore(adminModule.db());
    const now = Date.now();
    for (let i = 0; i < FRIEND_LIMITS.requestsPerHour; i += 1) {
      await friends.sendFriendRequest(store, callerOf(AUTH.avery), `nobody${i}@example.com`, now);
    }
    for (const email of ['blake@example.com', 'nobody@example.com']) {
      await expect(
        friends.sendFriendRequest(store, callerOf(AUTH.avery), email, now),
      ).rejects.toMatchObject({ code: 'resource-exhausted' });
    }
    await expect(
      friends.sendFriendRequest(store, callerOf(AUTH.avery), 'blake@example.com', now + 3_700_000),
    ).resolves.toEqual({ ok: true });
  });

  it('refuses at 20 waiting, counting unknown emails like real ones and only the live rows', async () => {
    const store = adminFriends.adminFriendsStore(adminModule.db());
    const now = Date.now();
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (let i = 0; i < FRIEND_LIMITS.maxOutgoingPending; i += 1) {
        await setDoc(
          doc(ctx.firestore(), 'users', 'avery', 'sentFriendRequests', keyOf(`u${i}@x.io`)),
          {
            toEmail: `u${i}@x.io`,
            status: 'pending',
            createdAt: Timestamp.fromMillis(now),
            expiresAt: Timestamp.fromMillis(now + 86_400_000),
          },
        );
      }
    });
    for (const email of ['blake@example.com', 'nobody@example.com']) {
      await expect(
        friends.sendFriendRequest(store, callerOf(AUTH.avery), email, now),
      ).rejects.toMatchObject({ code: 'failed-precondition' });
    }
    // Three weeks later all twenty have expired, so they no longer count.
    await expect(
      friends.sendFriendRequest(
        store,
        callerOf(AUTH.avery),
        'blake@example.com',
        now + 21 * 86_400_000,
      ),
    ).resolves.toEqual({ ok: true });
  });

  it('refreshes the friend docs when a name changes, and only the ones that differ', async () => {
    await sendAndDeliver(AUTH.avery, 'blake@example.com');
    await call(respond, AUTH.blake, { requestId: REQUEST, accept: true });
    const store = adminFriends.adminFriendSyncStore(adminModule.db());
    const renamed = {
      ...callerOf(AUTH.avery),
      identity: { displayNameOverride: 'Avery Q.', photoVersion: 7 },
    };
    expect(await friends.syncFriendProfiles(store, renamed)).toBe(1);
    expect((await read('users/blake/friends/avery'))?.displayName).toBe('Avery Q.');
    expect((await read('users/avery/friends/blake'))?.displayName).toBe('Blake Rivera');
    expect(await friends.syncFriendProfiles(store, renamed)).toBe(0);
  });
});
