import { FRIEND_LIMITS, friendRequestId } from '@atrium/shared';
import type { HttpsError } from 'firebase-functions/v2/https';
import { describe, expect, it } from 'vitest';
import {
  MIN_SEND_DURATION_MS,
  cancelFriendRequest,
  removeFriend,
  respondFriendRequest,
  sendFriendRequest,
  syncFriendProfiles,
  type FriendAccount,
  type FriendProfile,
  type FriendSyncStore,
  type FriendsStore,
  type FriendsTx,
  type RequestDoc,
  type SendDeps,
} from './friends';
import type { Actor } from './membership';

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

const AVERY = 'uid-avery';
const BLAKE = 'uid-blake';
const CASEY = 'uid-casey';

const profile = (name: string, email: string): FriendProfile => ({
  displayName: name,
  photoURL: null,
  email,
});

const actor = (uid: string, name: string, email: string, over: Partial<Actor> = {}): Actor => ({
  uid,
  email,
  emailVerified: true,
  displayName: name,
  photoURL: null,
  ...over,
});
const avery = actor(AVERY, 'Avery Quinn', 'avery@example.com');
const blake = actor(BLAKE, 'Blake Rivera', 'blake@example.com');

/** In-memory store. Enforces Firestore's rule that every read of a transaction comes before a write. */
class FakeStore implements FriendsStore {
  accounts = new Map<string, FriendAccount>(); // by uid; only approved accounts are listed here
  emails = new Map<string, string>(); // email -> uid (approved only)
  requests = new Map<string, RequestDoc>();
  declined = new Map<string, number>(); // recipient marker `${toUid}/${requestId}` -> expiry
  cooldowns = new Map<string, number>(); // server-only: requestId -> end of the cooldown
  friends = new Map<string, { profile: FriendProfile; sinceMs: number }>(); // `${uid}/${friend}`
  claims = new Map<string, number[]>();
  notified: RequestDoc[] = [];
  lookups = 0;
  failLookup = false;
  failTransaction = false;
  failNotify = false;

  addAccount(uid: string, p: FriendProfile): void {
    this.accounts.set(uid, { uid, profile: p });
    this.emails.set(p.email, uid);
  }
  friendCount(uid: string): number {
    return [...this.friends.keys()].filter((k) => k.startsWith(`${uid}/`)).length;
  }

  findApprovedByEmail(email: string) {
    this.lookups += 1;
    if (this.failLookup) return Promise.reject(new Error('auth down'));
    const uid = this.emails.get(email);
    return Promise.resolve(uid ? (this.accounts.get(uid) ?? null) : null);
  }
  getApproved(uid: string) {
    return Promise.resolve(this.accounts.get(uid) ?? null);
  }
  claimRequest(uid: string, nowMs: number, limit: number, windowMs: number) {
    const recent = (this.claims.get(uid) ?? []).filter((t) => t > nowMs - windowMs);
    if (recent.length >= limit) return Promise.resolve(false);
    this.claims.set(uid, [...recent, nowMs]);
    return Promise.resolve(true);
  }
  countFriends(uid: string, limit: number) {
    return Promise.resolve(Math.min(this.friendCount(uid), limit));
  }
  countOutgoingPending(uid: string, nowMs: number, limit: number) {
    const n = [...this.requests.values()].filter(
      (r) => r.fromUid === uid && r.status === 'pending' && r.expiresAtMs > nowMs,
    ).length;
    return Promise.resolve(Math.min(n, limit));
  }
  getRequest(id: string) {
    return Promise.resolve(this.requests.get(id) ?? null);
  }
  async transaction<T>(fn: (tx: FriendsTx) => Promise<T>): Promise<T> {
    if (this.failTransaction) throw new Error('firestore down');
    let wrote = false;
    const readOnly = () => {
      if (wrote) throw new Error('a read came after a write in the transaction');
    };
    const staged: Array<() => void> = [];
    const write = (apply: () => void) => {
      wrote = true;
      staged.push(apply);
    };
    const tx: FriendsTx = {
      getRequest: (id) => {
        readOnly();
        return Promise.resolve(this.requests.get(id) ?? null);
      },
      listOutgoingPending: (uid, limit) => {
        readOnly();
        return Promise.resolve(
          [...this.requests.values()]
            .filter((r) => r.fromUid === uid && r.status === 'pending')
            .slice(0, limit),
        );
      },
      hasFriend: (uid, friendUid) => {
        readOnly();
        return Promise.resolve(this.friends.has(`${uid}/${friendUid}`));
      },
      countFriends: (uid, limit) => {
        readOnly();
        return Promise.resolve(Math.min(this.friendCount(uid), limit));
      },
      isDeclined: (toUid, requestId) => {
        readOnly();
        return Promise.resolve(this.declined.has(`${toUid}/${requestId}`));
      },
      getCooldownUntil: (requestId) => {
        readOnly();
        return Promise.resolve(this.cooldowns.get(requestId) ?? null);
      },
      setRequest: (doc) =>
        write(() => {
          this.requests.set(doc.id, { ...doc });
          this.declined.delete(`${doc.toUid}/${doc.id}`);
        }),
      recordDecline: (r, cooldownUntilMs) =>
        write(() => {
          this.declined.set(`${r.toUid}/${r.id}`, r.expiresAtMs);
          this.cooldowns.set(r.id, cooldownUntilMs);
        }),
      closeRequest: (id, status, expiresAtMs) =>
        write(() => {
          const r = this.requests.get(id);
          if (!r) throw new Error('closing a request that does not exist');
          this.requests.set(id, { ...r, status, expiresAtMs });
        }),
      deleteRequest: (r) =>
        write(() => {
          this.requests.delete(r.id);
          this.declined.delete(`${r.toUid}/${r.id}`);
        }),
      setFriend: (uid, friendUid, p, sinceMs) =>
        write(() => this.friends.set(`${uid}/${friendUid}`, { profile: p, sinceMs })),
      deleteFriend: (uid, friendUid) => write(() => this.friends.delete(`${uid}/${friendUid}`)),
    };
    const result = await fn(tx);
    staged.forEach((apply) => apply());
    return result;
  }
  notifyRequest(request: RequestDoc) {
    if (this.failNotify) return Promise.reject(new Error('notify down'));
    this.notified.push(request);
    return Promise.resolve();
  }
}

