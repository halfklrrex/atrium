import { describe, expect, it } from 'vitest';
import { addMonthsToDate, buildFeedEvents, type FeedBoard, type FeedItem } from './events';
import { CALENDAR_FEED_EVENT_CAP } from './events';

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0); // 2026-11-30 12:00 UTC

const board: FeedBoard = {
  id: 'b1',
  name: 'Home projects',
  columns: [
    {
      id: 'st',
      type: 'status',
      settings: {
        labels: [
          { id: 'w', index: 0, label: 'Working on it', color: '#fdab3d' },
          { id: 'd', index: 1, label: 'Done', color: '#00c875', isDone: true },
        ],
      },
    },
    { id: 'due', type: 'date' },
    { id: 'tl', type: 'timeline' },
    { id: 'txt', type: 'text' },
    { id: 'form', type: 'formula' },
  ],
};

const item = (
  id: string,
  values: Record<string, unknown>,
  extra: Partial<FeedItem> = {},
): FeedItem => ({
  id,
  boardId: 'b1',
  name: `Item ${id}`,
  values,
  updatedAtMs: Date.UTC(2026, 10, 1),
  ...extra,
});

const run = (items: FeedItem[], extra: Partial<Parameters<typeof buildFeedEvents>[0]> = {}) =>
  buildFeedEvents({
    boards: [board],
    items,
    timezone: 'UTC',
    nowMs: NOW,
    includeDone: false,
    includeBoardNameInTitle: false,
    ...extra,
  });

