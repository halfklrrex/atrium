import { describe, expect, it } from 'vitest';
import {
  CALENDAR_FEED_BASE_URL,
  calendarFeedIndexSchema,
  calendarFeedSchema,
  calendarFeedUrlSchema,
  calendarFeedWebcalUrl,
  manageCalendarFeedRequestSchema,
} from './calendar-feeds';

const ts = { seconds: 1, nanoseconds: 0, toDate: () => new Date(1000), toMillis: () => 1000 };

const feed = (overrides: Record<string, unknown> = {}) => ({
  name: 'My work',
  kind: 'my_work',
  boardId: null,
  workspaceId: null,
  columnIds: null,
  includeDone: false,
  prefix: 'Ab3-_x',
  createdAt: ts,
  updatedAt: ts,
  lastFetchedAt: null,
  pausedAt: null,
  ...overrides,
});

describe('calendarFeedSchema', () => {
  it('accepts a my work feed and a board feed', () => {
    expect(calendarFeedSchema.safeParse(feed()).success).toBe(true);
    expect(
      calendarFeedSchema.safeParse(
        feed({ kind: 'board', boardId: 'b1', workspaceId: 'w1', columnIds: ['c1'], pausedAt: ts }),
      ).success,
    ).toBe(true);
  });

  it('refuses a board feed without a board, a bad kind, name or prefix', () => {
    for (const bad of [
      feed({ kind: 'board' }),
      feed({ kind: 'team' }),
      feed({ name: '   ' }),
      feed({ name: 'x'.repeat(61) }),
      feed({ prefix: 'abc' }),
      feed({ includeDone: 'yes' }),
    ]) {
      expect(calendarFeedSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('calendarFeedIndexSchema', () => {
  it('needs a uid, a feed id and a creation time', () => {
    expect(
      calendarFeedIndexSchema.safeParse({ uid: 'u1', feedId: 'f1', createdAt: ts }).success,
    ).toBe(true);
    expect(calendarFeedIndexSchema.safeParse({ uid: 'u1', createdAt: ts }).success).toBe(false);
  });
});

describe('calendar feed URLs', () => {
  it('only accepts an .ics URL under the calendar base, and swaps the scheme for webcal', () => {
    const url = `${CALENDAR_FEED_BASE_URL}f1.secret.ics`;
    expect(calendarFeedUrlSchema.safeParse(url).success).toBe(true);
    expect(calendarFeedUrlSchema.safeParse('https://evil.example.com/x.ics').success).toBe(false);
    expect(calendarFeedUrlSchema.safeParse(`${CALENDAR_FEED_BASE_URL}f1.secret`).success).toBe(
      false,
    );
    expect(calendarFeedWebcalUrl(url)).toBe(
      'webcal://atrium-workboards.web.app/api/calendar/f1.secret.ics',
    );
  });
});

describe('manageCalendarFeedRequestSchema', () => {
  it('accepts the four actions', () => {
    for (const ok of [
      { action: 'create', name: ' Mine ', kind: 'my_work' },
      { action: 'create', name: 'Chores', kind: 'board', boardId: 'b1', columnIds: ['c1'] },
      { action: 'reset', feedId: 'f1' },
      { action: 'update', feedId: 'f1', columnIds: null },
      { action: 'update', feedId: 'f1', resume: true },
      { action: 'delete', feedId: 'f1' },
    ]) {
      expect(manageCalendarFeedRequestSchema.safeParse(ok).success, JSON.stringify(ok)).toBe(true);
    }
    expect(
      manageCalendarFeedRequestSchema.parse({ action: 'create', name: ' Mine ', kind: 'my_work' }),
    ).toMatchObject({ name: 'Mine', includeDone: false });
  });

  it('refuses a uid, a mismatched board, empty columns, an empty update and unknown actions', () => {
    for (const bad of [
      { action: 'delete', feedId: 'f1', uid: 'someone' },
      { action: 'create', name: 'x', kind: 'board' },
      { action: 'create', name: 'x', kind: 'my_work', boardId: 'b1' },
      { action: 'create', name: 'x', kind: 'my_work', columnIds: ['c1'] },
      { action: 'create', name: 'x', kind: 'board', boardId: 'b1', columnIds: [] },
      { action: 'update', feedId: 'f1' },
      { action: 'update', feedId: 'f1', resume: false },
      { action: 'purge', feedId: 'f1' },
      { action: 'reset' },
    ]) {
      expect(manageCalendarFeedRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });
});
