import {
  FRIEND_LIMITS,
  friendRequestId,
  type FriendRequestStatus,
  type RespondFriendRequestResult,
} from '@atrium/shared';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import { actorProfile, type Actor, type MemberProfile } from './membership';

/**
 * FRIENDS-1 (docs/specs/FRIENDS-1-befriend-people.md): friend requests, answers and removal. Pure
 * logic over small stores so the rules can be unit tested with an in-memory fake; `admin-friends.ts`
 * adapts Firestore and Auth.
 *
 * Privacy invariants (each is tested in `friends.test.ts`):
 * - `sendFriendRequest` gives ONE answer. An unknown email, an account that is not approved, yourself,
 *   an existing friend, a request already pending, a resend inside the cooldown and a target-side
 *   failure all look exactly like a request that was stored. Every refusal that can differ between
 *   targets is silent; the only errors it throws depend on the caller alone (limits), and they are
 *   checked BEFORE the email is looked up.
 * - The work on a known account is padded to a minimum duration, so the time does not tell either.
 * - A client never writes `friends` or `friendRequests`: only these functions do (rules: no writes).
 */

export const FRIEND_WINDOW_MS = 60 * 60 * 1000;
/** `sendFriendRequest` never answers faster than this, whatever the email is. */
export const MIN_SEND_DURATION_MS = 1200;

/** A person as friends see them: the effective name and picture and the email. */
export type FriendProfile = MemberProfile;

/** A request document as the logic sees it (times in ms). */
export interface RequestDoc {
  id: string;
  fromUid: string;
  toUid: string;
  fromName: string;
  fromPhotoURL: string | null;
  /** The email the sender typed. */
  toEmail: string;
  status: FriendRequestStatus;
  createdAtMs: number;
  expiresAtMs: number;
}

/** An account found by email or uid: only an approved, enabled account is ever returned. */
export interface FriendAccount {
  uid: string;
  profile: FriendProfile;
}

export interface FriendsTx {
  getRequest(id: string): Promise<RequestDoc | null>;
  /** The caller's outgoing requests with status `pending`, expired ones included (the logic filters). */
  listOutgoingPending(uid: string, limit: number): Promise<RequestDoc[]>;
  hasFriend(uid: string, friendUid: string): Promise<boolean>;
  /** Number of friends, counted up to `limit`. */
  countFriends(uid: string, limit: number): Promise<number>;
  setRequest(doc: RequestDoc): void;
  /** True when the recipient declined this request (`users/{toUid}/friendRequestStates/{id}`). */
  isDeclined(toUid: string, requestId: string): Promise<boolean>;
  /** The end of the resend cooldown the server holds for this request id (a decline), or null. */
  getCooldownUntil(requestId: string): Promise<number | null>;
  /** Sets the status and the expiry of an existing request (only ever to `accepted`). */
  closeRequest(id: string, status: FriendRequestStatus, expiresAtMs: number): void;
  /**
   * Records a decline WITHOUT touching the request document (the sender reads it): the recipient's
   * marker (expires with the request) and the server-only resend cooldown.
   */
  recordDecline(request: RequestDoc, cooldownUntilMs: number): void;
  /** Deletes the request and the recipient's marker for it. The cooldown, if any, stays. */
  deleteRequest(request: RequestDoc): void;
  setFriend(uid: string, friendUid: string, profile: FriendProfile, sinceMs: number): void;
  deleteFriend(uid: string, friendUid: string): void;
}

