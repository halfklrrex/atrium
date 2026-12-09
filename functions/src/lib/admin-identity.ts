import { avatarStoragePath, identityOverrideOf } from '@atrium/shared';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { syncMemberProfiles } from './membership';
import { adminMemberProfileStore } from './membership-admin';
import type { IdentityStore } from './identity';
import { adminMcpStore } from '../mcp/oauth/admin-store';

/** Field of `users/{uid}`, written only here: the times (ms) of the changes in the last hour. */
const CHANGE_LOG_FIELD = 'identityChangeTimesMs';

/** Admin SDK adapter for `updateMyIdentity`. The avatar object is `avatars/{uid}.webp`. */
export function adminIdentityStore(firestore: Firestore): IdentityStore {
  const userRef = (uid: string) => firestore.collection('users').doc(uid);
  const file = (uid: string) => getStorage().bucket().file(avatarStoragePath(uid));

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

    async putAvatar(uid, bytes) {
      await file(uid).save(Buffer.from(bytes), {
        resumable: false,
        contentType: 'image/webp',
        metadata: { cacheControl: 'public, max-age=31536000, immutable' },
      });
    },

    async deleteAvatar(uid) {
      await file(uid).delete({ ignoreNotFound: true });
    },

    writeIdentity(uid, change, nowMs) {
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(userRef(uid));
        const current = identityOverrideOf(snap.exists ? snap.data() : null);
        const update: Record<string, unknown> = { identityUpdatedAt: FieldValue.serverTimestamp() };
        let { displayNameOverride, photoVersion } = current;
        if (change.name !== undefined) {
          displayNameOverride = change.name;
          update.displayNameOverride = change.name;
        }
        if (change.picture === 'set') {
          photoVersion = Math.max((current.photoVersion ?? 0) + 1, nowMs);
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
  };
}