/** A clock the test controls: `sleep` moves time forward, store calls take no time. */
const clock = (): SendDeps & { elapsed(): number } => {
  let t = NOW;
  return {
    now: () => t,
    sleep: (ms) => {
      t += ms;
      return Promise.resolve();
    },
    elapsed: () => t - NOW,
  };
};

const world = (): FakeStore => {
  const s = new FakeStore();
  s.addAccount(AVERY, profile('Avery Quinn', 'avery@example.com'));
  s.addAccount(BLAKE, profile('Blake Rivera', 'blake@example.com'));
  s.addAccount(CASEY, profile('Casey Moreno', 'casey@example.com'));
  return s;
};

const code = async (p: Promise<unknown>): Promise<{ code: string; reason?: string } | null> => {
  try {
    await p;
    return null;
  } catch (error) {
    const e = error as HttpsError;
    return { code: e.code, reason: (e.details as { reason?: string } | undefined)?.reason };
  }
};

const send = (store: FriendsStore, who: Actor, email: string, deps: SendDeps = clock()) =>
  sendFriendRequest(store, who, email, deps);

describe('sendFriendRequest: one answer for every email', () => {
  it('stores a request for an approved account and tells the recipient', async () => {
    const s = world();
    const out = await send(s, avery, 'blake@example.com');
    expect(out).toEqual({ ok: true });
    const stored = s.requests.get(friendRequestId(AVERY, BLAKE));
    expect(stored).toMatchObject({
      fromUid: AVERY,
      toUid: BLAKE,
      fromName: 'Avery Quinn',
      toEmail: 'blake@example.com',
      status: 'pending',
      createdAtMs: NOW,
      expiresAtMs: NOW + 14 * DAY,
    });
    expect(s.notified).toHaveLength(1);
    expect(s.notified[0]?.toUid).toBe(BLAKE);
  });

  it('answers the same and stores nothing for an unknown email, yourself, a non-approved account and a friend', async () => {
    const s = world();
    s.friends.set(`${AVERY}/${CASEY}`, {
      profile: profile('Casey', 'casey@example.com'),
      sinceMs: 1,
    });
    s.friends.set(`${CASEY}/${AVERY}`, {
      profile: profile('Avery', 'avery@example.com'),
      sinceMs: 1,
    });
    // A pending or blocked account is simply not in the approved list the store searches.
    const answers = [];
    for (const email of [
      'nobody@example.com',
      'avery@example.com',
      'pending@example.com',
      'casey@example.com',
    ]) {
      answers.push(await send(s, avery, email));
    }
    expect(answers).toEqual([{ ok: true }, { ok: true }, { ok: true }, { ok: true }]);
    expect(s.requests.size).toBe(0);
    expect(s.notified).toHaveLength(0);
    expect(s.friendCount(AVERY)).toBe(1);
  });

  it('takes the same time whether or not the account exists', async () => {
    const known = clock();
    const unknown = clock();
    await send(world(), avery, 'blake@example.com', known);
    await send(world(), avery, 'nobody@example.com', unknown);
    expect(known.elapsed()).toBe(MIN_SEND_DURATION_MS);
    expect(unknown.elapsed()).toBe(MIN_SEND_DURATION_MS);
  });

  it('does not tell when storing fails, when the lookup fails or when the bell fails', async () => {
    const lookupDown = world();
    lookupDown.failLookup = true;
    expect(await send(lookupDown, avery, 'blake@example.com')).toEqual({ ok: true });
    const txDown = world();
    txDown.failTransaction = true;
    expect(await send(txDown, avery, 'blake@example.com')).toEqual({ ok: true });
    const bellDown = world();
    bellDown.failNotify = true;
    expect(await send(bellDown, avery, 'blake@example.com')).toEqual({ ok: true });
    expect(bellDown.requests.size).toBe(1);
  });

  it('does nothing again for a request already waiting', async () => {
    const s = world();
    await send(s, avery, 'blake@example.com');
    const later = clock();
    await sendFriendRequest(s, avery, 'blake@example.com', { ...later, now: () => NOW + DAY });
    expect(s.requests.get(friendRequestId(AVERY, BLAKE))?.createdAtMs).toBe(NOW);
    expect(s.notified).toHaveLength(1);
  });

  it('treats a request to someone who already asked you as an accept', async () => {
    const s = world();
    await send(s, blake, 'avery@example.com');
    expect(s.notified).toHaveLength(1);
    const out = await send(s, avery, 'blake@example.com');
    expect(out).toEqual({ ok: true });
    expect(s.friends.get(`${AVERY}/${BLAKE}`)?.profile.displayName).toBe('Blake Rivera');
    expect(s.friends.get(`${BLAKE}/${AVERY}`)?.profile.displayName).toBe('Avery Quinn');
    expect(s.requests.get(friendRequestId(BLAKE, AVERY))?.status).toBe('accepted');
    expect(s.requests.has(friendRequestId(AVERY, BLAKE))).toBe(false);
    expect(s.notified).toHaveLength(1); // no new bell for an accept
  });

  it('keeps a declined request out for 7 days (cancel does not skip it) and allows a new one after that', async () => {
    const s = world();
    await send(s, avery, 'blake@example.com');
    const id = friendRequestId(AVERY, BLAKE);
    const before = { ...s.requests.get(id)! };
    await respondFriendRequest(
      s,
      actor(BLAKE, 'Blake Rivera', 'blake@example.com'),
      { requestId: id, accept: false },
      NOW + DAY,
    );
    // The sender still sees the very same request.
    expect(s.requests.get(id)).toEqual(before);
    // Inside the cooldown: nothing new, same answer.
    expect(
      await sendFriendRequest(s, avery, 'blake@example.com', {
        ...clock(),
        now: () => NOW + 3 * DAY,
      }),
    ).toEqual({ ok: true });
    expect(s.requests.get(id)).toEqual(before);
    expect(s.notified).toHaveLength(1);
    // Taking the request back does not shorten the cooldown.
    await cancelFriendRequest(s, avery, id);
    await sendFriendRequest(s, avery, 'blake@example.com', {
      ...clock(),
      now: () => NOW + 4 * DAY,
    });
    expect(s.requests.has(id)).toBe(false);
    expect(s.notified).toHaveLength(1);
    // After the cooldown: a fresh pending request, a new bell and no stale decline marker.
    await sendFriendRequest(s, avery, 'blake@example.com', {
      ...clock(),
      now: () => NOW + 9 * DAY,
    });
    const again = s.requests.get(id);
    expect(again?.status).toBe('pending');
    expect(again?.createdAtMs).toBe(NOW + 9 * DAY);
    expect(s.declined.has(`${BLAKE}/${id}`)).toBe(false);
    expect(s.notified).toHaveLength(2);
  });

  it('a declined request that expired can be asked again once the cooldown is over', async () => {
    const s = world();
    await send(s, avery, 'blake@example.com');
    const id = friendRequestId(AVERY, BLAKE);
    await respondFriendRequest(s, blake, { requestId: id, accept: false }, NOW + DAY);
    // Day 8: the cooldown is over but the old request still looks pending to the sender.
    await sendFriendRequest(s, avery, 'blake@example.com', {
      ...clock(),
      now: () => NOW + 8 * DAY,
    });
    expect(s.requests.get(id)?.createdAtMs).toBe(NOW);
    // Day 15: it expired, so a new one is stored and the recipient sees it again.
    await sendFriendRequest(s, avery, 'blake@example.com', {
      ...clock(),
      now: () => NOW + 15 * DAY,
    });
    expect(s.requests.get(id)?.createdAtMs).toBe(NOW + 15 * DAY);
    expect(s.declined.has(`${BLAKE}/${id}`)).toBe(false);
  });

  it('asking someone whose request you declined is a new request, not an accept', async () => {
    const s = world();
    await send(s, blake, 'avery@example.com');
    const incoming = friendRequestId(BLAKE, AVERY);
    await respondFriendRequest(s, avery, { requestId: incoming, accept: false }, NOW + 1000);
    await send(s, avery, 'blake@example.com');
    expect(s.friends.size).toBe(0);
    expect(s.requests.get(friendRequestId(AVERY, BLAKE))?.status).toBe('pending');
  });

  it('replaces a request that expired without an answer', async () => {
    const s = world();
    await send(s, avery, 'blake@example.com');
    await sendFriendRequest(s, avery, 'blake@example.com', {
      ...clock(),
      now: () => NOW + 15 * DAY,
    });
    expect(s.requests.get(friendRequestId(AVERY, BLAKE))?.createdAtMs).toBe(NOW + 15 * DAY);
    expect(s.notified).toHaveLength(2);
  });
});

