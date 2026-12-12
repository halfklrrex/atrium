import {
  avatarStoragePath,
  avatarStoragePrefix,
  identityOverrideOf,
  isSafeUid,
} from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { adminFriendSyncStore } from './admin-friends';
import { syncFriendProfiles } from './friends';
import { syncMemberProfiles } from './membership';
import { adminMemberProfileStore } from './membership-admin';
import type { IdentityStore } from './identity';
import { syncNotificationActors, type NotificationActorStore } from './notification-actors';
import { adminMcpStore } from '../mcp/oauth/admin-store';

/** Field of `users/{uid}`, written only here: the times (ms) of the changes in the last hour. */
const CHANGE_LOG_FIELD = 'identityChangeTimesMs';

/**
 * Admin SDK adapter for refreshing the actor copies on notifications: every notification the person
 * sent, across all recipients (collection group `notifications`, single-field index on `actorId`).
 */
export function adminNotificationActorStore(firestore: Firestore): NotificationActorStore {
  return {
    async listPage(actorId, cursor, limit) {
      let query = firestore.collectionGroup('notifications').where('actorId', '==', actorId);
      if (cursor) query = query.startAfter(cursor as DocumentSnapshot);
      const snap = await query.limit(limit).get();
      return {
        docs: snap.docs.map((d) => ({
          path: d.ref.path,
          actorName: d.get('actorName'),
          actorPhotoURL: d.get('actorPhotoURL'),
        })),
        cursor: snap.docs.at(-1) ?? null,
      };
    },
    async updateActors(paths, actorName, actorPhotoURL) {
      const batch = firestore.batch();
      for (const path of paths) batch.update(firestore.doc(path), { actorName, actorPhotoURL });
      await batch.commit();
    },
  };
}

/** Admin SDK adapter for `updateMyIdentity`. The avatar object is `avatars/{uid}/{photoVersion}.webp`. */
export function adminIdentityStore(firestore: Firestore): IdentityStore {
  const userRef = (uid: string) => firestore.collection('users').doc(uid);
  const safe = (uid: string): string => {
    if (!isSafeUid(uid)) throw new HttpsError('invalid-argument', 'Not a valid account id.');
    return uid;
  };
  const file = (uid: string, version: number) =>
    getStorage()
      .bucket()
      .file(avatarStoragePath(safe(uid), version));

  return {
    getAiUid: () => adminMcpStore(firestore).getAiUid(),

    async getAuthProfile(uid) {
      try {
        const user = await getAuth().getUser(uid);
        return {
          email: user.email ?? null,
          emailVerified: user.emailVerified,
          displayName: user.displayName ?? null,
          photoURL: user.photoURL ?? null,
        };
      } catch (error) {
        if ((error as { code?: unknown }).code === 'auth/user-not-found') return null;
        throw error;
      }
    },

    claimChange(uid, nowMs, limit, windowMs) {
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(userRef(uid));
        const raw: unknown = snap.get(CHANGE_LOG_FIELD);
        const recent = (Array.isArray(raw) ? raw : []).filter(
          (t): t is number => typeof t === 'number' && t > nowMs - windowMs,
        );
        if (recent.length >= limit) return false;
        tx.set(userRef(uid), { [CHANGE_LOG_FIELD]: [...recent, nowMs] }, { merge: true });
        return true;
      });
    },

    async getPhotoVersion(uid) {
      const snap = await userRef(uid).get();
      return identityOverrideOf(snap.exists ? snap.data() : null).photoVersion;
    },

    async putAvatar(uid, version, bytes) {
      await file(uid, version).save(Buffer.from(bytes), {
        resumable: false,
        contentType: 'image/webp',
        metadata: { cacheControl: 'public, max-age=31536000, immutable' },
      });
    },

    async deleteAvatarVersion(uid, version) {
      await file(uid, version).delete({ ignoreNotFound: true });
    },

    async deleteAvatarsExcept(uid, keepVersion) {
      const bucket = getStorage().bucket();
      const keep = keepVersion === null ? null : avatarStoragePath(safe(uid), keepVersion);
      const [files] = await bucket.getFiles({ prefix: avatarStoragePrefix(safe(uid)) });
      await Promise.all(
        files.filter((f) => f.name !== keep).map((f) => f.delete({ ignoreNotFound: true })),
      );
    },

    writeIdentity(uid, change) {
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(userRef(uid));
        const current = identityOverrideOf(snap.exists ? snap.data() : null);
        const update: Record<string, unknown> = { identityUpdatedAt: FieldValue.serverTimestamp() };
        let { displayNameOverride, photoVersion } = current;
        if (change.name !== undefined) {
          displayNameOverride = change.name;
          update.displayNameOverride = change.name;
        }
        if (change.picture && change.picture !== 'remove') {
          if (current.photoVersion !== null && change.picture.version <= current.photoVersion) {
            throw new HttpsError('aborted', 'Your picture changed at the same time. Try again.');
          }
          photoVersion = change.picture.version;
          update.photoVersion = photoVersion;
        } else if (change.picture === 'remove') {
          photoVersion = null;
          update.photoVersion = null;
        }
        tx.set(userRef(uid), update, { merge: true });
        return { displayNameOverride, photoVersion };
      });
    },

    syncMembers(actor) {
      return syncMemberProfiles(adminMemberProfileStore(firestore), actor);
    },

    syncFriends(actor) {
      return syncFriendProfiles(adminFriendSyncStore(firestore), actor);
    },

    syncNotifications(actor) {
      return syncNotificationActors(adminNotificationActorStore(firestore), actor);
    },
  };
}
