import { useMemo } from 'react';
import { refs } from './firestore';
import type { CalendarFeedDoc } from './model';
import { useQuerySnapshot, type SnapshotState } from './useSnapshot';

/** Newest feed first. */
export function sortCalendarFeeds(feeds: readonly CalendarFeedDoc[]): CalendarFeedDoc[] {
  return [...feeds].sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
}

/** The person's calendar subscription feeds (live), newest first. */
export function useCalendarFeeds(uid: string | null | undefined): SnapshotState<CalendarFeedDoc[]> {
  const ref = useMemo(() => (uid ? refs.calendarFeeds(uid) : null), [uid]);
  const state = useQuerySnapshot(ref);
  const sorted = useMemo(() => sortCalendarFeeds(state.data), [state.data]);
  return { ...state, data: sorted };
}