describe('sendFriendRequest: limits depend on the caller alone', () => {
  it('allows 10 requests an hour, counting unknown emails too, then refuses', async () => {
    const s = world();
    for (let i = 0; i < FRIEND_LIMITS.requestsPerHour; i += 1) {
      await send(s, avery, `nobody${i}@example.com`);
    }
    const refused = await code(send(s, avery, 'blake@example.com'));
    expect(refused).toEqual({ code: 'resource-exhausted', reason: 'friend-request-rate-limited' });
    // The refusal is the same for an unknown email.
    expect(await code(send(s, avery, 'nobody@example.com'))).toEqual(refused);
    // An hour later the person can send again.
    const later = clock();
    expect(
      await code(
        sendFriendRequest(s, avery, 'blake@example.com', {
          ...later,
          now: () => NOW + 61 * 60 * 1000,
        }),
      ),
    ).toBeNull();
  });

  it('refuses at 100 friends before looking the email up, for any email', async () => {
    const s = world();
    for (let i = 0; i < FRIEND_LIMITS.maxFriends; i += 1) {
      s.friends.set(`${AVERY}/f${i}`, { profile: profile('F', 'f@example.com'), sinceMs: 1 });
    }
    const known = await code(send(s, avery, 'blake@example.com'));
    const unknown = await code(send(s, avery, 'nobody@example.com'));
    expect(known).toEqual({ code: 'failed-precondition', reason: 'friend-limit' });
    expect(unknown).toEqual(known);
    expect(s.lookups).toBe(0);
  });

  it('refuses at 20 pending requests before looking the email up, for any email', async () => {
    const s = world();
    for (let i = 0; i < FRIEND_LIMITS.maxOutgoingPending; i += 1) {
      s.requests.set(`${AVERY}_x${i}`, {
        id: `${AVERY}_x${i}`,
        fromUid: AVERY,
        toUid: `x${i}`,
        fromName: 'Avery Quinn',
        fromPhotoURL: null,
        toEmail: 'x@example.com',
        status: 'pending',
        createdAtMs: NOW,
        expiresAtMs: NOW + DAY,
      });
    }
    const known = await code(send(s, avery, 'blake@example.com'));
    const unknown = await code(send(s, avery, 'nobody@example.com'));
    expect(known).toEqual({ code: 'failed-precondition', reason: 'friend-pending-limit' });
    expect(unknown).toEqual(known);
    expect(s.lookups).toBe(0);
  });

  it('does not count expired requests against the 20', async () => {
    const s = world();
    for (let i = 0; i < FRIEND_LIMITS.maxOutgoingPending; i += 1) {
      s.requests.set(`${AVERY}_x${i}`, {
        id: `${AVERY}_x${i}`,
        fromUid: AVERY,
        toUid: `x${i}`,
        fromName: 'Avery Quinn',
        fromPhotoURL: null,
        toEmail: 'x@example.com',
        status: 'pending',
        createdAtMs: NOW - 20 * DAY,
        expiresAtMs: NOW - 6 * DAY,
      });
    }
    expect(await code(send(s, avery, 'blake@example.com'))).toBeNull();
    expect(s.requests.has(friendRequestId(AVERY, BLAKE))).toBe(true);
  });

  it('stores nothing when the caller is at the pending or friend limit by a race', async () => {
    // The pre-checks passed, but by the time the transaction reads, the caller has 100 friends.
    const s = world();
    const original = s.countFriends.bind(s);
    let calls = 0;
    s.countFriends = (uid, limit) => {
      calls += 1;
      return calls === 1 ? Promise.resolve(0) : original(uid, limit);
    };
    for (let i = 0; i < FRIEND_LIMITS.maxFriends; i += 1) {
      s.friends.set(`${AVERY}/f${i}`, { profile: profile('F', 'f@example.com'), sinceMs: 1 });
    }
    expect(await send(s, avery, 'blake@example.com')).toEqual({ ok: true });
    expect(s.requests.size).toBe(0);
  });
});

