import {
  FRIEND_LIMITS,
  friendRequestId,
  type FriendRequestStatus,
  type RespondFriendRequestResult,
} from '@atrium/shared';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import { friendOutboxKey } from './friend-keys';
import { actorProfile, type Actor, type MemberProfile } from './membership';

/**
 * FRIENDS-1 (docs/specs/FRIENDS-1-befriend-people.md): friend requests, answers and removal. Pure
 * logic over small stores so the rules can be unit tested with an in-memory fake; `admin-friends.ts`
 * adapts Firestore and Auth.
 *
 * The invariant (each part is tested in `friends.test.ts` and `friends.e2e.test.ts`): nothing the
 * SENDER can read or time depends on whether the email they typed belongs to an account.
 * - `sendFriendRequest` only validates, applies limits that depend on the caller alone, writes the
 *   sender's outbox row and queues a job, then returns. The work is the same for every email that is
 *   not the caller's own and not an existing friend (the two cases the sender already knows).
 * - A trigger (`processFriendRequestJob`) does everything that depends on the target: the account
 *   lookup, the cooldown, the request document, the bell. Failures there are only logged.
 * - The delivered request document is readable by the recipient only. A decline changes nothing the
 *   sender can read.
 * - A client never writes `friends`, `friendRequests` or the outbox: only these functions do.
 */

export const FRIEND_WINDOW_MS = 60 * 60 * 1000;

/** A person as friends see them: the effective name and picture and the email. */
export type FriendProfile = MemberProfile;

/** A request document as the logic sees it (times in ms). */
export interface RequestDoc {
  id: string;
  fromUid: string;
  toUid: string;
  fromName: string;
  fromPhotoURL: string | null;
  /** sha256 of the email the sender typed (the id of their outbox row). */
  outboxKey: string;
  status: FriendRequestStatus;
  createdAtMs: number;
  expiresAtMs: number;
}

/** The server-only per-pair record: decline cooldown and when the recipient was last notified. */
export interface CooldownDoc {
  cooldownUntilMs: number | null;
  lastNotifiedAtMs: number | null;
}

/** An account found by email or uid: only an approved, enabled account is ever returned. */
export interface FriendAccount {
  uid: string;
  profile: FriendProfile;
}

/** A queued request to deliver (`friendRequestJobs/{id}`). */
export interface FriendJob {
  id: string;
  fromUid: string;
  email: string;
}

export interface FriendsTx {
  getRequest(id: string): Promise<RequestDoc | null>;
  /** The sender's pending requests carrying this outbox key (normally zero or one). */
  findPendingByOutboxKey(fromUid: string, key: string): Promise<RequestDoc[]>;
  hasFriend(uid: string, friendUid: string): Promise<boolean>;
  /** True when the sender's outbox row exists (a canceled request has none and is not delivered). */
  hasOutbox(uid: string, key: string): Promise<boolean>;
  /** Number of friends, counted up to `limit`. */
  countFriends(uid: string, limit: number): Promise<number>;
  /** True when the recipient declined this request (`users/{toUid}/friendRequestStates/{id}`). */
  isDeclined(toUid: string, requestId: string): Promise<boolean>;
  /** The server-only record for this request id, or null. */
  getCooldown(requestId: string): Promise<CooldownDoc | null>;
  setRequest(doc: RequestDoc): void;
  /** Sets the status and the expiry of an existing request (only ever to `accepted`). */
  closeRequest(id: string, status: FriendRequestStatus, expiresAtMs: number): void;
  /** Writes the server-only record (the adapter derives its TTL from both times). */
  setCooldown(request: { id: string; fromUid: string; toUid: string }, cd: CooldownDoc): void;
  /** Writes the recipient's own "declined" marker (expires with the request). */
  setDeclined(request: RequestDoc): void;
  /** Removes the recipient's marker for this request id. */
  clearDeclined(toUid: string, requestId: string): void;
  /** Deletes the request and the recipient's marker for it. The cooldown record stays. */
  deleteRequest(request: RequestDoc): void;
  /** Deletes a row of the sender's outbox. */
  deleteOutbox(uid: string, key: string): void;
  setFriend(uid: string, friendUid: string, profile: FriendProfile, sinceMs: number): void;
  deleteFriend(uid: string, friendUid: string): void;
}

