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
const DAY_MS = 24 * 60 * 60 * 1000;

export interface PauseLogger {
  info(message: string, data?: object): void;
  warn(message: string, data?: object): void;
}

const isMissingIndex = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 9 || code === 'failed-precondition';
};

/** Resolves with how many feeds were paused. */
export async function pauseIdleCalendarFeeds(
  store: CalendarFeedStore,
  now: number,
  logger: PauseLogger,
): Promise<number> {
  let idle: Array<{ uid: string; feedId: string }>;
  try {
    idle = await store.listIdleFeeds(now - CALENDAR_FEED_PAUSE_AFTER_DAYS * DAY_MS, PAUSE_PER_RUN);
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
