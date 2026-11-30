import type { AccountStatus } from '@atrium/shared';
import type {
  CalendarBoardRecord,
  CalendarFeedIndexRecord,
  CalendarFeedRecord,
  CalendarFeedStore,
} from './store';

/** In-memory `CalendarFeedStore` for unit tests. Same semantics as the Firestore adapter. */
export interface FakeCalendarFeedStore extends CalendarFeedStore {
  boards: Map<string, CalendarBoardRecord>;
  workspaces: Map<string, Record<string, 'owner' | 'admin' | 'member' | 'viewer'>>;
  /** Keyed `uid/feedId`. */
  feeds: Map<string, CalendarFeedRecord>;
  index: Map<string, CalendarFeedIndexRecord>;
  accounts: Map<string, AccountStatus>;
  /** When set, `listIdleFeeds` throws it (a missing index). */
  listError: unknown;
}

const key = (uid: string, feedId: string) => `${uid}/${feedId}`;

export function fakeCalendarFeedStore(): FakeCalendarFeedStore {
  let seq = 0;
  const feeds = new Map<string, CalendarFeedRecord>();
  const index = new Map<string, CalendarFeedIndexRecord>();
  const dropIndex = (uid: string, feedId: string) => {
    for (const [hash, rec] of index)
      if (rec.uid === uid && rec.feedId === feedId) index.delete(hash);
  };
  const store: FakeCalendarFeedStore = {
    boards: new Map(),
    workspaces: new Map(),
    feeds,
    index,
    accounts: new Map(),
    listError: undefined,
    newId: () => `feed${String(++seq).padStart(6, '0')}`,
    async getBoard(boardId) {
      return store.boards.get(boardId) ?? null;
    },
    async getWorkspaceRoles(workspaceId) {
      return store.workspaces.get(workspaceId) ?? null;
    },
    async getFeed(uid, feedId) {
      const f = feeds.get(key(uid, feedId));
      return f ? { ...f } : null;
    },
    async createFeedIfRoom({ uid, feedId, doc, hash, max }) {
      const count = [...feeds.keys()].filter((k) => k.startsWith(`${uid}/`)).length;
      if (count >= max) return false;
      feeds.set(key(uid, feedId), { ...doc });
      index.set(hash, { uid, feedId });
      return true;
    },
    async updateFeed(uid, feedId, patch) {
      const current = feeds.get(key(uid, feedId));
      if (!current) throw new Error('NOT_FOUND');
      feeds.set(key(uid, feedId), { ...current, ...patch });
    },
    async replaceHash({ uid, feedId, hash, prefix, now }) {
      const current = feeds.get(key(uid, feedId));
      if (!current) throw new Error('NOT_FOUND');
      dropIndex(uid, feedId);
      index.set(hash, { uid, feedId });
      feeds.set(key(uid, feedId), {
        ...current,
        prefix,
        updatedAt: now,
        pausedAt: null,
        resumedAt: now,
      });
    },
    async deleteFeed(uid, feedId) {
      dropIndex(uid, feedId);
      return feeds.delete(key(uid, feedId));
    },
    async getIndex(hash) {
      const r = index.get(hash);
      return r ? { ...r } : null;
    },
    async getAccountStatus(uid) {
      return store.accounts.get(uid) ?? null;
    },
    async touchLastFetched(uid, feedId, now) {
      const current = feeds.get(key(uid, feedId));
      if (current) feeds.set(key(uid, feedId), { ...current, lastFetchedAt: now });
    },
    async listIdleFeedsPage({ cutoffMs, mode, after, pageSize }) {
      if (store.listError !== undefined) throw store.listError;
      const matching = [...feeds.entries()]
        .filter(([, f]) =>
          mode === 'fetched'
            ? f.lastFetchedAt !== null && f.lastFetchedAt < cutoffMs
            : f.lastFetchedAt === null,
        )
        .filter(([k]) => after === null || k > after)
        .sort(([a], [b]) => a.localeCompare(b));
      const page = matching.slice(0, pageSize);
      return {
        feeds: page.map(([k, f]) => {
          const [uid, feedId] = k.split('/') as [string, string];
          return {
            uid,
            feedId,
            qualifies:
              f.pausedAt === null &&
              (mode === 'fetched' || f.createdAt < cutoffMs) &&
              (f.resumedAt == null || f.resumedAt < cutoffMs),
          };
        }),
        next: matching.length > pageSize ? (page.at(-1)?.[0] ?? null) : null,
      };
    },
    async pauseFeed(uid, feedId, now) {
      const current = feeds.get(key(uid, feedId));
      if (current) feeds.set(key(uid, feedId), { ...current, pausedAt: now });
    },
  };
  return store;
}
