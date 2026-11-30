import type { AccountStatus, CalendarFeedKind } from '@atrium/shared';
import type { BoardAccessRecord } from '../webhooks/store';

/**
 * Storage seam for calendar subscription feeds (CAL-1). The logic (`manage.ts`, `api/calendar.ts`,
 * `pause.ts`) talks to this interface so it is unit tested with the in-memory fake;
 * `admin-store.ts` adapts Firestore (Timestamps there, epoch milliseconds here).
 */

/** `users/{uid}/calendarFeeds/{feedId}`. Never holds the secret, its hash or the URL. */
export interface CalendarFeedRecord {
  name: string;
  kind: CalendarFeedKind;
  boardId: string | null;
  workspaceId: string | null;
  columnIds: string[] | null;
  includeDone: boolean;
  /** First characters of the secret, for the settings card. */
  prefix: string;
  createdAt: number;
  updatedAt: number;
  lastFetchedAt: number | null;
  pausedAt: number | null;
  /**
   * Set by a reset or a resume: the daily pause counts idle time from here too, so a feed the
   * person just turned back on is not paused again that night. Absent on older feeds.
   */
  resumedAt?: number | null;
}

/** `calendarFeedIndex/{sha256hex}`. */
export interface CalendarFeedIndexRecord {
  uid: string;
  feedId: string;
}

export interface CalendarBoardRecord extends BoardAccessRecord {
  /** `active`, `archived` or `deleted`; `null` when the field is missing. */
  state: string | null;
  columns: Array<{ id: string; type: string }>;
}

export type CalendarFeedPatch = Partial<
  Pick<
    CalendarFeedRecord,
    'name' | 'columnIds' | 'includeDone' | 'pausedAt' | 'resumedAt' | 'updatedAt'
  >
>;

export interface CalendarFeedStore {
  newId(): string;
  getBoard(boardId: string): Promise<CalendarBoardRecord | null>;
  /** The workspace's `roles` map; null when it does not exist. */
  getWorkspaceRoles(workspaceId: string): Promise<BoardAccessRecord['roles']>;
  getFeed(uid: string, feedId: string): Promise<CalendarFeedRecord | null>;
  /**
   * Creates the feed and its index document in one transaction unless the person already has `max`
   * feeds. Resolves false (nothing written) when full.
   */
  createFeedIfRoom(args: {
    uid: string;
    feedId: string;
    doc: CalendarFeedRecord;
    hash: string;
    now: number;
    max: number;
  }): Promise<boolean>;
  updateFeed(uid: string, feedId: string, patch: CalendarFeedPatch): Promise<void>;
  /**
   * One transaction: deletes the feed's index document(s), writes one for `hash`, sets the new
   * `prefix` and `updatedAt`, sets `resumedAt` and clears `pausedAt`. The old URL stops working at once.
   */
  replaceHash(args: {
    uid: string;
    feedId: string;
    hash: string;
    prefix: string;
    now: number;
  }): Promise<void>;
  /** Removes the feed and its index document(s). Resolves false when there was no such feed. */
  deleteFeed(uid: string, feedId: string): Promise<boolean>;
  getIndex(hash: string): Promise<CalendarFeedIndexRecord | null>;
  /** `users/{uid}.accountStatus`, `null` when missing. */
  getAccountStatus(uid: string): Promise<AccountStatus | null>;
  touchLastFetched(uid: string, feedId: string, now: number): Promise<void>;
  /**
   * One page of the feeds a daily pause may touch, ordered by document path. `fetched` pages through
   * feeds fetched before `cutoffMs`, `never` through feeds never fetched (`lastFetchedAt` null). A row
   * `qualifies` when it is not paused and idle by the 180-day rule (never fetched: created before
   * the cutoff). Paused feeds are returned too (with `qualifies: false`) so a caller can page past
   * them: no composite index is needed. `next` is the cursor for the following page, or null at the
   * end. May throw a Firestore `FAILED_PRECONDITION` while the index is still building.
   */
  listIdleFeedsPage(args: {
    cutoffMs: number;
    mode: 'fetched' | 'never';
    after: string | null;
    pageSize: number;
  }): Promise<{
    feeds: Array<{ uid: string; feedId: string; qualifies: boolean }>;
    next: string | null;
  }>;
  pauseFeed(uid: string, feedId: string, now: number): Promise<void>;
}
