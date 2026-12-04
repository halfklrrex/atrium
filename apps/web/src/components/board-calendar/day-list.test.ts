import { describe, expect, it } from 'vitest';
import type { CalendarSegment } from './calendar-model';
import { MAX_DOTS, dayDots, dayListEntries, nextSelection, visibleSelection } from './day-list';

const seg = (id: string, color: string | null, text = id): CalendarSegment =>
  ({
    key: `${id}@0`,
    item: { id },
    text,
    color,
    tone: 'dark',
  }) as unknown as CalendarSegment;

describe('dayDots', () => {
  it('shows no dots for an empty day', () => {
    expect(dayDots([])).toEqual({ dots: [], more: 0 });
  });

  it('keeps every dot up to the maximum', () => {
    const result = dayDots([seg('a', '#111111'), seg('b', null), seg('c', '#333333')]);
    expect(result.dots.map((d) => d.color)).toEqual(['#111111', null, '#333333']);
    expect(result.more).toBe(0);
  });

  it('caps at three dots and counts the rest', () => {
    const result = dayDots(['a', 'b', 'c', 'd', 'e'].map((id) => seg(id, null)));
    expect(MAX_DOTS).toBe(3);
    expect(result.dots.map((d) => d.key)).toEqual(['a@0', 'b@0', 'c@0']);
    expect(result.more).toBe(2);
  });
});

describe('dayListEntries', () => {
  it('maps each item to a row with its chip', () => {
    const entries = dayListEntries([seg('a', '#111111', '9:00 Plan')], () => 'Working on it');
    expect(entries).toEqual([
      {
        key: 'a@0',
        itemId: 'a',
        name: '9:00 Plan',
        chip: 'Working on it',
        color: '#111111',
        tone: 'dark',
      },
    ]);
  });

  it('allows a row without a chip', () => {
    expect(dayListEntries([seg('a', null)], () => null)[0]!.chip).toBeNull();
  });
});

describe('selection', () => {
  it('selects a tapped day and toggles it off on a second tap', () => {
    expect(nextSelection(null, '2026-10-05')).toBe('2026-10-05');
    expect(nextSelection('2026-10-05', '2026-10-06')).toBe('2026-10-06');
    expect(nextSelection('2026-10-05', '2026-10-05')).toBeNull();
  });

  it('drops a selection that left the screen', () => {
    const days = ['2026-10-05', '2026-10-06'];
    expect(visibleSelection('2026-10-05', days)).toBe('2026-10-05');
    expect(visibleSelection('2026-11-02', days)).toBeNull();
    expect(visibleSelection(null, days)).toBeNull();
  });
});
