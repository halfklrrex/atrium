import { CALENDAR_FEED_PAUSE_AFTER_DAYS } from '@atrium/shared';
import type { CalendarFeedStore } from './store';

/**
 * The daily pause (CAL-1 D6/Q7): a feed whose last fetch (or creation, when never fetched) is more
 * than 180 days old is paused (`pausedAt`), so it answers 404 until its owner resumes or resets it.
 * Runs inside the daily purge. At most `PAUSE_PER_RUN` feeds a run; the rest wait for tomorrow.
 * While the collection-group index is still building (Firestore `FAILED_PRECONDITION`, code 9) the
 * step logs a warning and finishes, like the deletion sweep, so it never fails the whole purge.
 */

export const PAUSE_PER_RUN = 200;
/** Documents read per page, and pages per mode and run (so a run reads at most 8,000 per mode). */
export const PAUSE_PAGE_SIZE = 200;
export const PAUSE_MAX_PAGES = 40;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface PauseLogger {
  info(message: string, data?: object): void;
  warn(message: string, data?: object): void;
}

const isMissingIndex = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 9 || code === 'failed-precondition';
};

/**
 * Walks the candidate feeds page by page, so feeds that are already paused (they stay in the
 * collection-group range forever) never use up the run's quota: only qualifying ones count.
 */
async function collectIdle(
  store: CalendarFeedStore,
  cutoffMs: number,
): Promise<Array<{ uid: string; feedId: string }>> {
  const idle: Array<{ uid: string; feedId: string }> = [];
  for (const mode of ['fetched', 'never'] as const) {
    let after: string | null = null;
    for (let page = 0; page < PAUSE_MAX_PAGES && idle.length < PAUSE_PER_RUN; page += 1) {
      const { feeds, next } = await store.listIdleFeedsPage({
        cutoffMs,
        mode,
        after,
        pageSize: PAUSE_PAGE_SIZE,
      });
      for (const f of feeds) {
        if (f.qualifies && idle.length < PAUSE_PER_RUN) idle.push({ uid: f.uid, feedId: f.feedId });
      }
      if (next === null) break;
      after = next;
    }
  }
  return idle;
}

/** Resolves with how many feeds were paused. */
export async function pauseIdleCalendarFeeds(
  store: CalendarFeedStore,
  now: number,
  logger: PauseLogger,
): Promise<number> {
  let idle: Array<{ uid: string; feedId: string }>;
  try {
    idle = await collectIdle(store, now - CALENDAR_FEED_PAUSE_AFTER_DAYS * DAY_MS);
  } catch (error) {
    if (isMissingIndex(error)) {
      logger.warn('Calendar feed pause skipped: the calendarFeeds index is not ready yet.');
      return 0;
    }
    throw error;
  }
  let paused = 0;
  for (const { uid, feedId } of idle) {
    await store.pauseFeed(uid, feedId, now);
    paused += 1;
  }
  if (paused > 0)
    logger.info(`Calendar feed pause finished: paused ${paused} idle feeds.`, { paused });
  return paused;
}