const pendingFrom = async (s: FakeStore) => {
  await send(s, avery, 'blake@example.com');
  return friendRequestId(AVERY, BLAKE);
};

describe('respondFriendRequest', () => {
  it('accept creates both friend docs from the effective identity and closes the request', async () => {
    const s = world();
    // Avery's chosen name and picture win over the Google ones.
    s.accounts.set(AVERY, {
      uid: AVERY,
      profile: {
        displayName: 'Ave',
        photoURL: 'https://example.com/a.webp',
        email: 'avery@example.com',
      },
    });
    const id = await pendingFrom(s);
    const caller = actor(BLAKE, 'Blake Rivera', 'blake@example.com', {
      identity: { displayNameOverride: 'Blake R', photoVersion: 4 },
    });
    const out = await respondFriendRequest(s, caller, { requestId: id, accept: true }, NOW + 1000);
    expect(out).toEqual({ status: 'accepted' });
    expect(s.friends.get(`${BLAKE}/${AVERY}`)).toEqual({
      profile: {
        displayName: 'Ave',
        photoURL: 'https://example.com/a.webp',
        email: 'avery@example.com',
      },
      sinceMs: NOW + 1000,
    });
    const mine = s.friends.get(`${AVERY}/${BLAKE}`);
    expect(mine?.profile.displayName).toBe('Blake R');
    expect(mine?.profile.photoURL).toContain('/avatar/uid-blake?v=4');
    expect(mine?.profile.email).toBe('blake@example.com');
    expect(s.requests.get(id)).toMatchObject({
      status: 'accepted',
      expiresAtMs: NOW + 1000 + FRIEND_LIMITS.acceptedKeepMs,
    });
  });

  it('decline is silent: the request stays exactly as the sender sees it, the decline is recorded elsewhere', async () => {
    const s = world();
    const id = await pendingFrom(s);
    const before = { ...s.requests.get(id)! };
    const out = await respondFriendRequest(s, blake, { requestId: id, accept: false }, NOW + 1000);
    expect(out).toEqual({ status: 'declined' });
    expect(s.friends.size).toBe(0);
    expect(s.requests.get(id)).toEqual(before);
    expect(s.requests.get(id)?.status).toBe('pending');
    // The recipient's marker lives until the request expires; the cooldown is 7 days from now.
    expect(s.declined.get(`${BLAKE}/${id}`)).toBe(before.expiresAtMs);
    expect(s.cooldowns.get(id)).toBe(NOW + 1000 + 7 * DAY);
    expect(s.notified).toHaveLength(1); // only the original request bell
  });

  it('a declined request cannot be answered again, either way', async () => {
    const s = world();
    const id = await pendingFrom(s);
    await respondFriendRequest(s, blake, { requestId: id, accept: false }, NOW + 1000);
    for (const accept of [true, false]) {
      expect(
        await code(respondFriendRequest(s, blake, { requestId: id, accept }, NOW + 2000)),
      ).toEqual({ code: 'not-found', reason: 'friend-request-closed' });
    }
    expect(s.friends.size).toBe(0);
  });

  it('only the recipient can answer; a stranger and a missing request get the same error', async () => {
    const s = world();
    const id = await pendingFrom(s);
    const casey = actor(CASEY, 'Casey Moreno', 'casey@example.com');
    const asSender = await code(
      respondFriendRequest(s, avery, { requestId: id, accept: true }, NOW),
    );
    const asStranger = await code(
      respondFriendRequest(s, casey, { requestId: id, accept: true }, NOW),
    );
    const missing = await code(
      respondFriendRequest(s, blake, { requestId: 'nope_nope', accept: true }, NOW),
    );
    expect(asSender).toEqual({ code: 'not-found', reason: 'friend-request-closed' });
    expect(asStranger).toEqual(asSender);
    expect(missing).toEqual(asSender);
    expect(s.friends.size).toBe(0);
    expect(s.requests.get(id)?.status).toBe('pending');
  });

  it('refuses an expired request and one that was answered already', async () => {
    const s = world();
    const id = await pendingFrom(s);
    expect(
      await code(respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW + 15 * DAY)),
    ).toEqual({ code: 'failed-precondition', reason: 'friend-request-expired' });
    expect(s.friends.size).toBe(0);
    await respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW + DAY);
    expect(
      await code(respondFriendRequest(s, blake, { requestId: id, accept: false }, NOW + DAY)),
    ).toEqual({ code: 'not-found', reason: 'friend-request-closed' });
    expect(s.friends.size).toBe(2); // the second answer changed nothing
  });

  it('refuses to accept when the sender is no longer an approved account', async () => {
    const s = world();
    const id = await pendingFrom(s);
    s.accounts.delete(AVERY);
    expect(
      await code(respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW)),
    ).toEqual({
      code: 'not-found',
      reason: 'friend-request-closed',
    });
    expect(s.friends.size).toBe(0);
  });

  it('refuses to accept past 100 friends on either side', async () => {
    const s = world();
    const id = await pendingFrom(s);
    for (let i = 0; i < FRIEND_LIMITS.maxFriends; i += 1) {
      s.friends.set(`${AVERY}/f${i}`, { profile: profile('F', 'f@example.com'), sinceMs: 1 });
    }
    expect(
      await code(respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW)),
    ).toEqual({
      code: 'failed-precondition',
      reason: 'friend-limit',
    });
    expect(s.friendCount(BLAKE)).toBe(0);
  });

  it('accepting also drops a request the other way round', async () => {
    const s = world();
    const id = await pendingFrom(s);
    s.requests.set(friendRequestId(BLAKE, AVERY), {
      id: friendRequestId(BLAKE, AVERY),
      fromUid: BLAKE,
      toUid: AVERY,
      fromName: 'Blake Rivera',
      fromPhotoURL: null,
      toEmail: 'x@example.com',
      status: 'pending',
      createdAtMs: NOW,
      expiresAtMs: NOW + DAY,
    });
    await respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW + 1000);
    expect(s.requests.has(friendRequestId(BLAKE, AVERY))).toBe(false);
  });
});

