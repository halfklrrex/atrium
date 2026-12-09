import { useEffect, useMemo, useState } from 'react';
import { queries, refs } from './firestore';
import type { FriendDoc, FriendRequestDoc, FriendRequestStateDoc } from './model';
import { useQuerySnapshot, type SnapshotState } from './useSnapshot';

/** Friends by name (case-insensitive), then email. */
export function sortFriends(friends: readonly FriendDoc[]): FriendDoc[] {
  return [...friends].sort(
    (a, b) =>
      a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }) ||
      a.email.localeCompare(b.email),
  );
}

export interface FriendRequestLists {
  /** Pending requests sent to the person that they have not declined and that have not expired. */
  incoming: FriendRequestDoc[];
  /** Pending requests the person sent that have not expired (a decline looks the same as waiting). */
  sent: FriendRequestDoc[];
}

/**
 * Splits the live request documents into what the person has to answer and what they are waiting
 * on. Accepted requests are left out (they are friends now), expired ones too, and an incoming
 * request the person declined is hidden using their own decline markers.
 */
export function splitFriendRequests(
  sent: readonly FriendRequestDoc[],
  received: readonly FriendRequestDoc[],
  declined: readonly FriendRequestStateDoc[],
  nowMs: number,
): FriendRequestLists {
  const declinedIds = new Set(declined.map((d) => d.id));
  const live = (r: FriendRequestDoc) => r.status === 'pending' && r.expiresAt.toMillis() > nowMs;
  const byNewest = (a: FriendRequestDoc, b: FriendRequestDoc) =>
    b.createdAt.toMillis() - a.createdAt.toMillis();
  return {
    incoming: received.filter((r) => live(r) && !declinedIds.has(r.id)).sort(byNewest),
    sent: sent.filter(live).sort(byNewest),
  };
}

/** The person's live friends, sorted. */
export function useFriends(uid: string | null | undefined): SnapshotState<FriendDoc[]> {
  const ref = useMemo(() => (uid ? refs.friends(uid) : null), [uid]);
  const state = useQuerySnapshot(ref);
  const sorted = useMemo(() => sortFriends(state.data), [state.data]);
  return { ...state, data: sorted };
}

/** The person's live friend requests: what to answer and what they are waiting on. */
export function useFriendRequests(
  uid: string | null | undefined,
): SnapshotState<FriendRequestLists> {
  const sentQuery = useMemo(() => (uid ? queries.friendRequestsSent(uid) : null), [uid]);
  const receivedQuery = useMemo(() => (uid ? queries.friendRequestsReceived(uid) : null), [uid]);
  const statesRef = useMemo(() => (uid ? refs.friendRequestStates(uid) : null), [uid]);
  const sent = useQuerySnapshot(sentQuery);
  const received = useQuerySnapshot(receivedQuery);
  const states = useQuerySnapshot(statesRef);
  const loading = sent.loading || received.loading || states.loading;
  const error = sent.error ?? received.error ?? states.error;
  // A request that expires while the page is open drops out within a minute.
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const data = useMemo(
    () => splitFriendRequests(sent.data, received.data, states.data, nowMs),
    [sent.data, received.data, states.data, nowMs],
  );
  return { data, loading, error };
}
