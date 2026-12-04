import type { CalendarSegment } from './calendar-model';

/** Dots shown in a phone day cell before the rest collapse into "+N". */
export const MAX_DOTS = 3;

export interface DayDots {
  /** One dot per item, in the day's item order; `color` null = the neutral token. */
  dots: { key: string; color: string | null }[];
  /** Items beyond the dots. */
  more: number;
}

/** The dots a phone day cell shows: the first `max` items' colors, then how many are left. */
export function dayDots(segments: readonly CalendarSegment[], max: number = MAX_DOTS): DayDots {
  return {
    dots: segments.slice(0, max).map((s) => ({ key: s.key, color: s.color })),
    more: Math.max(0, segments.length - max),
  };
}

export interface DayListEntry {
  key: string;
  itemId: string;
  name: string;
  /** The chip text (status label or group name); null = no chip. */
  chip: string | null;
  color: string | null;
  tone: 'dark' | 'light';
}

/** The rows of the phone day list: each item on the day with its chip. */
export function dayListEntries(
  segments: readonly CalendarSegment[],
  chipFor: (segment: CalendarSegment) => string | null,
): DayListEntry[] {
  return segments.map((s) => ({
    key: s.key,
    itemId: s.item.id,
    name: s.text,
    chip: chipFor(s),
    color: s.color,
    tone: s.tone,
  }));
}

/** Tapping the selected day again closes the list; any other day selects it. */
export function nextSelection(current: string | null, tapped: string): string | null {
  return current === tapped ? null : tapped;
}

/** The selection survives only while its day is still on screen (month changes clear it). */
export function visibleSelection(selected: string | null, days: readonly string[]): string | null {
  return selected !== null && days.includes(selected) ? selected : null;
}
