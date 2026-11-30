import { describe, expect, it } from 'vitest';
import {
  classifyFeedError,
  describeAge,
  describeCoverage,
  describeFeedFailure,
  describeUsage,
  subscribeLinks,
} from './calendar-feeds';

const NOW = Date.UTC(2026, 10, 30, 12);
const at = (ms: number) => ({ toMillis: () => ms });
const err = (code: string, details?: Record<string, unknown>) => ({ code, details });

describe('classifyFeedError', () => {
  it('knows the kill switch by its reason, whatever the code', () => {
    expect(
      classifyFeedError(err('functions/failed-precondition', { reason: 'kill-switch' }), 'create'),
    ).toEqual({ kind: 'unavailable' });
    expect(
      classifyFeedError(err('functions/unavailable', { reason: 'kill-switch' }), 'create'),
    ).toEqual({ kind: 'unavailable' });
  });

  it('separates the call gap from the feed limit', () => {
    expect(
      classifyFeedError(err('functions/resource-exhausted', { retryAfter: 2 }), 'reset'),
    ).toEqual({ kind: 'too-many-requests', retryAfter: 2 });
    expect(classifyFeedError(err('functions/resource-exhausted'), 'create')).toEqual({
      kind: 'too-many-feeds',
    });
  });

  it('reads not-found by action', () => {
    expect(classifyFeedError(err('functions/not-found'), 'create')).toEqual({
      kind: 'board-not-readable',
    });
    expect(classifyFeedError(err('functions/not-found'), 'delete')).toEqual({ kind: 'feed-gone' });
  });

  it('does not call an unreadable board on an edit a missing feed', () => {
    const gone = { code: 'functions/not-found', message: 'No such calendar feed.' };
    const board = { code: 'functions/not-found', message: 'Board not found.' };
    expect(classifyFeedError(gone, 'update')).toEqual({ kind: 'feed-gone' });
    expect(classifyFeedError(board, 'update')).toEqual({ kind: 'board-not-readable' });
    expect(
      classifyFeedError({ code: 'functions/not-found', message: 'Workspace not found.' }, 'update'),
    ).toEqual({ kind: 'board-not-readable' });
    expect(classifyFeedError(gone, 'reset')).toEqual({ kind: 'feed-gone' });
  });

  it('knows an unreadable answer, so a done change is not reported as failed', () => {
    const failure = classifyFeedError({ code: 'calendar-feed/response-invalid' }, 'create');
    expect(failure).toEqual({ kind: 'maybe-done' });
    expect(describeFeedFailure(failure, 'create')).toBe(
      'Your feed may have been created. Check the list before trying again.',
    );
    expect(describeFeedFailure(failure, 'reset')).toBe(
      'Your change may have been saved. Check the list before trying again.',
    );
  });

  it('maps the rest', () => {
    expect(classifyFeedError(err('functions/invalid-argument'), 'create')).toEqual({
      kind: 'invalid-columns',
    });
    expect(classifyFeedError(err('functions/unavailable'), 'create')).toEqual({ kind: 'offline' });
    expect(classifyFeedError(err('functions/deadline-exceeded'), 'create')).toEqual({
      kind: 'offline',
    });
    expect(
      classifyFeedError(
        err('functions/failed-precondition', { reason: 'account-not-approved' }),
        'create',
      ),
    ).toEqual({ kind: 'account-not-approved' });
    expect(classifyFeedError(null, 'create')).toEqual({ kind: 'other' });
    expect(classifyFeedError(new Error('x'), 'update')).toEqual({ kind: 'other' });
  });

  it('writes a sentence for every kind', () => {
    expect(describeFeedFailure({ kind: 'too-many-requests', retryAfter: 90 }, 'reset')).toBe(
      'Too many requests. Wait 1 minute 30 seconds and try again.',
    );
    expect(describeFeedFailure({ kind: 'other' }, 'delete')).toBe(
      'Could not delete the feed. Try again.',
    );
    expect(describeFeedFailure({ kind: 'other' }, 'update')).toBe(
      'Could not save the feed. Try again.',
    );
    expect(describeFeedFailure({ kind: 'other' }, 'reset')).toBe(
      'Could not reset the link. Try again.',
    );
  });
});

describe('subscribeLinks', () => {
  it('builds Apple, Google and Outlook links from the one URL', () => {
    const links = subscribeLinks(
      'https://x.test/a b.ics',
      'webcal://x.test/a b.ics',
      'Home & away',
    );
    expect(links.apple).toBe('webcal://x.test/a b.ics');
    expect(links.google).toBe(
      'https://calendar.google.com/calendar/r?cid=webcal%3A%2F%2Fx.test%2Fa%20b.ics',
    );
    expect(links.outlook).toBe(
      'https://outlook.live.com/calendar/0/addfromweb?url=https%3A%2F%2Fx.test%2Fa%20b.ics&name=Home%20%26%20away',
    );
  });
});

describe('row text', () => {
  it('describes ages', () => {
    expect(describeAge(NOW - 10_000, NOW)).toBe('just now');
    expect(describeAge(NOW - 60_000, NOW)).toBe('1 minute ago');
    expect(describeAge(NOW - 2 * 3_600_000, NOW)).toBe('2 hours ago');
    expect(describeAge(NOW - 30 * 3_600_000, NOW)).toBe('yesterday');
    expect(describeAge(NOW - 5 * 86_400_000, NOW)).toBe('5 days ago');
  });

  it('describes usage', () => {
    expect(describeUsage({ lastFetchedAt: null, pausedAt: null }, NOW)).toBe('Not used yet');
    expect(
      describeUsage({ lastFetchedAt: at(NOW - 7_200_000) as never, pausedAt: null }, NOW),
    ).toBe('Last updated by your calendar 2 hours ago');
    expect(describeUsage({ lastFetchedAt: null, pausedAt: at(NOW) as never }, NOW)).toBe(
      'Not used for 180 days',
    );
  });

  it('describes coverage', () => {
    const board = {
      name: 'Kitchen',
      columns: [
        { id: 'a', title: 'Due', type: 'date' },
        { id: 'b', title: 'Span', type: 'timeline' },
        { id: 'c', title: 'Notes', type: 'text' },
      ],
    };
    expect(describeCoverage({ kind: 'my_work', columnIds: null }, null)).toBe(
      'Everything assigned to you',
    );
    expect(describeCoverage({ kind: 'board', columnIds: null }, board)).toBe('Kitchen · All dates');
    expect(describeCoverage({ kind: 'board', columnIds: ['a', 'b'] }, board)).toBe(
      'Kitchen · Due, Span',
    );
    expect(describeCoverage({ kind: 'board', columnIds: ['gone'] }, board)).toBe('Kitchen');
    expect(describeCoverage({ kind: 'board', columnIds: null }, null)).toBe(
      "A board you can't open",
    );
  });
});
