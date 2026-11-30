import { addDaysToDate, localDateInZone, wallClockToUtc } from '../automation-schedule';
import { dateValueSchema } from '../columns/date';
import { findStatusLabel, statusSettingsSchema, statusValueSchema } from '../columns/status';
import { timelineValueSchema } from '../columns/timeline';
import type { IcsEvent } from './ics';

/**
 * CAL-1: turns items plus their board columns into calendar events (pure, no Firebase). Only
 * stored `date` and `timeline` cells make events; derived and unknown column types are ignored,
 * and cell values that don't parse are skipped.
 */

export const CALENDAR_FEED_EVENT_CAP = 1000;
/** The window: from this many days before today to this many months after it. */
export const CALENDAR_FEED_PAST_DAYS = 60;
export const CALENDAR_FEED_FUTURE_MONTHS = 18;
export const CALENDAR_FEED_TIMED_EVENT_MINUTES = 30;
export const CALENDAR_UID_DOMAIN = 'atrium-workboards.web.app';
export const CALENDAR_ITEM_BASE_URL = 'https://atrium-workboards.web.app';

export interface FeedColumn {
  id: string;
  type: string;
  title?: string;
  settings?: unknown;
}

export interface FeedBoard {
  id: string;
  name: string;
  columns: readonly FeedColumn[];
}

export interface FeedItem {
  id: string;
  boardId: string;
  name: string;
  groupTitle?: string | null;
  /** `updatedAt` of the item, in ms (falls back to `nowMs`). */
  updatedAtMs?: number | null;
  values: Record<string, unknown> | null | undefined;
}

export interface FeedEventsInput {
  boards: readonly FeedBoard[];
  items: readonly FeedItem[];
  /** IANA zone of the feed's owner; an invalid or empty one falls back to UTC. */
  timezone?: string | null;
  nowMs: number;
  includeDone: boolean;
  /** Only these columns (a board feed's choice); `null` or omitted means every date and timeline column. */
  columnIds?: readonly string[] | null;
  /** My work feeds title events `Item name · Board name`. */
  includeBoardNameInTitle: boolean;
  baseUrl?: string;
}

/** `YYYY-MM-DD` plus `months` calendar months, clamping the day to the target month's length. */
export function addMonthsToDate(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

function validZone(timezone: string | null | undefined): string {
  if (!timezone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return timezone;
  } catch {
    return 'UTC';
  }
}

interface Candidate {
  event: IcsEvent;
  /** First and last (inclusive) local day of the event, for the window and the ordering. */
  firstDay: string;
  lastDay: string;
  sortMs: number;
}

/** A status the item is in: its label text and whether the label is marked done. */
function statusOf(
  board: FeedBoard,
  values: Record<string, unknown>,
): { label: string | null; done: boolean } {
  let label: string | null = null;
  let done = false;
  for (const column of board.columns) {
    if (column.type !== 'status') continue;
    const settings = statusSettingsSchema.safeParse(column.settings);
    const value = statusValueSchema.safeParse(values[column.id]);
    if (!settings.success || !value.success) continue;
    const found = findStatusLabel(value.data, settings.data);
    if (!found) continue;
    if (label === null && found.label) label = found.label;
    if (found.isDone) done = true;
  }
  return { label, done };
}

/** All events of the items, filtered to the window, capped and ordered by start. */
export function buildFeedEvents(input: FeedEventsInput): IcsEvent[] {
  const timezone = validZone(input.timezone);
  const baseUrl = input.baseUrl ?? CALENDAR_ITEM_BASE_URL;
  const wanted = input.columnIds ? new Set(input.columnIds) : null;
  const boards = new Map(input.boards.map((b) => [b.id, b]));
  const today = localDateInZone(input.nowMs, timezone);
  const windowStart = addDaysToDate(today, -CALENDAR_FEED_PAST_DAYS);
  const windowEnd = addMonthsToDate(today, CALENDAR_FEED_FUTURE_MONTHS);
  const nowDayMs = Date.parse(`${today}T00:00:00Z`);

  const candidates: Candidate[] = [];
  for (const item of input.items) {
    const board = boards.get(item.boardId);
    if (!board || !item.values) continue;
    const status = statusOf(board, item.values);
    if (status.done && !input.includeDone) continue;
    const stampMs = item.updatedAtMs ?? input.nowMs;
    const summary = input.includeBoardNameInTitle ? `${item.name} · ${board.name}` : item.name;
    const description = [item.groupTitle ? `Group: ${item.groupTitle}` : null]
      .concat(status.label ? `Status: ${status.label}` : null)
      .filter((part): part is string => part !== null)
      .join('\n');
    const url = `${baseUrl}/boards/${encodeURIComponent(board.id)}/items/${encodeURIComponent(item.id)}`;
    const common = { summary, stampMs, url, ...(description ? { description } : {}) };

    for (const column of board.columns) {
      if (column.type !== 'date' && column.type !== 'timeline') continue;
      if (wanted && !wanted.has(column.id)) continue;
      const uid = `${item.id}-${column.id}@${CALENDAR_UID_DOMAIN}`;
      if (column.type === 'date') {
        const parsed = dateValueSchema.safeParse(item.values[column.id]);
        if (!parsed.success) continue;
        const { date, time } = parsed.data;
        if (time) {
          const [hour, minute] = time.split(':').map(Number) as [number, number];
          const startMs = wallClockToUtc(date, hour, minute, timezone);
          const endMs = startMs + CALENDAR_FEED_TIMED_EVENT_MINUTES * 60_000;
          candidates.push({
            event: { uid, ...common, time: { kind: 'utc', startMs, endMs } },
            firstDay: localDateInZone(startMs, timezone),
            lastDay: localDateInZone(endMs - 1, timezone),
            sortMs: startMs,
          });
        } else {
          candidates.push({
            event: {
              uid,
              ...common,
              time: { kind: 'date', start: date, endExclusive: addDaysToDate(date, 1) },
            },
            firstDay: date,
            lastDay: date,
            sortMs: Date.parse(`${date}T00:00:00Z`),
          });
        }
      } else {
        const parsed = timelineValueSchema.safeParse(item.values[column.id]);
        if (!parsed.success) continue;
        const { from, to } = parsed.data;
        candidates.push({
          event: {
            uid,
            ...common,
            time: { kind: 'date', start: from, endExclusive: addDaysToDate(to, 1) },
          },
          firstDay: from,
          lastDay: to,
          sortMs: Date.parse(`${from}T00:00:00Z`),
        });
      }
    }
  }

  // Keep what overlaps the window, then the nearest to today when over the cap.
  const inWindow = candidates.filter((c) => c.lastDay >= windowStart && c.firstDay <= windowEnd);
  const distance = (c: Candidate): number => {
    if (c.firstDay <= today && c.lastDay >= today) return 0; // running today
    return Math.abs(c.sortMs - nowDayMs);
  };
  const kept =
    inWindow.length > CALENDAR_FEED_EVENT_CAP
      ? [...inWindow]
          .sort((a, b) => distance(a) - distance(b) || a.event.uid.localeCompare(b.event.uid))
          .slice(0, CALENDAR_FEED_EVENT_CAP)
      : inWindow;
  return kept
    .sort((a, b) => a.sortMs - b.sortMs || a.event.uid.localeCompare(b.event.uid))
    .map((c) => c.event);
}