export interface FriendsStore {
  /** The approved, enabled account with this email, or null (unknown, pending, blocked, disabled). */
  findApprovedByEmail(email: string): Promise<FriendAccount | null>;
  /** The approved, enabled account with this uid, or null. */
  getApproved(uid: string): Promise<FriendAccount | null>;
  /**
   * Counts one new request against the person's hourly limit in a transaction; false when the limit
   * is used up (nothing is counted then).
   */
  claimRequest(uid: string, nowMs: number, limit: number, windowMs: number): Promise<boolean>;
  /** Number of friends, counted up to `limit` (outside a transaction). */
  countFriends(uid: string, limit: number): Promise<number>;
  /** Live outgoing pending requests (not expired), up to `limit` (outside a transaction). */
  countOutgoingPending(uid: string, nowMs: number, limit: number): Promise<number>;
  getRequest(id: string): Promise<RequestDoc | null>;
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
// sendFriendRequest
// ---------------------------------------------------------------------------------------------

export interface SendDeps {
  /** Waits this many ms (tests replace it). */
  sleep(ms: number): Promise<void>;
  /** Clock in ms (tests replace it). */
  now(): number;
}

export const realSendDeps: SendDeps = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

type SendOutcome = 'created' | 'accepted' | 'ignored';

/**
 * Sends a friend request to the account with this email. ALWAYS resolves with the same value for
 * every email; it throws only for reasons that depend on the caller alone (an hourly limit, 100
 * friends, 20 pending), all checked before the email is looked up.
 */
export async function sendFriendRequest(
  store: FriendsStore,
  caller: FriendCaller,
  email: string,
  deps: SendDeps = realSendDeps,
): Promise<{ ok: true }> {
  const startedMs = deps.now();
  const nowMs = startedMs;

  // 1. Limits that depend on the caller alone. Every call counts, whatever the email.
  if (
    !(await store.claimRequest(caller.uid, nowMs, FRIEND_LIMITS.requestsPerHour, FRIEND_WINDOW_MS))
  ) {
    throw new HttpsError(
      'resource-exhausted',
      `You can send ${FRIEND_LIMITS.requestsPerHour} friend requests an hour. Try again later.`,
      { reason: 'friend-request-rate-limited' },
    );
  }
  if (
    (await store.countFriends(caller.uid, FRIEND_LIMITS.maxFriends)) >= FRIEND_LIMITS.maxFriends
  ) {
    throw new HttpsError('failed-precondition', 'You have reached the friend limit.', {
      reason: 'friend-limit',
    });
  }
  if (
    (await store.countOutgoingPending(caller.uid, nowMs, FRIEND_LIMITS.maxOutgoingPending)) >=
    FRIEND_LIMITS.maxOutgoingPending
  ) {
    throw new HttpsError('failed-precondition', 'You have too many requests waiting.', {
      reason: 'friend-pending-limit',
    });
  }

  // 2. Everything that depends on who the email belongs to is silent: a failure is logged, never shown.
  let outcome: SendOutcome = 'ignored';
  let created: RequestDoc | null = null;
  try {
    const target = await store.findApprovedByEmail(email);
    if (target && target.uid !== caller.uid) {
      const result = await store.transaction((tx) =>
        sendInTransaction(tx, caller, target, email, nowMs),
      );
      outcome = result.outcome;
      created = result.request;
    }
    if (outcome === 'created' && created) {
      await store.notifyRequest(created).catch((error: unknown) => {
        logger.warn('Could not notify the recipient of a friend request', { error });
      });
    }
  } catch (error) {
    logger.warn('A friend request could not be stored', { error });
  }

  // 3. The same duration whether or not an account was found.
  const remaining = MIN_SEND_DURATION_MS - (deps.now() - startedMs);
  if (remaining > 0) await deps.sleep(remaining);
  return { ok: true };
}

async function sendInTransaction(
  tx: FriendsTx,
  caller: FriendCaller,
  target: FriendAccount,
  email: string,
  nowMs: number,
): Promise<{ outcome: SendOutcome; request: RequestDoc | null }> {
  const callerProfile = actorProfile(caller);
  const outId = friendRequestId(caller.uid, target.uid);
  const inId = friendRequestId(target.uid, caller.uid);

  // Reads first.
  const [alreadyFriends, out, incoming, incomingDeclined, cooldownUntil, pending, myFriends] =
    await Promise.all([
      tx.hasFriend(caller.uid, target.uid),
      tx.getRequest(outId),
      tx.getRequest(inId),
      tx.isDeclined(caller.uid, inId),
      tx.getCooldownUntil(outId),
      tx.listOutgoingPending(caller.uid, FRIEND_LIMITS.maxOutgoingPending + 1),
      tx.countFriends(caller.uid, FRIEND_LIMITS.maxFriends),
    ]);
  const ignored = { outcome: 'ignored' as const, request: null };
  if (alreadyFriends) return ignored;
  if (myFriends >= FRIEND_LIMITS.maxFriends) return ignored;

  // Both asked each other: the second request is an accept (unless the caller declined it).
  if (livePending(incoming, nowMs) && !incomingDeclined) {
    const theirFriends = await tx.countFriends(target.uid, FRIEND_LIMITS.maxFriends);
    if (theirFriends >= FRIEND_LIMITS.maxFriends) return ignored;
    tx.setFriend(caller.uid, target.uid, target.profile, nowMs);
    tx.setFriend(target.uid, caller.uid, callerProfile, nowMs);
    tx.closeRequest(inId, 'accepted', nowMs + FRIEND_LIMITS.acceptedKeepMs);
    if (out) tx.deleteRequest(out);
    return { outcome: 'accepted', request: null };
  }

  // Already waiting (a declined one looks the same to the sender), or inside the cooldown after a
  // decline: nothing is stored.
  if (out && out.status === 'pending' && live(out, nowMs)) return ignored;
  if (cooldownUntil !== null && cooldownUntil > nowMs) return ignored;
  const waiting = pending.filter((r) => livePending(r, nowMs) && r.id !== outId).length;
  if (waiting >= FRIEND_LIMITS.maxOutgoingPending) return ignored;

  const request: RequestDoc = {
    id: outId,
    fromUid: caller.uid,
    toUid: target.uid,
    fromName: callerProfile.displayName.slice(0, 200),
    fromPhotoURL: callerProfile.photoURL,
    toEmail: email.slice(0, 320),
    status: 'pending',
    createdAtMs: nowMs,
    expiresAtMs: nowMs + FRIEND_LIMITS.requestExpiryMs,
  };
  tx.setRequest(request);
  return { outcome: 'created', request };
}

// ---------------------------------------------------------------------------------------------
// respondFriendRequest
// ---------------------------------------------------------------------------------------------

/**
 * The recipient answers. An unknown request, someone else's request and an answered one all give the
 * same `not-found`. Accepting creates both friend docs and closes the request in one transaction;
 * declining leaves the request document untouched (the sender reads it, so a decline must not be
 * learnable from data) and records the decline in two places only the server and the recipient can
 * see: the recipient's marker and the sender's resend cooldown.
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
    if (!input.accept) {
      // The request document stays exactly as the sender sees it.
      tx.recordDecline(request, nowMs + FRIEND_LIMITS.resendCooldownMs);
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
    // A request the other way round, if any, is now pointless.
    if (reverse) tx.deleteRequest(reverse);
    return { status: 'accepted' as const };
  });
}

// ---------------------------------------------------------------------------------------------
// cancelFriendRequest and removeFriend
// ---------------------------------------------------------------------------------------------

/**
 * The sender takes back a request that is still pending. Silent and idempotent: a request that is
 * missing, not theirs or already answered changes nothing and answers the same. After a decline the
 * resend cooldown stays (it is a separate server-only record), so canceling does not skip it.
 */
export async function cancelFriendRequest(
  store: FriendsStore,
  caller: FriendCaller,
  requestId: string,
): Promise<{ ok: true }> {
  await store.transaction(async (tx) => {
    const request = await tx.getRequest(requestId);
    if (request && request.fromUid === caller.uid && request.status === 'pending') {
      tx.deleteRequest(request);
    }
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
