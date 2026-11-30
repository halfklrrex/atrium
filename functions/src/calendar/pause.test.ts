import { CALENDAR_FEED_PAUSE_AFTER_DAYS } from '@atrium/shared';
import { describe, expect, it, vi } from 'vitest';
import { fakeCalendarFeedStore } from './fake-store';
import { manageCalendarFeed } from './manage';
import { PAUSE_PER_RUN, pauseIdleCalendarFeeds } from './pause';
import type { CalendarFeedRecord } from './store';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-30T04:00:00Z');

const feed = (over: Partial<CalendarFeedRecord> = {}): CalendarFeedRecord => ({
  name: 'Mine',
  kind: 'my_work',
  boardId: null,
  workspaceId: null,
  columnIds: null,
  includeDone: false,
  prefix: 'abcdef',
  createdAt: NOW - 400 * DAY,
  updatedAt: NOW - 400 * DAY,
  lastFetchedAt: null,
  pausedAt: null,
  ...over,
});

const logger = () => ({ info: vi.fn(), warn: vi.fn() });

describe('pauseIdleCalendarFeeds', () => {
  it('pauses feeds idle for more than 180 days (by last fetch, or by creation when never fetched)', async () => {
    const store = fakeCalendarFeedStore();
    const old = NOW - (CALENDAR_FEED_PAUSE_AFTER_DAYS + 1) * DAY;
    const recent = NOW - (CALENDAR_FEED_PAUSE_AFTER_DAYS - 1) * DAY;
    store.feeds.set('u1/staleFetch', feed({ lastFetchedAt: old }));
    store.feeds.set('u1/neverFetched', feed({ createdAt: old }));
    store.feeds.set('u1/recentFetch', feed({ lastFetchedAt: recent }));
    store.feeds.set('u2/newNeverFetched', feed({ createdAt: recent }));
    store.feeds.set('u2/fetchedAfterOldCreate', feed({ createdAt: old, lastFetchedAt: recent }));
    expect(await pauseIdleCalendarFeeds(store, NOW, logger())).toBe(2);
    expect(store.feeds.get('u1/staleFetch')?.pausedAt).toBe(NOW);
    expect(store.feeds.get('u1/neverFetched')?.pausedAt).toBe(NOW);
    for (const k of ['u1/recentFetch', 'u2/newNeverFetched', 'u2/fetchedAfterOldCreate']) {
      expect(store.feeds.get(k)?.pausedAt).toBeNull();
    }
  });

  it('leaves an already paused feed alone and is a no-op when nothing is idle', async () => {
    const store = fakeCalendarFeedStore();
    store.feeds.set('u1/p', feed({ pausedAt: NOW - 10 * DAY }));
    const log = logger();
    expect(await pauseIdleCalendarFeeds(store, NOW, log)).toBe(0);
    expect(store.feeds.get('u1/p')?.pausedAt).toBe(NOW - 10 * DAY);
    expect(log.info).not.toHaveBeenCalled();
  });

  it('is not starved by feeds that are already paused: 250 of them before one live idle feed', async () => {
    const store = fakeCalendarFeedStore();
    const old = NOW - 400 * DAY;
    for (let i = 0; i < 250; i += 1) {
      store.feeds.set(
        `a-paused/${String(i).padStart(4, '0')}`,
        feed({ lastFetchedAt: old, pausedAt: old }),
      );
      store.feeds.set(`a-paused-never/${String(i).padStart(4, '0')}`, feed({ pausedAt: old }));
    }
    store.feeds.set('z-live/liveFetched', feed({ lastFetchedAt: old }));
    store.feeds.set('z-live/liveNever', feed());
    expect(await pauseIdleCalendarFeeds(store, NOW, logger())).toBe(2);
    expect(store.feeds.get('z-live/liveFetched')?.pausedAt).toBe(NOW);
    expect(store.feeds.get('z-live/liveNever')?.pausedAt).toBe(NOW);
    // Nothing left to do: a second run pauses nothing and does not re-pause the paused ones.
    expect(await pauseIdleCalendarFeeds(store, NOW + DAY, logger())).toBe(0);
    expect(store.feeds.get('a-paused/0000')?.pausedAt).toBe(old);
  });

  it("pauses at most a run's worth and the rest the next day", async () => {
    const store = fakeCalendarFeedStore();
    for (let i = 0; i < PAUSE_PER_RUN + 5; i += 1) store.feeds.set(`u1/f${i}`, feed());
    expect(await pauseIdleCalendarFeeds(store, NOW, logger())).toBe(PAUSE_PER_RUN);
    expect(await pauseIdleCalendarFeeds(store, NOW, logger())).toBe(5);
  });

  it('tolerates a missing index (FAILED_PRECONDITION) with a warning, and rethrows anything else', async () => {
    const store = fakeCalendarFeedStore();
    const log = logger();
    store.listError = Object.assign(new Error('The query requires an index.'), { code: 9 });
    expect(await pauseIdleCalendarFeeds(store, NOW, log)).toBe(0);
    expect(log.warn).toHaveBeenCalledOnce();
    store.listError = new Error('boom');
    await expect(pauseIdleCalendarFeeds(store, NOW, log)).rejects.toThrow('boom');
  });

  describe.each(['resume', 'reset'] as const)('a feed just turned back on by %s', (action) => {
    it('is not paused again by the next daily run, and is once it idles for 180 days again', async () => {
      const store = fakeCalendarFeedStore();
      const old = NOW - 400 * DAY;
      store.feeds.set('u1/f', feed({ createdAt: old, lastFetchedAt: old, pausedAt: old }));
      store.feeds.set('u1/n', feed({ createdAt: old, pausedAt: old }));
      const deps = {
        store,
        audit: { append: async () => undefined },
        now: () => NOW,
        enabled: () => true,
      };
      for (const id of ['f', 'n']) {
        await manageCalendarFeed(
          deps,
          'u1',
          action === 'resume'
            ? { action: 'update', feedId: id, resume: true }
            : { action: 'reset', feedId: id },
        );
        expect(store.feeds.get(`u1/${id}`)?.pausedAt).toBeNull();
      }
      expect(await pauseIdleCalendarFeeds(store, NOW + DAY, logger())).toBe(0);
      expect(store.feeds.get('u1/f')?.pausedAt).toBeNull();
      expect(store.feeds.get('u1/n')?.pausedAt).toBeNull();
      const later = NOW + (CALENDAR_FEED_PAUSE_AFTER_DAYS + 1) * DAY;
      expect(await pauseIdleCalendarFeeds(store, later, logger())).toBe(2);
    });
  });
});
