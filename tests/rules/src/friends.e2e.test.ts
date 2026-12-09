import { FRIEND_LIMITS, friendRequestId } from '@atrium/shared';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type * as FirebaseAdminAuth from 'firebase-admin/auth';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { Timestamp, collection, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as AdminFriendsModule from '../../../functions/src/lib/admin-friends';
import type * as AdminModule from '../../../functions/src/lib/admin';
import type * as FriendsModule from '../../../functions/src/lib/friends';
import { createTestEnv } from './helpers';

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

describe('friend callables against the emulator', () => {
  it('stores a request, rings the recipient bell and answers { ok: true }', async () => {
    expect(await call(send, AUTH.avery, { email: 'Blake@Example.com' })).toEqual({ ok: true });
    const stored = await read(`friendRequests/${REQUEST}`);
    expect(stored).toMatchObject({
      fromUid: 'avery',
      toUid: 'blake',
      fromName: 'Ave Q',
      status: 'pending',
    });
    const created = (stored?.createdAt as Timestamp).toMillis();
    const expires = (stored?.expiresAt as Timestamp).toMillis();
    expect(expires - created).toBe(FRIEND_LIMITS.requestExpiryMs);
    expect(await count('users/blake/notifications')).toBe(1);
    expect(await count('users/avery/notifications')).toBe(0);
  });

  it('answers the same and stores nothing for unknown, pending, blocked and own emails', async () => {
    for (const email of [
      'nobody@example.com',
      'pat@example.com',
      'bo@example.com',
      'avery@example.com',
    ]) {
      expect(await call(send, AUTH.avery, { email })).toEqual({ ok: true });
    }
    expect(await count('friendRequests')).toBe(0);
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

  it('accept creates both friend docs from the effective identity, atomically with the request', async () => {
    await call(send, AUTH.avery, { email: 'blake@example.com' });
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
    // A second answer finds the request closed and changes nothing.
    expect(await refuses(call(respond, AUTH.blake, { requestId: REQUEST, accept: false }))).toBe(
      'not-found',
    );
    expect(await count('users/blake/friends')).toBe(1);
  });

  it('only the recipient answers; the sender and a stranger get the same refusal', async () => {
    await call(send, AUTH.avery, { email: 'blake@example.com' });
    const bySender = await refuses(call(respond, AUTH.avery, { requestId: REQUEST, accept: true }));
    const byStranger = await refuses(
      call(respond, AUTH.casey, { requestId: REQUEST, accept: true }),
    );
    expect(bySender).toBe('not-found');
    expect(byStranger).toBe('not-found');
    expect((await read(`friendRequests/${REQUEST}`))?.status).toBe('pending');
    expect(await count('users/avery/friends')).toBe(0);
  });

  it('decline leaves the request as the sender sees it and records the decline server-side only', async () => {
    await call(send, AUTH.avery, { email: 'blake@example.com' });
    const before = await read(`friendRequests/${REQUEST}`);
    expect(await call(respond, AUTH.blake, { requestId: REQUEST, accept: false })).toEqual({
      status: 'declined',
    });
    expect(await count('users/avery/friends')).toBe(0);
    // Sender-visible data is identical before and after the decline.
    expect(await read(`friendRequests/${REQUEST}`)).toEqual(before);
    expect((await read(`friendRequests/${REQUEST}`))?.status).toBe('pending');
    // The recipient's marker and the server-only cooldown.
    const marker = await read(`users/blake/friendRequestStates/${REQUEST}`);
    expect(marker?.state).toBe('declined');
    expect((marker?.expiresAt as Timestamp).toMillis()).toBe(
      (before?.expiresAt as Timestamp).toMillis(),
    );
    const cooldown = await read(`friendRequestCooldowns/${REQUEST}`);
    const left = (cooldown?.expiresAt as Timestamp).toMillis() - Date.now();
    expect(left).toBeGreaterThan(FRIEND_LIMITS.resendCooldownMs - 60_000);
    expect(await read(`users/avery/friendRequestStates/${REQUEST}`)).toBeNull();
    // Answering again finds it closed.
    expect(await refuses(call(respond, AUTH.blake, { requestId: REQUEST, accept: true }))).toBe(
      'not-found',
    );
    // Taking it back removes the request and the marker, but not the cooldown.
    expect(await call(cancel, AUTH.avery, { requestId: REQUEST })).toEqual({ ok: true });
    expect(await read(`friendRequests/${REQUEST}`)).toBeNull();
    expect(await read(`users/blake/friendRequestStates/${REQUEST}`)).toBeNull();
    expect(await read(`friendRequestCooldowns/${REQUEST}`)).not.toBeNull();
    // Asking again inside the cooldown answers the same and stores nothing new.
    expect(await call(send, AUTH.avery, { email: 'blake@example.com' })).toEqual({ ok: true });
    expect(await read(`friendRequests/${REQUEST}`)).toBeNull();
    expect(await count('users/blake/notifications')).toBe(1);
  });

  it('a request to someone who already asked you is an accept; cancel and remove work', async () => {
    await call(send, AUTH.blake, { email: 'avery@example.com' });
    await call(send, AUTH.avery, { email: 'blake@example.com' });
    expect(await count('users/avery/friends')).toBe(1);
    expect(await count('users/blake/friends')).toBe(1);
    expect((await read(`friendRequests/${friendRequestId('blake', 'avery')}`))?.status).toBe(
      'accepted',
    );
    // Either side removes: both docs go, nothing is said, a second call is a no-op.
    expect(await call(remove, AUTH.blake, { friendUid: 'avery' })).toEqual({ ok: true });
    expect(await count('users/avery/friends')).toBe(0);
    expect(await count('users/blake/friends')).toBe(0);
    expect(await call(remove, AUTH.blake, { friendUid: 'avery' })).toEqual({ ok: true });
    // The sender takes back a pending request.
    await call(send, AUTH.avery, { email: 'casey@example.com' });
    const toCasey = friendRequestId('avery', 'casey');
    expect(await read(`friendRequests/${toCasey}`)).not.toBeNull();
    await call(cancel, AUTH.avery, { requestId: toCasey });
    expect(await read(`friendRequests/${toCasey}`)).toBeNull();
  });

  it('refuses paths and uids that are not plain ids', async () => {
    expect(await refuses(call(remove, AUTH.avery, { friendUid: 'blake/friends' }))).toBe(
      'invalid-argument',
    );
    expect(
      await refuses(call(respond, AUTH.blake, { requestId: 'avery_blake/x', accept: true })),
    ).toBe('invalid-argument');
  });
});

describe('friend limits against the emulator (logic with a clock that does not wait)', () => {
  const deps = (nowMs: number) => ({ now: () => nowMs, sleep: () => Promise.resolve() });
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
      await friends.sendFriendRequest(
        store,
        callerOf(AUTH.avery),
        `nobody${i}@example.com`,
        deps(now),
      );
    }
    for (const email of ['blake@example.com', 'nobody@example.com']) {
      await expect(
        friends.sendFriendRequest(store, callerOf(AUTH.avery), email, deps(now)),
      ).rejects.toMatchObject({ code: 'resource-exhausted' });
    }
    // An hour later the person can send again.
    await expect(
      friends.sendFriendRequest(
        store,
        callerOf(AUTH.avery),
        'blake@example.com',
        deps(now + 3_700_000),
      ),
    ).resolves.toEqual({ ok: true });
  });

  it('refuses at 20 pending requests, counting only the live ones, for any email', async () => {
    const store = adminFriends.adminFriendsStore(adminModule.db());
    const now = Date.now();
    await env.withSecurityRulesDisabled(async (ctx) => {
      for (let i = 0; i < FRIEND_LIMITS.maxOutgoingPending; i += 1) {
        await setDoc(doc(ctx.firestore(), 'friendRequests', `avery_x${i}`), {
          fromUid: 'avery',
          toUid: `x${i}`,
          fromName: 'Avery Quinn',
          fromPhotoURL: null,
          status: 'pending',
          createdAt: Timestamp.fromMillis(now),
          expiresAt: Timestamp.fromMillis(now + 86_400_000),
        });
      }
    });
    for (const email of ['blake@example.com', 'nobody@example.com']) {
      await expect(
        friends.sendFriendRequest(store, callerOf(AUTH.avery), email, deps(now)),
      ).rejects.toMatchObject({ code: 'failed-precondition' });
    }
    // Three weeks later all twenty have expired, so they no longer count.
    await expect(
      friends.sendFriendRequest(
        store,
        callerOf(AUTH.avery),
        'blake@example.com',
        deps(now + 21 * 86_400_000),
      ),
    ).resolves.toEqual({ ok: true });
  });

  it('refreshes the friend docs when a name changes, and only the ones that differ', async () => {
    await call(send, AUTH.avery, { email: 'blake@example.com' });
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
