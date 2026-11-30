import { CALENDAR_FEED_PAUSE_AFTER_DAYS, type CalendarFeed } from '@atrium/shared';
import { CALENDAR_FEED_RESPONSE_INVALID } from '../../lib/calendar-feed-errors';
import { describeWait } from '../../pages/settings/data-export';

/** The only column types a feed can place on a calendar. */
export const FEED_COLUMN_TYPES: readonly string[] = ['date', 'timeline'];

export const UNAVAILABLE_TEXT = 'Calendar feeds are not available yet.';

export function isFeedColumn(column: { type: string }): boolean {
  return FEED_COLUMN_TYPES.includes(column.type);
}

// ---- subscribe links ------------------------------------------------------------------------------

/** One-click subscribe links for the three calendar apps. The https URL carries the secret. */
export function subscribeLinks(url: string, webcalUrl: string, name: string) {
  return {
    apple: webcalUrl,
    google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcalUrl)}`,
    outlook: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}&name=${encodeURIComponent(name)}`,
  };
}

/** `webcal://` hands over to the system calendar; the web links open in a new tab. */
export function openCalendarLink(link: string): void {
  if (link.startsWith('webcal://')) {
    window.location.href = link;
    return;
  }
  window.open(link, '_blank', 'noopener,noreferrer');
}

// ---- errors ---------------------------------------------------------------------------------------

export type FeedAction = 'create' | 'reset' | 'update' | 'delete';

export type FeedFailure =
  | { kind: 'unavailable' }
  | { kind: 'too-many-requests'; retryAfter: number }
  | { kind: 'too-many-feeds' }
  | { kind: 'board-not-readable' }
  | { kind: 'feed-gone' }
  | { kind: 'invalid-columns' }
  | { kind: 'account-not-approved' }
  | { kind: 'maybe-done' }
  | { kind: 'offline' }
  | { kind: 'other' };

interface ErrorShape {
  code?: unknown;
  message?: unknown;
  details?: { reason?: unknown; retryAfter?: unknown } | null;
}

/** Sorts a failed `manageCalendarFeed` call into what the person needs to be told. */
export function classifyFeedError(error: unknown, action: FeedAction): FeedFailure {
  const e = (error ?? {}) as ErrorShape;
  const code = typeof e.code === 'string' ? e.code.replace(/^functions\//, '') : '';
  const reason = typeof e.details?.reason === 'string' ? e.details.reason : '';
  if (reason === 'kill-switch') return { kind: 'unavailable' };
  if (reason === 'account-not-approved') return { kind: 'account-not-approved' };
  if (code === 'resource-exhausted') {
    return typeof e.details?.retryAfter === 'number'
      ? { kind: 'too-many-requests', retryAfter: e.details.retryAfter }
      : { kind: 'too-many-feeds' };
  }
  if (e.code === CALENDAR_FEED_RESPONSE_INVALID) return { kind: 'maybe-done' };
  if (code === 'not-found') {
    // The server words a missing board or workspace "Board not found." and a missing feed
    // "No such calendar feed.": an edit of a board feed can fail on either.
    const aboutBoard =
      typeof e.message === 'string' && /^(Board|Workspace) not found/i.test(e.message);
    return action === 'create' || aboutBoard
      ? { kind: 'board-not-readable' }
      : { kind: 'feed-gone' };
  }
  if (code === 'invalid-argument') return { kind: 'invalid-columns' };
  if (code === 'unavailable' || code === 'deadline-exceeded') return { kind: 'offline' };
  return { kind: 'other' };
}

/** Exact text for a failure the person has to read. */
export function describeFeedFailure(failure: FeedFailure, action: FeedAction): string {
  switch (failure.kind) {
    case 'unavailable':
      return UNAVAILABLE_TEXT;
    case 'too-many-requests':
      return `Too many requests. Wait ${describeWait(failure.retryAfter)} and try again.`;
    case 'too-many-feeds':
      return 'You already have 10 calendar feeds. Delete one first.';
    case 'board-not-readable':
      return "You can't open that board. Pick another one.";
    case 'feed-gone':
      return 'That feed no longer exists.';
    case 'invalid-columns':
      return 'Pick date or timeline columns of this board.';
    case 'account-not-approved':
      return "Your account isn't approved yet.";
    case 'maybe-done':
      return action === 'create'
        ? 'Your feed may have been created. Check the list before trying again.'
        : 'Your change may have been saved. Check the list before trying again.';
    case 'offline':
      return 'You appear to be offline. Try again in a moment.';
    case 'other':
      return action === 'create'
        ? 'Could not create the feed. Try again.'
        : action === 'update'
          ? 'Could not save the feed. Try again.'
          : action === 'reset'
            ? 'Could not reset the link. Try again.'
            : 'Could not delete the feed. Try again.';
  }
}

// ---- list text ------------------------------------------------------------------------------------

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** "just now", "2 hours ago", "yesterday", "5 days ago". */
export function describeAge(ms: number, now: number = Date.now()): string {
  const diff = Math.max(0, now - ms);
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${plural(Math.floor(diff / MINUTE), 'minute')} ago`;
  if (diff < DAY) return `${plural(Math.floor(diff / HOUR), 'hour')} ago`;
  if (diff < 2 * DAY) return 'yesterday';
  return `${plural(Math.floor(diff / DAY), 'day')} ago`;
}

/** The last part of a feed row. */
export function describeUsage(
  feed: Pick<CalendarFeed, 'lastFetchedAt' | 'pausedAt'>,
  now: number = Date.now(),
): string {
  if (feed.pausedAt) return `Not used for ${CALENDAR_FEED_PAUSE_AFTER_DAYS} days`;
  if (!feed.lastFetchedAt) return 'Not used yet';
  return `Last updated by your calendar ${describeAge(feed.lastFetchedAt.toMillis(), now)}`;
}

interface BoardLike {
  name: string;
  columns: readonly { id: string; title: string; type: string }[];
}

/** What a feed covers: "Everything assigned to you", or the board and its date columns. */
export function describeCoverage(
  feed: Pick<CalendarFeed, 'kind' | 'columnIds'>,
  board: BoardLike | null,
): string {
  if (feed.kind === 'my_work') return 'Everything assigned to you';
  if (!board) return "A board you can't open";
  const dated = board.columns.filter(isFeedColumn);
  const chosen = feed.columnIds ? dated.filter((c) => feed.columnIds?.includes(c.id)) : dated;
  const names = feed.columnIds === null ? 'All dates' : chosen.map((c) => c.title).join(', ');
  return names ? `${board.name} · ${names}` : board.name;
}
