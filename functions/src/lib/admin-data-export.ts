import { getAuth } from 'firebase-admin/auth';
import { FieldPath, Timestamp, type Firestore, type Query } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { decideExportClaim, type ExportStore, type RawChildDoc, type RawDoc } from './data-export';

/**
 * Admin SDK adapter for the personal data export. Reads only what the export may show: queries select
 * the needed fields, so push token values, hashes and webhook URLs beyond a host are never loaded.
 * Every access goes through the `Firestore` from `db()` (the named database).
 */

const raw = (d: FirebaseFirestore.QueryDocumentSnapshot): RawDoc => ({ id: d.id, data: d.data() });
const child = (d: FirebaseFirestore.QueryDocumentSnapshot): RawChildDoc => ({
  ...raw(d),
  parentId: d.ref.parent.parent?.id ?? '',
});

async function many(query: Query): Promise<RawDoc[]> {
  return (await query.get()).docs.map(raw);
}

export function adminExportStore(firestore: Firestore): ExportStore {
  const userRef = (uid: string) => firestore.collection('users').doc(uid);
  const sub = (uid: string, name: string) => userRef(uid).collection(name);

  return {
    async claimExport(uid, nowMs, minIntervalMs) {
      return firestore.runTransaction(async (tx) => {
        const snap = await tx.get(userRef(uid));
        if (!snap.exists) throw new HttpsError('not-found', 'Your account was not found.');
        const last: unknown = snap.get('lastExportAt');
        const lastMs = last instanceof Timestamp ? last.toMillis() : null;
        const decision = decideExportClaim(lastMs, nowMs, minIntervalMs);
        if (decision.claimed)
          tx.update(userRef(uid), { lastExportAt: Timestamp.fromMillis(nowMs) });
        return decision;
      });
    },
    async getUser(uid) {
      const snap = await userRef(uid).get();
      return snap.exists ? (snap.data() ?? null) : null;
    },
    async getAuthRecord(uid) {
      try {
        const user = await getAuth().getUser(uid);
        const iso = (v: string | undefined) => {
          const t = v ? new Date(v).getTime() : NaN;
          return Number.isNaN(t) ? null : new Date(t).toISOString();
        };
        return {
          providers: user.providerData.map((p) => p.providerId),
          createdAt: iso(user.metadata.creationTime),
          lastSignInAt: iso(user.metadata.lastSignInTime),
        };
      } catch (error) {
        if ((error as { code?: unknown }).code === 'auth/user-not-found') return null;
        throw error;
      }
    },
    async listWorkspacesOf(uid, limit) {
      // Only this person's own role from `roles`, never the other members' entries.
      const snap = await firestore
        .collection('workspaces')
        .where('memberIds', 'array-contains', uid)
        .select('name', new FieldPath('roles', uid))
        .limit(limit)
        .get();
      return snap.docs.map(raw);
    },
    async getOwnMemberDocs(workspaceIds, uid) {
      if (workspaceIds.length === 0) return [];
      const refs = workspaceIds.map((id) =>
        firestore.collection('workspaces').doc(id).collection('members').doc(uid),
      );
      const snaps = await firestore.getAll(...refs, {
        fieldMask: ['displayName', 'photoURL', 'email', 'role', 'joinedAt'],
      });
      return snaps.map((s, i) => ({
        workspaceId: workspaceIds[i]!,
        data: s.exists ? (s.data() ?? null) : null,
      }));
    },
    async listTeamsOf(uid, limit) {
      // `memberUids` lists the other members: select only the name.
      const snap = await firestore
        .collectionGroup('teams')
        .where('memberUids', 'array-contains', uid)
        .select('name')
        .limit(limit)
        .get();
      return snap.docs.map(child);
    },
    async getWorkspaceNames(workspaceIds) {
      if (workspaceIds.length === 0) return {};
      const snaps = await firestore.getAll(
        ...workspaceIds.map((id) => firestore.collection('workspaces').doc(id)),
        { fieldMask: ['name'] },
      );
      const out: Record<string, string> = {};
      for (const s of snaps) {
        const name: unknown = s.get('name');
        if (s.exists && typeof name === 'string') out[s.id] = name;
      }
      return out;
    },
    listFavorites: (uid, limit) => many(sub(uid, 'favorites').limit(limit)),
    listRecents: (uid, limit) => many(sub(uid, 'recents').limit(limit)),
    listNotifications: (uid, limit) =>
      many(sub(uid, 'notifications').orderBy('createdAt', 'desc').limit(limit)),
    listPushDevices: (uid, limit) =>
      many(
        sub(uid, 'pushTokens')
          .select('platform', 'userAgent', 'createdAt', 'lastSeenAt')
          .limit(limit),
      ),
    async listPendingInvitesFor(email, limit) {
      const snap = await firestore
        .collectionGroup('invites')
        .where('email', '==', email)
        .where('status', '==', 'pending')
        .select('workspaceName', 'role', 'status', 'createdAt', 'expiresAt')
        .limit(limit)
        .get();
      return snap.docs.map(child);
    },
    listInboxThreads: (uid, limit) =>
      many(
        firestore
          .collection('inbox')
          .where('senderUid', '==', uid)
          .select('senderUid', 'kind', 'category', 'subject', 'status', 'createdAt')
          .limit(limit),
      ),
    listInboxMessages: (threadId, limit) =>
      many(
        firestore
          .collection('inbox')
          .doc(threadId)
          .collection('messages')
          .orderBy('seq')
          .select('authorRole', 'text', 'createdAt')
          .limit(limit),
      ),
    listApiTokens: (uid, limit) =>
      many(
        sub(uid, 'apiTokens')
          .select('name', 'prefix', 'scopes', 'createdAt', 'expiresAt', 'lastUsedAt', 'revokedAt')
          .limit(limit),
      ),
    listMcpGrants: (uid, limit) =>
      many(
        sub(uid, 'mcpGrants')
          .select('clientName', 'scopes', 'createdAt', 'lastUsedAt', 'revokedAt')
          .limit(limit),
      ),
    async listWebhooksBy(uid, limit) {
      const snap = await firestore
        .collectionGroup('webhooks')
        .where('createdBy', '==', uid)
        .select('name', 'url', 'events', 'enabled', 'createdAt')
        .limit(limit)
        .get();
      return snap.docs.map(child);
    },
    async listIncomingHooksBy(uid, limit) {
      const snap = await firestore
        .collectionGroup('incomingHooks')
        .where('createdBy', '==', uid)
        .select('name', 'enabled', 'createdAt', 'lastUsedAt')
        .limit(limit)
        .get();
      return snap.docs.map(child);
    },
    async getBoardWorkspaceIds(boardIds) {
      if (boardIds.length === 0) return {};
      const snaps = await firestore.getAll(
        ...boardIds.map((id) => firestore.collection('boards').doc(id)),
        { fieldMask: ['workspaceId'] },
      );
      const out: Record<string, string> = {};
      for (const s of snaps) {
        const ws: unknown = s.get('workspaceId');
        if (s.exists && typeof ws === 'string') out[s.id] = ws;
      }
      return out;
    },
    listCalendarFeeds: (uid, limit) =>
      many(
        sub(uid, 'calendarFeeds')
          .select(
            'name',
            'kind',
            'boardId',
            'workspaceId',
            'columnIds',
            'includeDone',
            'createdAt',
            'lastFetchedAt',
            'pausedAt',
          )
          .limit(limit),
      ),
    listFriends: (uid, limit) =>
      many(sub(uid, 'friends').select('displayName', 'since').limit(limit)),
    async listFriendRequests(uid, limit) {
      const fields = ['fromUid', 'fromName', 'status', 'createdAt', 'expiresAt'] as const;
      const [sent, received] = await Promise.all(
        ['fromUid', 'toUid'].map((field) =>
          many(
            firestore
              .collection('friendRequests')
              .where(field, '==', uid)
              .select(...fields)
              .limit(limit),
          ),
        ),
      );
      return [...(sent ?? []), ...(received ?? [])].slice(0, limit);
    },
    async listDeclinedRequestIds(uid, limit) {
      const snap = await sub(uid, 'friendRequestStates').select().limit(limit).get();
      return snap.docs.map((d) => d.id);
    },
    async getBoardNames(boardIds) {
      if (boardIds.length === 0) return {};
      const snaps = await firestore.getAll(
        ...boardIds.map((id) => firestore.collection('boards').doc(id)),
        { fieldMask: ['name'] },
      );
      const out: Record<string, string> = {};
      for (const s of snaps) {
        const name: unknown = s.get('name');
        if (s.exists && typeof name === 'string') out[s.id] = name;
      }
      return out;
    },
    listDocsCreatedBy: (uid, limit) =>
      many(
        firestore
          .collection('docs')
          .where('createdBy', '==', uid)
          .select('workspaceId', 'name', 'createdAt')
          .limit(limit),
      ),
  };
}
