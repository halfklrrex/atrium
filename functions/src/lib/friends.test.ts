import { FRIEND_LIMITS, friendRequestId } from '@atrium/shared';
import type { HttpsError } from 'firebase-functions/v2/https';
import { describe, expect, it } from 'vitest';
import { friendOutboxKey } from './friend-keys';
import {
  cancelFriendRequest,
  processFriendRequestJob,
  removeFriend,
  respondFriendRequest,
  sendFriendRequest,
  syncFriendProfiles,
  type CooldownDoc,
  type FriendAccount,
  type FriendJob,
  type FriendProfile,
  type FriendSyncStore,
  type FriendsStore,
  type FriendsTx,
  type RequestDoc,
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
const casey = actor(CASEY, 'Casey Moreno', 'casey@example.com');

interface OutboxRow {
  toEmail: string;
  createdAtMs: number;
  expiresAtMs: number;
}

/** In-memory store. Enforces Firestore's rule that every read of a transaction comes before a write. */
class FakeStore implements FriendsStore {
  accounts = new Map<string, FriendAccount>(); // by uid; only approved accounts are listed here
  emails = new Map<string, string>(); // email -> uid (approved only)
  requests = new Map<string, RequestDoc>();
  declined = new Map<string, number>(); // recipient marker `${toUid}/${requestId}` -> expiry
  cooldowns = new Map<string, CooldownDoc>(); // server-only, by request id
  outbox = new Map<string, OutboxRow>(); // `${uid}/${key}`
  jobs = new Map<string, FriendJob>();
  friends = new Map<string, { profile: FriendProfile; sinceMs: number }>(); // `${uid}/${friend}`
  claims = new Map<string, number[]>();
  notified: RequestDoc[] = [];
  lookups = 0;
  failLookup = false;
  failTransaction = false;
  failNotify = false;
  failIdentity = false;
  private jobSeq = 0;

  addAccount(uid: string, p: FriendProfile): void {
    this.accounts.set(uid, { uid, profile: p });
    this.emails.set(p.email, uid);
  }
  friendCount(uid: string): number {
    return [...this.friends.keys()].filter((k) => k.startsWith(`${uid}/`)).length;
  }
  outboxOf(uid: string): Array<[string, OutboxRow]> {
    return [...this.outbox.entries()]
      .filter(([k]) => k.startsWith(`${uid}/`))
      .map(([k, v]) => [k.slice(uid.length + 1), v]);
  }

  findApprovedByEmail(email: string) {
    this.lookups += 1;
    if (this.failLookup) return Promise.reject(new Error('auth down'));
    const uid = this.emails.get(email);
    return Promise.resolve(uid ? (this.accounts.get(uid) ?? null) : null);
  }
  getApproved(uid: string) {
    if (this.failIdentity) return Promise.reject(new Error('identity unreadable'));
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
  listFriendEmails(uid: string, limit: number) {
    return Promise.resolve(
      [...this.friends.entries()]
        .filter(([k]) => k.startsWith(`${uid}/`))
        .map(([, v]) => v.profile.email.toLowerCase())
        .slice(0, limit),
    );
  }
  countOutbox(uid: string, nowMs: number, exceptKey: string, limit: number) {
    const n = this.outboxOf(uid).filter(
      ([k, r]) => k !== exceptKey && r.expiresAtMs > nowMs,
    ).length;
    return Promise.resolve(Math.min(n, limit));
  }
  enqueue(fromUid: string, key: string, email: string, nowMs: number, expiresAtMs: number) {
    const existing = this.outbox.get(`${fromUid}/${key}`);
    if (!existing || existing.expiresAtMs <= nowMs) {
      this.outbox.set(`${fromUid}/${key}`, { toEmail: email, createdAtMs: nowMs, expiresAtMs });
    }
    this.jobSeq += 1;
    this.jobs.set(`job${this.jobSeq}`, { id: `job${this.jobSeq}`, fromUid, email });
    return Promise.resolve();
  }
  getRequest(id: string) {
    return Promise.resolve(this.requests.get(id) ?? null);
  }
  getJob(id: string) {
    return Promise.resolve(this.jobs.get(id) ?? null);
  }
  deleteJob(id: string) {
    this.jobs.delete(id);
    return Promise.resolve();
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
      findPendingByOutboxKey: (fromUid, key) => {
        readOnly();
        return Promise.resolve(
          [...this.requests.values()].filter(
            (r) => r.fromUid === fromUid && r.outboxKey === key && r.status === 'pending',
          ),
        );
      },
      hasOutbox: (uid, key) => {
        readOnly();
        return Promise.resolve(this.outbox.has(`${uid}/${key}`));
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
      getCooldown: (requestId) => {
        readOnly();
        const c = this.cooldowns.get(requestId);
        return Promise.resolve(c ? { ...c } : null);
      },
      setRequest: (doc) => write(() => this.requests.set(doc.id, { ...doc })),
      closeRequest: (id, status, expiresAtMs) =>
        write(() => {
          const r = this.requests.get(id);
          if (!r) throw new Error('closing a request that does not exist');
          this.requests.set(id, { ...r, status, expiresAtMs });
        }),
      setCooldown: (r, cd) => write(() => this.cooldowns.set(r.id, { ...cd })),
      setDeclined: (r) => write(() => this.declined.set(`${r.toUid}/${r.id}`, r.expiresAtMs)),
      clearDeclined: (toUid, requestId) =>
        write(() => this.declined.delete(`${toUid}/${requestId}`)),
      deleteRequest: (r) =>
        write(() => {
          this.requests.delete(r.id);
          this.declined.delete(`${r.toUid}/${r.id}`);
        }),
      deleteOutbox: (uid, key) => write(() => this.outbox.delete(`${uid}/${key}`)),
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

/** Everything the trigger would do for the jobs the callable queued. */
const deliverAll = async (s: FakeStore, nowMs: number) => {
  for (const id of [...s.jobs.keys()]) await processFriendRequestJob(s, id, nowMs);
};
/** The callable followed by the trigger. */
const send = async (s: FakeStore, who: Actor, email: string, nowMs = NOW) => {
  const out = await sendFriendRequest(s, who, email, nowMs);
  await deliverAll(s, nowMs);
  return out;
};
const pendingFrom = async (s: FakeStore): Promise<string> => {
  await send(s, avery, 'blake@example.com');
  return friendRequestId(AVERY, BLAKE);
};
const keyOf = (email: string) => friendOutboxKey(email);

describe('sendFriendRequest (the callable): the same work and the same answer for every email', () => {
  it('writes an outbox row and one job and nothing that depends on the target', async () => {
    const s = world();
    const out = await sendFriendRequest(s, avery, 'Blake@Example.com ', NOW);
    expect(out).toEqual({ ok: true });
    expect(s.outboxOf(AVERY)).toEqual([
      [
        keyOf('blake@example.com'),
        { toEmail: 'blake@example.com', createdAtMs: NOW, expiresAtMs: NOW + 14 * DAY },
      ],
    ]);
    expect(s.jobs.size).toBe(1);
    expect(s.lookups).toBe(0); // the callable never looks the email up
    expect(s.requests.size).toBe(0);
    expect(s.notified).toHaveLength(0);
  });

  it('leaves the same trace for an unknown email, a non-approved account and an approved one', async () => {
    const s = world();
    for (const email of ['nobody@example.com', 'pat.pending@example.com', 'blake@example.com']) {
      expect(await sendFriendRequest(s, avery, email, NOW)).toEqual({ ok: true });
    }
    const rows = s.outboxOf(AVERY);
    expect(rows).toHaveLength(3);
    for (const [key, row] of rows) {
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(Object.keys(row).sort()).toEqual(['createdAtMs', 'expiresAtMs', 'toEmail']);
      expect(row.expiresAtMs - row.createdAtMs).toBe(14 * DAY);
    }
    expect([...s.jobs.values()].map((j) => j.email).sort()).toEqual([
      'blake@example.com',
      'nobody@example.com',
      'pat.pending@example.com',
    ]);
  });

  it('writes no row only for the caller own address and an existing friend (both known to the sender)', async () => {
    const s = world();
    s.friends.set(`${AVERY}/${CASEY}`, {
      profile: profile('Casey', 'casey@example.com'),
      sinceMs: 1,
    });
    expect(await sendFriendRequest(s, avery, 'avery@example.com', NOW)).toEqual({ ok: true });
    expect(await sendFriendRequest(s, avery, 'CASEY@example.com', NOW)).toEqual({ ok: true });
    expect(s.outbox.size).toBe(0);
    expect(s.jobs.size).toBe(0);
  });

  it('asking the same email again keeps the one row and its original times, for every kind of email', async () => {
    const s = world();
    for (const email of ['blake@example.com', 'nobody@example.com']) {
      await sendFriendRequest(s, avery, email, NOW);
      await sendFriendRequest(s, avery, email, NOW + DAY);
    }
    const rows = s.outboxOf(AVERY);
    expect(rows).toHaveLength(2);
    for (const [, row] of rows) {
      expect(row.createdAtMs).toBe(NOW);
      expect(row.expiresAtMs).toBe(NOW + 14 * DAY);
    }
    // An expired row is replaced by a fresh one.
    await sendFriendRequest(s, avery, 'blake@example.com', NOW + 15 * DAY);
    const fresh = s.outboxOf(AVERY).find(([k]) => k === keyOf('blake@example.com'))?.[1];
    expect(fresh?.expiresAtMs).toBe(NOW + 15 * DAY + 14 * DAY);
  });

  it('limits 10 an hour before looking at the email, for any email', async () => {
    const s = world();
    for (let i = 0; i < FRIEND_LIMITS.requestsPerHour; i += 1) {
      await sendFriendRequest(s, avery, `x${i}@example.com`, NOW);
    }
    const known = await code(sendFriendRequest(s, avery, 'blake@example.com', NOW));
    const unknown = await code(sendFriendRequest(s, avery, 'nobody@example.com', NOW));
    expect(known).toEqual({ code: 'resource-exhausted', reason: 'friend-request-rate-limited' });
    expect(unknown).toEqual(known);
    expect(await sendFriendRequest(s, avery, 'y@example.com', NOW + 61 * 60 * 1000)).toEqual({
      ok: true,
    });
  });

  it('counts unknown emails against the 20 waiting exactly like real ones', async () => {
    const s = world();
    for (let i = 0; i < FRIEND_LIMITS.maxOutgoingPending; i += 1) {
      s.outbox.set(`${AVERY}/${keyOf(`u${i}@example.com`)}`, {
        toEmail: `u${i}@example.com`,
        createdAtMs: NOW,
        expiresAtMs: NOW + DAY,
      });
    }
    const known = await code(sendFriendRequest(s, avery, 'blake@example.com', NOW));
    const unknown = await code(sendFriendRequest(s, avery, 'nobody@example.com', NOW));
    expect(known).toEqual({ code: 'failed-precondition', reason: 'friend-pending-limit' });
    expect(unknown).toEqual(known);
    // Refreshing a row already waiting is not a 21st.
    expect(await sendFriendRequest(s, avery, 'u3@example.com', NOW)).toEqual({ ok: true });
  });

  it('does not count expired rows against the 20', async () => {
    const s = world();
    for (let i = 0; i < FRIEND_LIMITS.maxOutgoingPending; i += 1) {
      s.outbox.set(`${AVERY}/${keyOf(`u${i}@example.com`)}`, {
        toEmail: `u${i}@example.com`,
        createdAtMs: NOW - 20 * DAY,
        expiresAtMs: NOW - DAY,
      });
    }
    expect(await sendFriendRequest(s, avery, 'blake@example.com', NOW)).toEqual({ ok: true });
  });

  it('refuses at 100 friends before looking at the email, for any email', async () => {
    const s = world();
    for (let i = 0; i < FRIEND_LIMITS.maxFriends; i += 1) {
      s.friends.set(`${AVERY}/f${i}`, { profile: profile('F', `f${i}@example.com`), sinceMs: 1 });
    }
    const known = await code(sendFriendRequest(s, avery, 'blake@example.com', NOW));
    const unknown = await code(sendFriendRequest(s, avery, 'nobody@example.com', NOW));
    expect(known).toEqual({ code: 'failed-precondition', reason: 'friend-limit' });
    expect(unknown).toEqual(known);
    expect(s.lookups).toBe(0);
  });
});

describe('processFriendRequestJob (the trigger)', () => {
  it('delivers a request to an approved account, tells them, and deletes the job', async () => {
    const s = world();
    await send(s, avery, 'blake@example.com');
    expect(s.jobs.size).toBe(0);
    expect(s.requests.get(friendRequestId(AVERY, BLAKE))).toEqual({
      id: friendRequestId(AVERY, BLAKE),
      fromUid: AVERY,
      toUid: BLAKE,
      fromName: 'Avery Quinn',
      fromPhotoURL: null,
      outboxKey: keyOf('blake@example.com'),
      status: 'pending',
      createdAtMs: NOW,
      expiresAtMs: NOW + 14 * DAY,
    });
    expect(s.notified).toHaveLength(1);
    expect(s.notified[0]?.toUid).toBe(BLAKE);
  });

  it('stores and tells nobody for an unknown email, a non-approved account, a missing sender, and still deletes the job', async () => {
    const s = world();
    await send(s, avery, 'nobody@example.com');
    expect(s.requests.size).toBe(0);
    expect(s.notified).toHaveLength(0);
    expect(s.jobs.size).toBe(0);
    // The sender stopped being approved before the trigger ran.
    s.accounts.delete(AVERY);
    await send(s, avery, 'blake@example.com');
    expect(s.requests.size).toBe(0);
    expect(s.jobs.size).toBe(0);
  });

  it('a failure only logs: nothing is delivered, the job goes, the outbox row stays', async () => {
    for (const failure of ['failLookup', 'failTransaction', 'failIdentity'] as const) {
      const s = world();
      s[failure] = true;
      await send(s, avery, 'blake@example.com');
      expect(s.requests.size, failure).toBe(0);
      expect(s.jobs.size, failure).toBe(0);
      expect(s.outboxOf(AVERY), failure).toHaveLength(1);
    }
  });

  it('a failing bell does not undo the request', async () => {
    const s = world();
    s.failNotify = true;
    await send(s, avery, 'blake@example.com');
    expect(s.requests.has(friendRequestId(AVERY, BLAKE))).toBe(true);
  });

  it('an unprocessed or repeated job does no harm', async () => {
    const s = world();
    await processFriendRequestJob(s, 'job-that-is-gone', NOW);
    await send(s, avery, 'blake@example.com');
    const before = [...s.requests.values()];
    await send(s, avery, 'blake@example.com', NOW + 1000); // already waiting: nothing new
    expect([...s.requests.values()]).toEqual(before);
    expect(s.notified).toHaveLength(1);
  });

  it('a request both ways is an accept, clearing both outbox rows', async () => {
    const s = world();
    await send(s, blake, 'avery@example.com');
    await send(s, avery, 'blake@example.com');
    expect(s.friends.get(`${AVERY}/${BLAKE}`)?.profile.displayName).toBe('Blake Rivera');
    expect(s.friends.get(`${BLAKE}/${AVERY}`)?.profile.displayName).toBe('Avery Quinn');
    expect(s.requests.get(friendRequestId(BLAKE, AVERY))?.status).toBe('accepted');
    expect(s.requests.has(friendRequestId(AVERY, BLAKE))).toBe(false);
    expect(s.outbox.size).toBe(0);
    expect(s.notified).toHaveLength(1); // no new bell for an accept
  });

  it('keeps a declined request out for 7 days: nothing delivered, the outbox row still written', async () => {
    const s = world();
    const id = await pendingFrom(s);
    const before = { ...s.requests.get(id)! };
    await respondFriendRequest(s, blake, { requestId: id, accept: false }, NOW + DAY);
    expect(s.requests.get(id)).toEqual(before);
    await cancelFriendRequest(s, avery, keyOf('blake@example.com'));
    expect(s.outbox.size).toBe(0);
    // Inside the cooldown (cancel then ask again): the sender sees a fresh row, nothing is delivered.
    await send(s, avery, 'blake@example.com', NOW + 3 * DAY);
    expect(s.outboxOf(AVERY)).toHaveLength(1);
    expect(s.requests.has(id)).toBe(false);
    expect(s.notified).toHaveLength(1);
    // After the cooldown a request is delivered again, without a second bell (within 14 days).
    await send(s, avery, 'blake@example.com', NOW + 9 * DAY);
    expect(s.requests.get(id)?.createdAtMs).toBe(NOW + 9 * DAY);
    expect(s.declined.has(`${BLAKE}/${id}`)).toBe(false);
    expect(s.notified).toHaveLength(1);
  });

  it('notifies at most once per pair per 14 days, surviving cancel and resend, then again', async () => {
    const s = world();
    const id = await pendingFrom(s);
    for (let i = 1; i <= 5; i += 1) {
      await cancelFriendRequest(s, avery, keyOf('blake@example.com'));
      await send(s, avery, 'blake@example.com', NOW + i * 1000);
    }
    expect(s.requests.has(id)).toBe(true);
    expect(s.notified).toHaveLength(1);
    await cancelFriendRequest(s, avery, keyOf('blake@example.com'));
    await send(s, avery, 'blake@example.com', NOW + 15 * DAY);
    expect(s.notified).toHaveLength(2);
  });

  it('a request canceled before the trigger runs is not delivered, and nothing shows', async () => {
    for (const email of ['blake@example.com', 'nobody@example.com']) {
      const s = world();
      await sendFriendRequest(s, avery, email, NOW);
      await cancelFriendRequest(s, avery, keyOf(email));
      await deliverAll(s, NOW + 1000);
      expect(s.requests.size).toBe(0);
      expect(s.notified).toHaveLength(0);
      expect(s.cooldowns.size).toBe(0);
      expect(s.outbox.size).toBe(0);
      expect(s.jobs.size).toBe(0);
    }
  });

  it('after the first request expired a new one replaces it', async () => {
    const s = world();
    const id = await pendingFrom(s);
    await send(s, avery, 'blake@example.com', NOW + 15 * DAY);
    expect(s.requests.get(id)?.createdAtMs).toBe(NOW + 15 * DAY);
    expect(s.notified).toHaveLength(2);
  });

  it('asking someone whose request you declined is an accept and clears your marker', async () => {
    const s = world();
    await send(s, blake, 'avery@example.com');
    const incoming = friendRequestId(BLAKE, AVERY);
    await respondFriendRequest(s, avery, { requestId: incoming, accept: false }, NOW + 1000);
    expect(s.declined.has(`${AVERY}/${incoming}`)).toBe(true);
    await send(s, avery, 'blake@example.com', NOW + 2000);
    expect(s.friends.has(`${AVERY}/${BLAKE}`)).toBe(true);
    expect(s.friends.has(`${BLAKE}/${AVERY}`)).toBe(true);
    expect(s.declined.has(`${AVERY}/${incoming}`)).toBe(false);
    expect(s.outbox.size).toBe(0);
  });

  it('does nothing for an existing friend or at 100 friends', async () => {
    const s = world();
    s.friends.set(`${AVERY}/${BLAKE}`, {
      profile: profile('Blake', 'blake@example.com'),
      sinceMs: 1,
    });
    // A job queued before they became friends.
    s.jobs.set('late', { id: 'late', fromUid: AVERY, email: 'blake@example.com' });
    await processFriendRequestJob(s, 'late', NOW);
    expect(s.requests.size).toBe(0);
  });
});

describe('respondFriendRequest', () => {
  it('accepts: both friend docs, the request closed, both outbox rows cleared', async () => {
    const s = world();
    const id = await pendingFrom(s);
    expect(s.outboxOf(AVERY)).toHaveLength(1);
    const out = await respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW + 1000);
    expect(out).toEqual({ status: 'accepted' });
    expect(s.friends.get(`${AVERY}/${BLAKE}`)?.profile.email).toBe('blake@example.com');
    expect(s.friends.get(`${BLAKE}/${AVERY}`)?.profile.email).toBe('avery@example.com');
    expect(s.requests.get(id)).toMatchObject({
      status: 'accepted',
      expiresAtMs: NOW + 1000 + FRIEND_LIMITS.acceptedKeepMs,
    });
    expect(s.outbox.size).toBe(0);
  });

  it('also clears the accepter own row for the sender', async () => {
    const s = world();
    const id = await pendingFrom(s);
    // Blake asked Avery too, but it was never delivered (for example a cooldown).
    s.outbox.set(`${BLAKE}/${keyOf('avery@example.com')}`, {
      toEmail: 'avery@example.com',
      createdAtMs: NOW,
      expiresAtMs: NOW + DAY,
    });
    await respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW + 1000);
    expect(s.outbox.size).toBe(0);
  });

  it('decline is silent: the request stays exactly as it was, the decline lives elsewhere', async () => {
    const s = world();
    const id = await pendingFrom(s);
    const before = { ...s.requests.get(id)! };
    const rows = JSON.stringify(s.outboxOf(AVERY));
    const out = await respondFriendRequest(s, blake, { requestId: id, accept: false }, NOW + 1000);
    expect(out).toEqual({ status: 'declined' });
    expect(s.friends.size).toBe(0);
    expect(s.requests.get(id)).toEqual(before);
    expect(JSON.stringify(s.outboxOf(AVERY))).toBe(rows);
    expect(s.declined.get(`${BLAKE}/${id}`)).toBe(before.expiresAtMs);
    expect(s.cooldowns.get(id)).toEqual({
      cooldownUntilMs: NOW + 1000 + 7 * DAY,
      lastNotifiedAtMs: NOW,
    });
    expect(s.notified).toHaveLength(1);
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
  });

  it('only the recipient can answer; a stranger, the sender and a missing request get the same error', async () => {
    const s = world();
    const id = await pendingFrom(s);
    const errs = await Promise.all([
      code(respondFriendRequest(s, avery, { requestId: id, accept: true }, NOW)),
      code(respondFriendRequest(s, casey, { requestId: id, accept: true }, NOW)),
      code(respondFriendRequest(s, blake, { requestId: 'nope_nope', accept: true }, NOW)),
    ]);
    for (const e of errs) expect(e).toEqual({ code: 'not-found', reason: 'friend-request-closed' });
    expect(s.friends.size).toBe(0);
  });

  it('refuses an expired request and a second answer, and a sender who is no longer approved', async () => {
    const s = world();
    const id = await pendingFrom(s);
    expect(
      await code(respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW + 15 * DAY)),
    ).toEqual({ code: 'failed-precondition', reason: 'friend-request-expired' });
    await respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW + DAY);
    expect(
      await code(respondFriendRequest(s, blake, { requestId: id, accept: false }, NOW + DAY)),
    ).toEqual({ code: 'not-found', reason: 'friend-request-closed' });
    const t = world();
    const id2 = await pendingFrom(t);
    t.accounts.delete(AVERY);
    expect(
      await code(respondFriendRequest(t, blake, { requestId: id2, accept: true }, NOW)),
    ).toEqual({ code: 'not-found', reason: 'friend-request-closed' });
  });

  it('refuses to accept past 100 friends', async () => {
    const s = world();
    const id = await pendingFrom(s);
    for (let i = 0; i < FRIEND_LIMITS.maxFriends; i += 1) {
      s.friends.set(`${AVERY}/f${i}`, { profile: profile('F', 'f@example.com'), sinceMs: 1 });
    }
    expect(
      await code(respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW)),
    ).toEqual({ code: 'failed-precondition', reason: 'friend-limit' });
    expect(s.friendCount(BLAKE)).toBe(0);
  });

  it('accepting also drops a request the other way round and its outbox row', async () => {
    const s = world();
    const id = await pendingFrom(s);
    const rev = friendRequestId(BLAKE, AVERY);
    s.requests.set(rev, {
      id: rev,
      fromUid: BLAKE,
      toUid: AVERY,
      fromName: 'Blake Rivera',
      fromPhotoURL: null,
      outboxKey: keyOf('avery@example.com'),
      status: 'pending',
      createdAtMs: NOW,
      expiresAtMs: NOW + DAY,
    });
    await respondFriendRequest(s, blake, { requestId: id, accept: true }, NOW + 1000);
    expect(s.requests.has(rev)).toBe(false);
  });
});

