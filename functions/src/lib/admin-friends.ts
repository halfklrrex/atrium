import { accountStatusFromClaims, friendRequestStatusSchema } from '@atrium/shared';
import { getAuth } from 'firebase-admin/auth';
import {
  Timestamp,
  type DocumentData,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { adminNotificationStore } from './admin-notifications';
import { ACCOUNT_NOTIFICATION_REF } from './account-admin';
import {
  type FriendAccount,
  type FriendProfile,
  type FriendSyncStore,
  type FriendsStore,
  type FriendsTx,
  type RequestDoc,
} from './friends';
import { actorProfile } from './membership';
import { withIdentity } from './identity-admin';
import { notificationId, type NewNotification } from './notifications';

/** gRPC status `NOT_FOUND`, which `update()` rejects with when the document is gone. */
const NOT_FOUND = 5;

/** Field of `users/{uid}`, written only here: the times (ms) of the friend requests sent in the last hour. */
const REQUEST_LOG_FIELD = 'friendRequestTimesMs';

const ms = (value: unknown): number =>
  value instanceof Timestamp ? value.toMillis() : typeof value === 'number' ? value : 0;

function requestOf(id: string, d: DocumentData): RequestDoc | null {
  const status = friendRequestStatusSchema.safeParse(d.status);
  if (!status.success || typeof d.fromUid !== 'string' || typeof d.toUid !== 'string') return null;
  return {
    id,
    fromUid: d.fromUid,
    toUid: d.toUid,
    fromName: typeof d.fromName === 'string' ? d.fromName : '',
    fromPhotoURL: typeof d.fromPhotoURL === 'string' ? d.fromPhotoURL : null,
    toEmail: typeof d.toEmail === 'string' ? d.toEmail : '',
    status: status.data,
    createdAtMs: ms(d.createdAt),
    expiresAtMs: ms(d.expiresAt),
  };
}

const profileOf = (d: DocumentData | undefined): FriendProfile | null =>
  d
    ? {
        displayName: typeof d.displayName === 'string' ? d.displayName : '',
        photoURL: typeof d.photoURL === 'string' ? d.photoURL : null,
        email: typeof d.email === 'string' ? d.email : '',
      }
    : null;

/** Admin SDK adapter for the friend callables. */
export function adminFriendsStore(firestore: Firestore): FriendsStore {
  const userRef = (uid: string) => firestore.collection('users').doc(uid);
  const friendsCol = (uid: string) => userRef(uid).collection('friends');
  const requests = () => firestore.collection('friendRequests');
  /** The recipient's own "I declined this" marker (they read it, nobody else does). */
  const stateRef = (toUid: string, requestId: string) =>
    userRef(toUid).collection('friendRequestStates').doc(requestId);
  /** Server-only: the resend cooldown after a decline. */
  const cooldownRef = (requestId: string) =>
    firestore.collection('friendRequestCooldowns').doc(requestId);

  async function accountOf(user: {
    uid: string;
    email?: string;
    emailVerified: boolean;
    displayName?: string;
    photoURL?: string;
    disabled: boolean;
    customClaims?: Record<string, unknown>;
  }): Promise<FriendAccount | null> {
    if (user.disabled || accountStatusFromClaims(user.customClaims) !== 'approved') return null;
    const actor = await withIdentity(firestore, {
      uid: user.uid,
      email: user.email ?? null,
      emailVerified: user.emailVerified,
      displayName: user.displayName ?? null,
      photoURL: user.photoURL ?? null,
    });
    return { uid: user.uid, profile: actorProfile(actor) };
  }

  const tryUser = async (lookup: () => Promise<Parameters<typeof accountOf>[0]>) => {
    try {
      return await accountOf(await lookup());
    } catch (error) {
      if ((error as { code?: unknown }).code === 'auth/user-not-found') return null;
      throw error;
    }
  };

  const listPending = async (uid: string, limit: number, tx?: Transaction) => {
    const query = requests()
      .where('fromUid', '==', uid)
      .where('status', '==', 'pending')
      .limit(limit);
    const snap = await (tx ? tx.get(query) : query.get());
    return snap.docs.flatMap((d) => {
      const r = requestOf(d.id, d.data());
      return r ? [r] : [];
    });
  };

  const countFriendDocs = async (uid: string, limit: number, tx?: Transaction) => {
    const query = friendsCol(uid).select().limit(limit);
    const snap = await (tx ? tx.get(query) : query.get());
    return snap.size;
  };

  return {
    findApprovedByEmail: (email) => tryUser(() => getAuth().getUserByEmail(email)),
    getApproved: (uid) => tryUser(() => getAuth().getUser(uid)),

    claimRequest(uid, nowMs, limit, windowMs) {
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(userRef(uid));
        const raw: unknown = snap.get(REQUEST_LOG_FIELD);
        const recent = (Array.isArray(raw) ? raw : []).filter(
          (t): t is number => typeof t === 'number' && t > nowMs - windowMs,
        );
        if (recent.length >= limit) return false;
        tx.set(userRef(uid), { [REQUEST_LOG_FIELD]: [...recent, nowMs] }, { merge: true });
        return true;
      });
    },

    countFriends: (uid, limit) => countFriendDocs(uid, limit),
    async countOutgoingPending(uid, nowMs, limit) {
      const all = await listPending(uid, limit + 30);
      return all.filter((r) => r.expiresAtMs > nowMs).length;
    },

    async getRequest(id) {
      const snap = await requests().doc(id).get();
      return snap.exists ? requestOf(snap.id, snap.data() ?? {}) : null;
    },

    transaction(fn) {
      return firestore.runTransaction(async (t) => {
        const tx: FriendsTx = {
          async getRequest(id) {
            const snap = await t.get(requests().doc(id));
            return snap.exists ? requestOf(snap.id, snap.data() ?? {}) : null;
          },
          async isDeclined(toUid, requestId) {
            return (await t.get(stateRef(toUid, requestId))).exists;
          },
          async getCooldownUntil(requestId) {
            const snap = await t.get(cooldownRef(requestId));
            return snap.exists ? ms(snap.get('expiresAt')) : null;
          },
          listOutgoingPending: (uid, limit) => listPending(uid, limit, t),
          async hasFriend(uid, friendUid) {
            return (await t.get(friendsCol(uid).doc(friendUid))).exists;
          },
          countFriends: (uid, limit) => countFriendDocs(uid, limit, t),
          setRequest(r) {
            t.set(requests().doc(r.id), {
              fromUid: r.fromUid,
              toUid: r.toUid,
              fromName: r.fromName,
              fromPhotoURL: r.fromPhotoURL,
              toEmail: r.toEmail,
              status: r.status,
              createdAt: Timestamp.fromMillis(r.createdAtMs),
              expiresAt: Timestamp.fromMillis(r.expiresAtMs),
            });
            // A new request starts clean: an old decline marker must not hide it.
            t.delete(stateRef(r.toUid, r.id));
          },
          closeRequest(id, status, expiresAtMs) {
            t.update(requests().doc(id), { status, expiresAt: Timestamp.fromMillis(expiresAtMs) });
          },
          recordDecline(r, cooldownUntilMs) {
            t.set(stateRef(r.toUid, r.id), {
              state: 'declined',
              expiresAt: Timestamp.fromMillis(r.expiresAtMs),
            });
            t.set(cooldownRef(r.id), {
              fromUid: r.fromUid,
              toUid: r.toUid,
              expiresAt: Timestamp.fromMillis(cooldownUntilMs),
            });
          },
          deleteRequest(r) {
            t.delete(requests().doc(r.id));
            t.delete(stateRef(r.toUid, r.id));
          },
          setFriend(uid, friendUid, profile, sinceMs) {
            t.set(friendsCol(uid).doc(friendUid), {
              displayName: profile.displayName,
              photoURL: profile.photoURL,
              email: profile.email,
              since: Timestamp.fromMillis(sinceMs),
            });
          },
          deleteFriend(uid, friendUid) {
            t.delete(friendsCol(uid).doc(friendUid));
          },
        };
        return fn(tx);
      });
    },

    async notifyRequest(request) {
      const doc: NewNotification = {
        kind: 'friend_request',
        actorId: request.fromUid,
        actorName: request.fromName,
        actorPhotoURL: request.fromPhotoURL,
        workspaceId: ACCOUNT_NOTIFICATION_REF,
        boardId: ACCOUNT_NOTIFICATION_REF,
        boardName: '',
        itemId: ACCOUNT_NOTIFICATION_REF,
        itemName: '',
        updateId: null,
        replyId: null,
        columnId: null,
        snippet: '',
      };
      // The send time is in the id, so a request sent again after it expired notifies again.
      await adminNotificationStore(firestore).createNotification(
        request.toUid,
        notificationId('friend_request', `${request.id}-${request.createdAtMs}`, request.toUid),
        doc,
      );
    },
  };
}

/** Admin SDK adapter for refreshing friend docs after a name or picture change. */
export function adminFriendSyncStore(firestore: Firestore): FriendSyncStore {
  const friends = (uid: string) => firestore.collection('users').doc(uid).collection('friends');
  return {
    async listFriendUids(uid, limit) {
      const snap = await friends(uid).select().limit(limit).get();
      return snap.docs.map((d) => d.id);
    },
    async getFriendProfile(owner, friendUid) {
      const snap = await friends(owner).doc(friendUid).get();
      return snap.exists ? profileOf(snap.data()) : null;
    },
    async updateFriendProfile(owner, friendUid, profile) {
      try {
        await friends(owner).doc(friendUid).update({
          displayName: profile.displayName,
          photoURL: profile.photoURL,
          email: profile.email,
        });
      } catch (error) {
        // The friendship was removed in the meantime: nothing to refresh.
        if ((error as { code?: unknown }).code !== NOT_FOUND) throw error;
      }
    },
  };
}