describe('buildFeedEvents', () => {
  it('makes an all-day event from a date, with a stable uid, url, group and status', () => {
    const [e] = run([
      item('i1', { due: { date: '2026-12-05' }, st: { index: 0 } }, { groupTitle: 'Garden' }),
    ]);
    expect(e).toMatchObject({
      uid: 'i1-due@atrium-workboards.web.app',
      summary: 'Item i1',
      description: 'Group: Garden\nStatus: Working on it',
      url: 'https://atrium-workboards.web.app/boards/b1/items/i1',
      stampMs: Date.UTC(2026, 10, 1),
      time: { kind: 'date', start: '2026-12-05', endExclusive: '2026-12-06' },
    });
  });

  it('makes a 30-minute UTC event from a date with a time, in the owner time zone', () => {
    const [e] = run([item('i1', { due: { date: '2026-12-05', time: '09:00:00' } })], {
      timezone: 'Europe/Paris',
    });
    expect(e?.time).toEqual({
      kind: 'utc',
      startMs: Date.UTC(2026, 11, 5, 8, 0, 0),
      endMs: Date.UTC(2026, 11, 5, 8, 30, 0),
    });
  });

  it('converts a time on the Paris daylight-saving change day correctly', () => {
    // 2027-03-28: clocks go 02:00 -> 03:00 (UTC+1 -> UTC+2). 01:30 is still +1, 10:00 is +2.
    const events = run(
      [
        item('a', { due: { date: '2027-03-28', time: '01:30:00' } }),
        item('b', { due: { date: '2027-03-28', time: '10:00:00' } }),
      ],
      { timezone: 'Europe/Paris' },
    );
    const byId = Object.fromEntries(events.map((e) => [e.uid.split('-')[0], e.time]));
    expect(byId.a).toMatchObject({ kind: 'utc', startMs: Date.UTC(2027, 2, 28, 0, 30, 0) });
    expect(byId.b).toMatchObject({ kind: 'utc', startMs: Date.UTC(2027, 2, 28, 8, 0, 0) });
  });

  it('makes an all-day event from a timeline that crosses the year end', () => {
    const [e] = run([item('i1', { tl: { from: '2026-12-31', to: '2027-01-01' } })]);
    expect(e?.time).toEqual({ kind: 'date', start: '2026-12-31', endExclusive: '2027-01-02' });
  });

  it('makes one event per date or timeline cell, and ignores other column types', () => {
    const events = run([
      item('i1', {
        due: { date: '2026-12-05' },
        tl: { from: '2026-12-06', to: '2026-12-07' },
        txt: '2026-12-08',
        form: { date: '2026-12-09' },
      }),
    ]);
    expect(events.map((e) => e.uid)).toEqual([
      'i1-due@atrium-workboards.web.app',
      'i1-tl@atrium-workboards.web.app',
    ]);
  });

  it('skips invalid cell values and items without values', () => {
    const events = run([
      item('i1', { due: { date: '2026-02-30' }, tl: { from: '2026-12-08', to: '2026-12-07' } }),
      item('i2', { due: 'tomorrow' }),
      item('i3', {}),
      { id: 'i4', boardId: 'b1', name: 'n', values: null },
      { id: 'i5', boardId: 'missing', name: 'n', values: { due: { date: '2026-12-05' } } },
    ]);
    expect(events).toEqual([]);
  });

  it('only uses the chosen columns when columnIds is set', () => {
    const values = { due: { date: '2026-12-05' }, tl: { from: '2026-12-06', to: '2026-12-07' } };
    expect(run([item('i1', values)], { columnIds: ['tl'] }).map((e) => e.uid)).toEqual([
      'i1-tl@atrium-workboards.web.app',
    ]);
    expect(run([item('i1', values)], { columnIds: [] })).toEqual([]);
  });

  it('leaves done items out unless includeDone, and titles with the board name for My work', () => {
    const done = item('d1', { due: { date: '2026-12-05' }, st: { index: 1 } });
    expect(run([done])).toEqual([]);
    const [e] = run([done], { includeDone: true, includeBoardNameInTitle: true });
    expect(e?.summary).toBe('Item d1 · Home projects');
    expect(e?.description).toBe('Status: Done');
  });

  it('handles the window edges: 60 days back and 18 months ahead', () => {
    const events = run([
      item('old', { due: { date: '2026-09-30' } }), // 61 days before 2026-11-30
      item('edge', { due: { date: '2026-10-01' } }), // exactly 60 days before
      item('far', { due: { date: '2028-05-30' } }), // 18 months ahead
      item('toofar', { due: { date: '2028-05-31' } }),
      item('overlap', { tl: { from: '2026-08-01', to: '2026-10-01' } }), // ends on the edge
      item('before', { tl: { from: '2026-08-01', to: '2026-09-30' } }),
    ]);
    expect(events.map((e) => e.uid.split('-')[0]).sort()).toEqual(['edge', 'far', 'overlap']);
  });

  it('uses the owner zone for today, so the window moves with it', () => {
    // 2026-11-30 23:30 UTC is already 2026-12-01 in Auckland.
    const nowMs = Date.UTC(2026, 10, 30, 23, 30, 0);
    const items = [item('e', { due: { date: '2026-10-01' } })];
    expect(run(items, { nowMs, timezone: 'UTC' })).toHaveLength(1);
    expect(run(items, { nowMs, timezone: 'Pacific/Auckland' })).toHaveLength(0);
  });

  it('falls back to UTC for an invalid time zone', () => {
    const [e] = run([item('i1', { due: { date: '2026-12-05', time: '09:00:00' } })], {
      timezone: 'Nope/Nowhere',
    });
    expect(e?.time).toMatchObject({ kind: 'utc', startMs: Date.UTC(2026, 11, 5, 9, 0, 0) });
  });

  it('caps at 1,000 events keeping the nearest dates, ordered by start', () => {
    const items: FeedItem[] = [];
    for (let i = 0; i < 1800; i += 1) {
      // Three items a day from 100 days back: about 1,500 fall in the window, the cap keeps 1,000.
      const date = new Date(Date.UTC(2026, 10, 30) + (Math.floor(i / 3) - 100) * 86_400_000);
      items.push(
        item(`n${String(i).padStart(4, '0')}`, { due: { date: date.toISOString().slice(0, 10) } }),
      );
    }
    // Several items share a day, so uids tie-break; the run must be deterministic.
    const events = run(items);
    expect(events).toHaveLength(CALENDAR_FEED_EVENT_CAP);
    const starts = events.map((e) => (e.time.kind === 'date' ? e.time.start : ''));
    expect([...starts].sort()).toEqual(starts);
    const again = run([...items].reverse());
    expect(again.map((e) => e.uid)).toEqual(events.map((e) => e.uid));
    // The farthest kept day is nearer to today than every dropped in-window day.
    const keptSet = new Set(events.map((e) => e.uid));
    const dist = (d: string): number =>
      Math.abs(Date.parse(`${d}T00:00:00Z`) - Date.parse('2026-11-30T00:00:00Z'));
    const maxKept = Math.max(...events.map((e) => dist((e.time as { start: string }).start)));
    for (const it of items) {
      const uid = `${it.id}-due@atrium-workboards.web.app`;
      const d = (it.values?.due as { date: string }).date;
      const inWin = d >= '2026-10-01' && d <= '2028-05-30';
      if (inWin && !keptSet.has(uid)) expect(dist(d)).toBeGreaterThanOrEqual(maxKept);
    }
  });

  it('is deterministic: same input, same output', () => {
    const items = [
      item('b', { due: { date: '2026-12-05' } }),
      item('a', { due: { date: '2026-12-05' } }),
    ];
    expect(run(items)).toEqual(run([...items].reverse()));
  });
});

describe('addMonthsToDate', () => {
  it('clamps to the end of a shorter month and crosses years', () => {
    expect(addMonthsToDate('2026-11-30', 18)).toBe('2028-05-30');
    expect(addMonthsToDate('2026-08-31', 6)).toBe('2027-02-28');
    expect(addMonthsToDate('2027-08-31', 6)).toBe('2028-02-29');
    expect(addMonthsToDate('2026-12-15', 1)).toBe('2027-01-15');
  });
});