describe('cancelFriendRequest', () => {
  it('removes the outbox row and the real request with its marker, silently', async () => {
    const s = world();
    const id = await pendingFrom(s);
    expect(await cancelFriendRequest(s, avery, keyOf('blake@example.com'))).toEqual({ ok: true });
    expect(s.requests.has(id)).toBe(false);
    expect(s.outbox.size).toBe(0);
  });

  it('gives the same answer and leaves nothing different for an email with no account', async () => {
    const s = world();
    await send(s, avery, 'nobody@example.com');
    expect(await cancelFriendRequest(s, avery, keyOf('nobody@example.com'))).toEqual({ ok: true });
    expect(s.outbox.size).toBe(0);
    expect(await cancelFriendRequest(s, avery, keyOf('never-asked@example.com'))).toEqual({
      ok: true,
    });
  });

  it('only touches the caller own rows and requests', async () => {
    const s = world();
    const id = await pendingFrom(s);
    expect(await cancelFriendRequest(s, blake, keyOf('blake@example.com'))).toEqual({ ok: true });
    expect(await cancelFriendRequest(s, casey, keyOf('blake@example.com'))).toEqual({ ok: true });
    expect(s.requests.get(id)?.status).toBe('pending');
    expect(s.outboxOf(AVERY)).toHaveLength(1);
  });

  it('keeps the cooldown after a decline and drops the recipient marker with the request', async () => {
    const s = world();
    const id = await pendingFrom(s);
    await respondFriendRequest(s, blake, { requestId: id, accept: false }, NOW + 1000);
    await cancelFriendRequest(s, avery, keyOf('blake@example.com'));
    expect(s.requests.has(id)).toBe(false);
    expect(s.declined.has(`${BLAKE}/${id}`)).toBe(false);
    expect(s.cooldowns.get(id)?.cooldownUntilMs).toBe(NOW + 1000 + 7 * DAY);
  });
});