export interface FriendsStore {
  /** The approved, enabled account with this email, or null (unknown, pending, blocked, disabled). */
  findApprovedByEmail(email: string): Promise<FriendAccount | null>;
  /** The approved, enabled account with this uid, or null. Throws when the identity can't be read. */
  getApproved(uid: string): Promise<FriendAccount | null>;
  /**
   * Counts one new request against the person's hourly limit in a transaction; false when the limit
   * is used up (nothing is counted then).
   */
  claimRequest(uid: string, nowMs: number, limit: number, windowMs: number): Promise<boolean>;
  /** Number of friends, counted up to `limit` (outside a transaction). */
  countFriends(uid: string, limit: number): Promise<number>;
  /** The emails (lower case) of the person's friends, at most `limit`. */
  listFriendEmails(uid: string, limit: number): Promise<string[]>;
  /** Live (not expired) outbox rows other than `exceptKey`, counted up to `limit`. */
  countOutbox(uid: string, nowMs: number, exceptKey: string, limit: number): Promise<number>;
  /**
   * Writes the sender's outbox row and queues the delivery job, together. A row that is still live
   * keeps its original times (asking again never stretches it), for every kind of email alike.
   */
  enqueue(
    fromUid: string,
    key: string,
    email: string,
    nowMs: number,
    expiresAtMs: number,
  ): Promise<void>;
  getRequest(id: string): Promise<RequestDoc | null>;
  getJob(id: string): Promise<FriendJob | null>;
  deleteJob(id: string): Promise<void>;
  transaction<T>(fn: (tx: FriendsTx) => Promise<T>): Promise<T>;
  /** The bell notification for the recipient of a new request. Best effort: the caller catches. */
  notifyRequest(request: RequestDoc): Promise<void>;
}

/** The caller as the logic needs them: the verified uid and the effective name, picture and email. */
export type FriendCaller = Actor;

const live = (r: RequestDoc, nowMs: number): boolean => r.expiresAtMs > nowMs;
const livePending = (r: RequestDoc | null, nowMs: number): r is RequestDoc =>
  r !== null && r.status === 'pending' && live(r, nowMs);

const closed = () =>
  new HttpsError('not-found', 'This request is no longer available.', {
    reason: 'friend-request-closed',
  });

// ---------------------------------------------------------------------------------------------
// sendFriendRequest (the callable): limits, the outbox row and a job. Nothing else.
// ---------------------------------------------------------------------------------------------

/**
 * Asks the person with this email to be friends. ALWAYS resolves with the same value for every valid
 * email and does the same work for every email except the caller's own and an existing friend's
 * (which the sender already knows). It throws only for reasons that depend on the caller alone (an
 * hourly limit, 100 friends, 20 waiting), all checked before the email is looked at.
 */