describe('cancelFriendRequest', () => {
  it('lets the sender take back a pending request', async () => {
    const s = world();
    const id = await pendingFrom(s);
    expect(await cancelFriendRequest(s, avery, id)).toEqual({ ok: true });
    expect(s.requests.has(id)).toBe(false);
  });

  it('changes nothing, with the same answer, for the recipient, a stranger or a missing request', async () => {
    const s = world();
    const id = await pendingFrom(s);
    const casey = actor(CASEY, 'Casey Moreno', 'casey@example.com');
    expect(await cancelFriendRequest(s, blake, id)).toEqual({ ok: true });
    expect(await cancelFriendRequest(s, casey, id)).toEqual({ ok: true });
    expect(await cancelFriendRequest(s, avery, 'nope_nope')).toEqual({ ok: true });
    expect(s.requests.get(id)?.status).toBe('pending');
  });

  it('keeps the cooldown after a decline, and drops the recipient marker with the request', async () => {
    const s = world();
    const id = await pendingFrom(s);
    await respondFriendRequest(s, blake, { requestId: id, accept: false }, NOW + 1000);
    expect(await cancelFriendRequest(s, avery, id)).toEqual({ ok: true });
    expect(s.requests.has(id)).toBe(false);
    expect(s.declined.has(`${BLAKE}/${id}`)).toBe(false);
    expect(s.cooldowns.get(id)).toBe(NOW + 1000 + 7 * DAY);
  });
});

