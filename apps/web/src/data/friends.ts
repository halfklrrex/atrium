import { useEffect, useMemo, useState } from 'react';
import { queries, refs } from './firestore';
import type {
  FriendDoc,
  FriendRequestDoc,
  FriendRequestStateDoc,
  SentFriendRequestDoc,
} from './model';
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
  /**
   * What the person asked and is still waiting on: their outbox rows (one per email, whether or not
   * it has an account), not yet expired. `id` is the cancel key.
   */
  sent: SentFriendRequestDoc[];
}

/**
 * Splits the live documents into what the person has to answer and what they are waiting on. Expired
 * ones are left out, an incoming request the person declined is hidden using their own decline
 * markers, and an outbox row for someone who is now a friend is hidden (the friend appears instead).
 */
export function splitFriendRequests(
  outbox: readonly SentFriendRequestDoc[],
  received: readonly FriendRequestDoc[],
  declined: readonly FriendRequestStateDoc[],
  friendEmails: readonly string[],
  nowMs: number,
): FriendRequestLists {
  const declinedIds = new Set(declined.map((d) => d.id));
  const friends = new Set(friendEmails.map((e) => e.trim().toLowerCase()));
  const byNewest = <T extends { createdAt: { toMillis(): number } }>(a: T, b: T) =>
    b.createdAt.toMillis() - a.createdAt.toMillis();
  return {
    incoming: received
      .filter(
        (r) => r.status === 'pending' && r.expiresAt.toMillis() > nowMs && !declinedIds.has(r.id),
      )
      .sort(byNewest),
    sent: outbox
      .filter((r) => r.expiresAt.toMillis() > nowMs && !friends.has(r.toEmail.toLowerCase()))
      .sort(byNewest),
  };
}

/** The person's live friends, sorted. */
export function useFriends(uid: string | null | undefined): SnapshotState<FriendDoc[]> {
  const ref = useMemo(() => (uid ? refs.friends(uid) : null), [uid]);
  const state = useQuerySnapshot(ref);
  const sorted = useMemo(() => sortFriends(state.data), [state.data]);
  return { ...state, data: sorted };
}

/**
 * The person's live friend requests: what to answer and what they are waiting on. `friendEmails` are
 * their friends' emails, so a request that was just accepted drops out of the Sent list.
 */
export function useFriendRequests(
  uid: string | null | undefined,
  friendEmails: readonly string[] = NO_EMAILS,
): SnapshotState<FriendRequestLists> {
  const outboxRef = useMemo(() => (uid ? refs.sentFriendRequests(uid) : null), [uid]);
  const receivedQuery = useMemo(() => (uid ? queries.friendRequestsReceived(uid) : null), [uid]);
  const statesRef = useMemo(() => (uid ? refs.friendRequestStates(uid) : null), [uid]);
  const outbox = useQuerySnapshot(outboxRef);
  const received = useQuerySnapshot(receivedQuery);
  const states = useQuerySnapshot(statesRef);
  const loading = outbox.loading || received.loading || states.loading;
  const error = outbox.error ?? received.error ?? states.error;
  // A request that expires while the page is open drops out within a minute.
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const data = useMemo(
    () => splitFriendRequests(outbox.data, received.data, states.data, friendEmails, nowMs),
    [outbox.data, received.data, states.data, friendEmails, nowMs],
  );
  return { data, loading, error };
}

const NO_EMAILS: readonly string[] = [];
