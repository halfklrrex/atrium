import { randomUUID } from 'node:crypto';
import type { AccountStatus, BoardRole, WorkspaceRole } from '@atrium/shared';
import {
  Timestamp,
  type DocumentSnapshot,
  type Firestore,
  type QuerySnapshot,
} from 'firebase-admin/firestore';
import type { CalendarFeedRecord, CalendarFeedStore } from './store';

/**
 * Adapts the Admin SDK (named database via `db()`) to `CalendarFeedStore`. Times are Timestamps in
 * Firestore and epoch milliseconds here. The index collection `calendarFeedIndex` is keyed by the
 * SHA-256 hex of `feedId.secret`; a query by `uid` and `feedId` (two single-field equalities, no
 * composite index) finds the documents to replace or delete.
 */

export const CALENDAR_FEEDS = 'calendarFeeds';
export const CALENDAR_FEED_INDEX = 'calendarFeedIndex';

const TIME_KEYS = new Set(['createdAt', 'updatedAt', 'lastFetchedAt', 'pausedAt']);

function toFirestore(doc: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc)) {
    out[key] =
      TIME_KEYS.has(key) && typeof value === 'number' ? Timestamp.fromMillis(value) : value;
  }
  return out;
}

function fromFirestore(snap: DocumentSnapshot): CalendarFeedRecord | null {
  const data = snap.data();
  if (!data) return null;
  const at = (v: unknown) => (v instanceof Timestamp ? v.toMillis() : null);
  return {
    name: String(data.name ?? ''),
    kind: data.kind === 'board' ? 'board' : 'my_work',
    boardId: typeof data.boardId === 'string' ? data.boardId : null,
    workspaceId: typeof data.workspaceId === 'string' ? data.workspaceId : null,
    columnIds: Array.isArray(data.columnIds) ? data.columnIds.map(String) : null,
    includeDone: data.includeDone === true,
    prefix: String(data.prefix ?? ''),
    createdAt: at(data.createdAt) ?? 0,
    updatedAt: at(data.updatedAt) ?? 0,
    lastFetchedAt: at(data.lastFetchedAt),
    pausedAt: at(data.pausedAt),
  };
}

export function adminCalendarFeedStore(firestore: Firestore): CalendarFeedStore {
  const boards = firestore.collection('boards');
  const users = firestore.collection('users');
  const feeds = (uid: string) => users.doc(uid).collection(CALENDAR_FEEDS);
  const index = firestore.collection(CALENDAR_FEED_INDEX);
  const indexOf = (uid: string, feedId: string) =>
    index.where('uid', '==', uid).where('feedId', '==', feedId);

  return {
    newId: () => randomUUID().replace(/-/g, '').slice(0, 20),

    async getBoard(boardId) {
      const board = await boards.doc(boardId).get();
      if (!board.exists) return null;
      const workspaceId = String(board.get('workspaceId') ?? '');
      const ws = workspaceId
        ? await firestore.collection('workspaces').doc(workspaceId).get()
        : null;
      const columns = board.get('columns') as Array<{ id?: unknown; type?: unknown }> | undefined;
      return {
        board: {
          workspaceId,
          kind: board.get('kind'),
          access: (board.get('access') as Record<string, BoardRole> | undefined) ?? {},
        },
        roles: ws?.exists
          ? ((ws.get('roles') as Record<string, WorkspaceRole> | undefined) ?? {})
          : null,
        state: typeof board.get('state') === 'string' ? (board.get('state') as string) : null,
        columns: (columns ?? []).map((c) => ({ id: String(c.id), type: String(c.type) })),
      };
    },

    async getWorkspaceRoles(workspaceId) {
      const ws = await firestore.collection('workspaces').doc(workspaceId).get();
      return ws.exists
        ? ((ws.get('roles') as Record<string, WorkspaceRole> | undefined) ?? {})
        : null;
    },

    async getFeed(uid, feedId) {
      return fromFirestore(await feeds(uid).doc(feedId).get());
    },

    async createFeedIfRoom({ uid, feedId, doc, hash, now, max }) {
      return await firestore.runTransaction(async (tx) => {
        const existing = await tx.get(feeds(uid).select());
        if (existing.size >= max) return false;
        tx.create(feeds(uid).doc(feedId), toFirestore(doc));
        tx.create(index.doc(hash), { uid, feedId, createdAt: Timestamp.fromMillis(now) });
        return true;
      });
    },

    async updateFeed(uid, feedId, patch) {
      await feeds(uid).doc(feedId).update(toFirestore(patch));
    },

    async replaceHash({ uid, feedId, hash, prefix, now }) {
      await firestore.runTransaction(async (tx) => {
        const old = await tx.get(indexOf(uid, feedId));
        for (const d of old.docs) tx.delete(d.ref);
        tx.set(index.doc(hash), { uid, feedId, createdAt: Timestamp.fromMillis(now) });
        tx.update(feeds(uid).doc(feedId), {
          prefix,
          updatedAt: Timestamp.fromMillis(now),
          pausedAt: null,
        });
      });
    },

    async deleteFeed(uid, feedId) {
      return await firestore.runTransaction(async (tx) => {
        const ref = feeds(uid).doc(feedId);
        const snap = await tx.get(ref);
        const old = await tx.get(indexOf(uid, feedId));
        for (const d of old.docs) tx.delete(d.ref);
        if (!snap.exists) return false;
        tx.delete(ref);
        return true;
      });
    },

    async getIndex(hash) {
      const snap = await index.doc(hash).get();
      const uid: unknown = snap.get('uid');
      const feedId: unknown = snap.get('feedId');
      return snap.exists && typeof uid === 'string' && typeof feedId === 'string'
        ? { uid, feedId }
        : null;
    },

    async getAccountStatus(uid) {
      const status: unknown = (await users.doc(uid).get()).get('accountStatus');
      return status === 'pending' || status === 'approved' || status === 'blocked'
        ? (status as AccountStatus)
        : null;
    },

    async touchLastFetched(uid, feedId, now) {
      await feeds(uid)
        .doc(feedId)
        .update({ lastFetchedAt: Timestamp.fromMillis(now) });
    },

    async listIdleFeeds(cutoffMs, limit) {
      const cutoff = Timestamp.fromMillis(cutoffMs);
      const out: Array<{ uid: string; feedId: string }> = [];
      const take = (snap: QuerySnapshot, pick: (d: DocumentSnapshot) => boolean) => {
        for (const d of snap.docs) {
          const uid = d.ref.parent.parent?.id;
          if (uid && out.length < limit && d.get('pausedAt') == null && pick(d)) {
            out.push({ uid, feedId: d.id });
          }
        }
      };
      // Fetched before the cutoff (a single-field range on the collection-group override).
      take(
        await firestore
          .collectionGroup(CALENDAR_FEEDS)
          .where('lastFetchedAt', '<', cutoff)
          .limit(limit)
          .get(),
        () => true,
      );
      // Never fetched: judged by creation time, in memory.
      if (out.length < limit) {
        const never = await firestore
          .collectionGroup(CALENDAR_FEEDS)
          .where('lastFetchedAt', '==', null)
          .limit(500)
          .get();
        take(never, (d) => {
          const created: unknown = d.get('createdAt');
          return created instanceof Timestamp && created.toMillis() < cutoffMs;
        });
      }
      return out;
    },

    async pauseFeed(uid, feedId, now) {
      await feeds(uid)
        .doc(feedId)
        .update({ pausedAt: Timestamp.fromMillis(now) });
    },
  };
}