describe('removeFriend', () => {
  const befriended = async () => {
    const s = world();
    const id = await pendingFrom(s);
    await respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW + 1000);
    s.friends.set(`${AVERY}/${CASEY}`, {
      profile: profile('Casey', 'casey@example.com'),
      sinceMs: 1,
    });
    return s;
  };

  it('deletes both docs when either side removes, and nothing else', async () => {
    for (const [who, other] of [
      [avery, BLAKE],
      [blake, AVERY],
    ] as const) {
      const s = await befriended();
      expect(await removeFriend(s, who, other)).toEqual({ ok: true });
      expect(s.friends.has(`${AVERY}/${BLAKE}`)).toBe(false);
      expect(s.friends.has(`${BLAKE}/${AVERY}`)).toBe(false);
      expect(s.friends.has(`${AVERY}/${CASEY}`)).toBe(true);
    }
  });

  it('is silent and idempotent, and notifies nobody', async () => {
    const s = await befriended();
    const bells = s.notified.length;
    await removeFriend(s, avery, BLAKE);
    expect(await removeFriend(s, avery, BLAKE)).toEqual({ ok: true });
    expect(await removeFriend(s, avery, 'never-a-friend')).toEqual({ ok: true });
    expect(s.notified).toHaveLength(bells);
  });

  it('can only remove the caller own friendships', async () => {
    const s = await befriended();
    const casey = actor(CASEY, 'Casey Moreno', 'casey@example.com');
    // Casey asks to remove the Avery-Blake friendship: she only touches her own two docs.
    await removeFriend(s, casey, AVERY);
    expect(s.friends.has(`${AVERY}/${BLAKE}`)).toBe(true);
    expect(s.friends.has(`${BLAKE}/${AVERY}`)).toBe(true);
    expect(s.friends.has(`${AVERY}/${CASEY}`)).toBe(false);
  });
});