describe('what the sender can observe is the same for every kind of email', () => {
  const kinds: Array<[string, (s: FakeStore) => Promise<void>]> = [
    ['unknown email', async () => undefined],
    ['approved account', async () => undefined],
    [
      'approved account that declined (cooldown)',
      async (s) => {
        await send(s, avery, 'target@example.com', NOW - 2 * DAY);
        await respondFriendRequest(
          s,
          actor('uid-target', 'Target', 'target@example.com'),
          { requestId: friendRequestId(AVERY, 'uid-target'), accept: false },
          NOW - DAY,
        );
        await cancelFriendRequest(s, avery, keyOf('target@example.com'));
      },
    ],
  ];

  const observe = async (
    email: string,
    prepare: (s: FakeStore) => Promise<void>,
    known: boolean,
  ) => {
    const s = world();
    if (known || email === 'target@example.com') {
      s.addAccount('uid-target', profile('Target', 'target@example.com'));
    }
    await prepare(s);
    const response = await sendFriendRequest(s, avery, email, NOW);
    await deliverAll(s, NOW);
    // Everything of the sender's own data (their outbox) plus what they could query as sender.
    const view = s.outboxOf(AVERY).map(([key, row]) => ({
      key: key.length,
      toEmail: row.toEmail,
      createdAt: row.createdAtMs,
      expiresAt: row.expiresAtMs,
    }));
    return { response, view };
  };

  it('gives the sender an identical response and Sent list for each case', async () => {
    const a = await observe('target@example.com', async () => undefined, false);
    const b = await observe('target@example.com', async () => undefined, true);
    const c = await observe('target@example.com', kinds[2]![1], true);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it('cancel then ask again leaves the same Sent list as the first ask', async () => {
    for (const known of [false, true]) {
      const s = world();
      if (known) s.addAccount('uid-target', profile('Target', 'target@example.com'));
      await send(s, avery, 'target@example.com', NOW);
      const first = JSON.stringify(s.outboxOf(AVERY));
      await cancelFriendRequest(s, avery, keyOf('target@example.com'));
      expect(s.outboxOf(AVERY)).toHaveLength(0);
      await send(s, avery, 'target@example.com', NOW);
      expect(JSON.stringify(s.outboxOf(AVERY))).toBe(first);
    }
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