export async function sendFriendRequest(
  store: FriendsStore,
  caller: FriendCaller,
  email: string,
  nowMs: number = Date.now(),
): Promise<{ ok: true }> {
  const address = email.trim().toLowerCase();
  const key = friendOutboxKey(address);

  // 1. Limits that depend on the caller alone. Every call counts, whatever the email is.
  if (
    !(await store.claimRequest(caller.uid, nowMs, FRIEND_LIMITS.requestsPerHour, FRIEND_WINDOW_MS))
  ) {
    throw new HttpsError(
      'resource-exhausted',
      `You can send ${FRIEND_LIMITS.requestsPerHour} friend requests an hour. Try again later.`,
      { reason: 'friend-request-rate-limited' },
    );
  }
  const [friendEmails, waiting] = await Promise.all([
    store.listFriendEmails(caller.uid, FRIEND_LIMITS.maxFriends),
    store.countOutbox(caller.uid, nowMs, key, FRIEND_LIMITS.maxOutgoingPending),
  ]);
  if (friendEmails.length >= FRIEND_LIMITS.maxFriends) {
    throw new HttpsError('failed-precondition', 'You have reached the friend limit.', {
      reason: 'friend-limit',
    });
  }
  if (waiting >= FRIEND_LIMITS.maxOutgoingPending) {
    throw new HttpsError('failed-precondition', 'You have too many requests waiting.', {
      reason: 'friend-pending-limit',
    });
  }

  // 2. Your own address and an existing friend's are the only cases the sender already knows.
  const own = new Set(
    [caller.email, actorProfile(caller).email].map((e) => (e ?? '').trim().toLowerCase()),
  );
  if (own.has(address) || friendEmails.includes(address)) return { ok: true };

  // 3. Everything else looks the same: an outbox row and a job, whatever the email belongs to.
  await store.enqueue(caller.uid, key, address, nowMs, nowMs + FRIEND_LIMITS.requestExpiryMs);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// processFriendRequestJob (the trigger): everything that depends on who the email belongs to
// ---------------------------------------------------------------------------------------------

type DeliveryOutcome = 'created' | 'accepted' | 'ignored';

/**
 * Delivers one queued request. Unknown and non-approved emails, a cooldown, an existing request and
 * every failure end the same way: the job is deleted and nothing the sender can read changes.
 */
export async function processFriendRequestJob(
  store: FriendsStore,
  jobId: string,
  nowMs: number = Date.now(),
): Promise<void> {
  try {
    const job = await store.getJob(jobId);
    if (!job) return;
    const sender = await store.getApproved(job.fromUid);
    const target = sender ? await store.findApprovedByEmail(job.email) : null;
    if (!sender || !target || target.uid === sender.uid) return;
    const key = friendOutboxKey(job.email);
    const result = await store.transaction((tx) => deliver(tx, sender, target, key, nowMs));
    if (result.outcome === 'created' && result.request && result.notify) {
      await store.notifyRequest(result.request).catch((error: unknown) => {
        logger.warn('Could not notify the recipient of a friend request', { error });
      });
    }
  } catch (error) {
    // Fail closed: skip the delivery rather than guess (for example from Google values).
    logger.warn('A friend request could not be delivered', { jobId, error });
  } finally {
    await store.deleteJob(jobId).catch((error: unknown) => {
      logger.warn('Could not delete a friend request job', { jobId, error });
    });
  }
}

async function deliver(
  tx: FriendsTx,
  sender: FriendAccount,
  target: FriendAccount,
  outboxKey: string,
  nowMs: number,
): Promise<{ outcome: DeliveryOutcome; request: RequestDoc | null; notify: boolean }> {
  const outId = friendRequestId(sender.uid, target.uid);
  const inId = friendRequestId(target.uid, sender.uid);

  // Reads first.
  const [alreadyFriends, stillAsked, out, incoming, cooldown, myFriends] = await Promise.all([
    tx.hasFriend(sender.uid, target.uid),
    tx.hasOutbox(sender.uid, outboxKey),
    tx.getRequest(outId),
    tx.getRequest(inId),
    tx.getCooldown(outId),
    tx.countFriends(sender.uid, FRIEND_LIMITS.maxFriends),
  ]);
  const ignored = { outcome: 'ignored' as const, request: null, notify: false };
  // The sender canceled before this ran: nothing is delivered and nothing is rung.
  if (!stillAsked) return ignored;
  if (alreadyFriends || myFriends >= FRIEND_LIMITS.maxFriends) return ignored;

  // The other person asked first: this request is an accept, even if the sender had declined theirs
  // (asking them yourself is changing your mind).
  if (livePending(incoming, nowMs)) {
    const theirFriends = await tx.countFriends(target.uid, FRIEND_LIMITS.maxFriends);
    if (theirFriends >= FRIEND_LIMITS.maxFriends) return ignored;
    tx.setFriend(sender.uid, target.uid, target.profile, nowMs);
    tx.setFriend(target.uid, sender.uid, sender.profile, nowMs);
    tx.closeRequest(inId, 'accepted', nowMs + FRIEND_LIMITS.acceptedKeepMs);
    tx.clearDeclined(sender.uid, inId);
    if (out) tx.deleteRequest(out);
    tx.deleteOutbox(sender.uid, outboxKey);
    tx.deleteOutbox(target.uid, incoming.outboxKey);
    for (const email of [target.profile.email, sender.profile.email]) {
      tx.deleteOutbox(sender.uid, friendOutboxKey(email));
      tx.deleteOutbox(target.uid, friendOutboxKey(email));
    }
    return { outcome: 'accepted', request: null, notify: false };
  }

  // Already waiting, or inside the cooldown after a decline: nothing is delivered. (The sender's
  // outbox row was written by the callable either way.)
  if (out && out.status === 'pending' && live(out, nowMs)) return ignored;
  if (cooldown?.cooldownUntilMs != null && cooldown.cooldownUntilMs > nowMs) return ignored;

  const request: RequestDoc = {
    id: outId,
    fromUid: sender.uid,
    toUid: target.uid,
    fromName: sender.profile.displayName.slice(0, 200),
    fromPhotoURL: sender.profile.photoURL,
    outboxKey,
    status: 'pending',
    createdAtMs: nowMs,
    expiresAtMs: nowMs + FRIEND_LIMITS.requestExpiryMs,
  };
  tx.setRequest(request);
  tx.clearDeclined(target.uid, outId);
  // At most one bell per pair per 14 days, even when the sender cancels and asks again.
  const last = cooldown?.lastNotifiedAtMs ?? null;
  const notify = last === null || nowMs - last >= FRIEND_LIMITS.notifyIntervalMs;
  if (notify) {
    tx.setCooldown(request, {
      cooldownUntilMs: cooldown?.cooldownUntilMs ?? null,
      lastNotifiedAtMs: nowMs,
    });
  }
  return { outcome: 'created', request, notify };
}

// ---------------------------------------------------------------------------------------------
// respondFriendRequest
// ---------------------------------------------------------------------------------------------

/**
 * The recipient answers. An unknown request, someone else's request and an answered one all give the
 * same `not-found`. Accepting creates both friend docs, closes the request and clears both people's
 * outbox rows in one transaction. Declining leaves the request document untouched (the sender must
 * not learn of it) and records the decline in two places only the server and the recipient can see:
 * the recipient's marker and the per-pair cooldown.
 */
export async function respondFriendRequest(
  store: FriendsStore,
  caller: FriendCaller,
  input: { requestId: string; accept: boolean },
  nowMs: number,
): Promise<RespondFriendRequestResult> {
  const first = await store.getRequest(input.requestId);
  if (!first || first.toUid !== caller.uid) throw closed();

  // The sender must still be an approved account (a blocked or deleting person gains no friends).
  const sender = input.accept ? await store.getApproved(first.fromUid) : null;
  if (input.accept && !sender) throw closed();
  const callerProfile = actorProfile(caller);

  return store.transaction(async (tx) => {
    const request = await tx.getRequest(input.requestId);
    if (!request || request.toUid !== caller.uid) throw closed();
    if (request.status !== 'pending') throw closed();
    if (!live(request, nowMs)) {
      throw new HttpsError('failed-precondition', 'This request has expired.', {
        reason: 'friend-request-expired',
      });
    }
    if (await tx.isDeclined(caller.uid, request.id)) throw closed();
    const cooldown = await tx.getCooldown(request.id);
    if (!input.accept) {
      // The request document stays exactly as the sender would see it; only server-side records move.
      tx.setDeclined(request);
      tx.setCooldown(request, {
        cooldownUntilMs: nowMs + FRIEND_LIMITS.resendCooldownMs,
        lastNotifiedAtMs: cooldown?.lastNotifiedAtMs ?? null,
      });
      return { status: 'declined' as const };
    }
    if (!sender || sender.uid !== request.fromUid) throw closed();

    const reverseId = friendRequestId(caller.uid, request.fromUid);
    const [mine, theirs, reverse] = await Promise.all([
      tx.countFriends(caller.uid, FRIEND_LIMITS.maxFriends),
      tx.countFriends(request.fromUid, FRIEND_LIMITS.maxFriends),
      tx.getRequest(reverseId),
    ]);
    if (mine >= FRIEND_LIMITS.maxFriends || theirs >= FRIEND_LIMITS.maxFriends) {
      throw new HttpsError('failed-precondition', "You can't add this friend right now.", {
        reason: 'friend-limit',
      });
    }
    tx.setFriend(caller.uid, request.fromUid, sender.profile, nowMs);
    tx.setFriend(request.fromUid, caller.uid, callerProfile, nowMs);
    tx.closeRequest(request.id, 'accepted', nowMs + FRIEND_LIMITS.acceptedKeepMs);
    // The sender's Sent row for this request gives way to the new friend doc, and so does the
    // caller's own row for the sender (they may have asked each other at the same time).
    tx.deleteOutbox(request.fromUid, request.outboxKey);
    for (const email of [sender.profile.email, callerProfile.email]) {
      tx.deleteOutbox(caller.uid, friendOutboxKey(email));
      tx.deleteOutbox(request.fromUid, friendOutboxKey(email));
    }
    // A request the other way round, if any, is now pointless.
    if (reverse) {
      tx.deleteRequest(reverse);
      tx.deleteOutbox(caller.uid, reverse.outboxKey);
    }
    return { status: 'accepted' as const };
  });
}

// ---------------------------------------------------------------------------------------------
// cancelFriendRequest and removeFriend
// ---------------------------------------------------------------------------------------------

/**
 * The sender takes back a request by its outbox key. Silent and idempotent whatever exists behind
 * the key: the outbox row always goes, and so does a real pending request carrying the key (with the
 * recipient's marker). The cooldown record stays, so canceling never skips it or re-arms the bell.
 */
export async function cancelFriendRequest(
  store: FriendsStore,
  caller: FriendCaller,
  key: string,
): Promise<{ ok: true }> {
  await store.transaction(async (tx) => {
    const pending = await tx.findPendingByOutboxKey(caller.uid, key);
    for (const request of pending) tx.deleteRequest(request);
    tx.deleteOutbox(caller.uid, key);
  });
  return { ok: true };
}

/**
 * Either side removes the friendship: both friend docs go, silently. Nothing on boards or in
 * workspaces changes. Idempotent.
 */
export async function removeFriend(
  store: FriendsStore,
  caller: FriendCaller,
  friendUid: string,
): Promise<{ ok: true }> {
  await store.transaction((tx) => {
    tx.deleteFriend(caller.uid, friendUid);
    tx.deleteFriend(friendUid, caller.uid);
    return Promise.resolve();
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Keeping friend docs current (name and picture changes)
// ---------------------------------------------------------------------------------------------

export const FRIEND_SYNC_LIMIT = FRIEND_LIMITS.maxFriends;

export interface FriendSyncStore {
  /** The uids in `users/{uid}/friends`, at most `limit`. */
  listFriendUids(uid: string, limit: number): Promise<string[]>;
  /** What `users/{owner}/friends/{friendUid}` shows now, null when there is no such doc. */
  getFriendProfile(owner: string, friendUid: string): Promise<FriendProfile | null>;
  updateFriendProfile(owner: string, friendUid: string, profile: FriendProfile): Promise<void>;
}

/**
 * Copies the person's current name, picture and email onto the friend doc each friend holds about
 * them (`users/{friend}/friends/{uid}`). Docs that already match are left alone, and a friend whose
 * doc is gone is skipped. Returns how many were written.
 */
export async function syncFriendProfiles(store: FriendSyncStore, actor: Actor): Promise<number> {
  const profile = actorProfile(actor);
  const friends = await store.listFriendUids(actor.uid, FRIEND_SYNC_LIMIT);
  let written = 0;
  const BATCH = 10;
  for (let i = 0; i < friends.length; i += BATCH) {
    const results = await Promise.all(
      friends.slice(i, i + BATCH).map(async (friendUid) => {
        const current = await store.getFriendProfile(friendUid, actor.uid);
        if (
          !current ||
          (current.displayName === profile.displayName &&
            current.photoURL === profile.photoURL &&
            current.email === profile.email)
        ) {
          return 0;
        }
        await store.updateFriendProfile(friendUid, actor.uid, profile);
        return 1;
      }),
    );
    written += results.reduce<number>((a, b) => a + b, 0);
  }
  return written;
}