class FakeSyncStore implements FriendSyncStore {
  docs = new Map<string, FriendProfile>(); // `${owner}/${friend}`
  writes: string[] = [];
  listFriendUids(uid: string) {
    return Promise.resolve(
      [...this.docs.keys()]
        .filter((k) => k.startsWith(`${uid}/`))
        .map((k) => k.split('/')[1] ?? ''),
    );
  }
  getFriendProfile(owner: string, friendUid: string) {
    return Promise.resolve(this.docs.get(`${owner}/${friendUid}`) ?? null);
  }
  updateFriendProfile(owner: string, friendUid: string, p: FriendProfile) {
    this.writes.push(`${owner}/${friendUid}`);
    this.docs.set(`${owner}/${friendUid}`, p);
    return Promise.resolve();
  }
}

describe('syncFriendProfiles', () => {
  it('updates what each friend holds about the person, and leaves current docs alone', async () => {
    const s = new FakeSyncStore();
    s.docs.set(`${AVERY}/${BLAKE}`, profile('Blake Rivera', 'blake@example.com'));
    s.docs.set(`${AVERY}/${CASEY}`, profile('Casey Moreno', 'casey@example.com'));
    s.docs.set(`${BLAKE}/${AVERY}`, profile('Avery Quinn', 'avery@example.com'));
    s.docs.set(`${CASEY}/${AVERY}`, profile('Ave', 'avery@example.com'));
    const renamed = { ...avery, identity: { displayNameOverride: 'Ave', photoVersion: null } };
    expect(await syncFriendProfiles(s, renamed)).toBe(1);
    expect(s.writes).toEqual([`${BLAKE}/${AVERY}`]);
    expect(s.docs.get(`${BLAKE}/${AVERY}`)?.displayName).toBe('Ave');
    // Nobody else's docs were written.
    expect(s.docs.get(`${AVERY}/${BLAKE}`)?.displayName).toBe('Blake Rivera');
  });

  it('skips a friend whose doc is gone', async () => {
    const s = new FakeSyncStore();
    s.docs.set(`${AVERY}/${BLAKE}`, profile('Blake Rivera', 'blake@example.com'));
    expect(await syncFriendProfiles(s, avery)).toBe(0);
    expect(s.writes).toEqual([]);
  });
});
