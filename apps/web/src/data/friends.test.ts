import { describe, expect, it } from 'vitest';
import { sortFriends, splitFriendRequests } from './friends';
import type {
  FriendDoc,
  FriendRequestDoc,
  FriendRequestStateDoc,
  SentFriendRequestDoc,
} from './model';

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const at = (ms: number) => ({ toMillis: () => ms });

const request = (
  id: string,
  over: { createdAt?: number; expiresAt?: number; status?: 'pending' | 'accepted' } = {},
) =>
  ({
    id,
    fromUid: id.split('_')[0],
    toUid: id.split('_')[1],
    fromName: 'Someone',
    fromPhotoURL: null,
    outboxKey: 'k'.repeat(64),
    status: over.status ?? 'pending',
    createdAt: at(over.createdAt ?? NOW - DAY),
    expiresAt: at(over.expiresAt ?? NOW + DAY),
  }) as unknown as FriendRequestDoc;

const row = (key: string, toEmail: string, over: { createdAt?: number; expiresAt?: number } = {}) =>
  ({
    id: key,
    toEmail,
    status: 'pending',
    createdAt: at(over.createdAt ?? NOW - DAY),
    expiresAt: at(over.expiresAt ?? NOW + DAY),
  }) as unknown as SentFriendRequestDoc;

const state = (id: string) => ({ id, state: 'declined' }) as unknown as FriendRequestStateDoc;

describe('splitFriendRequests', () => {
  it('keeps live incoming requests and outbox rows, newest first', () => {
    const out = splitFriendRequests(
      [row('k1', 'a@example.com', { createdAt: 1 }), row('k2', 'b@example.com', { createdAt: 2 })],
      [request('c_me', { createdAt: 1 }), request('d_me', { createdAt: 3 })],
      [],
      [],
      NOW,
    );
    expect(out.sent.map((r) => r.id)).toEqual(['k2', 'k1']);
    expect(out.incoming.map((r) => r.id)).toEqual(['d_me', 'c_me']);
  });

  it('hides expired rows and expired or accepted incoming requests', () => {
    const out = splitFriendRequests(
      [row('k1', 'a@example.com', { expiresAt: NOW - 1 })],
      [request('c_me', { expiresAt: NOW }), request('d_me', { status: 'accepted' })],
      [],
      [],
      NOW,
    );
    expect(out).toEqual({ incoming: [], sent: [] });
  });

  it('hides an incoming request the person declined', () => {
    const out = splitFriendRequests(
      [],
      [request('c_me'), request('d_me')],
      [state('c_me')],
      [],
      NOW,
    );
    expect(out.incoming.map((r) => r.id)).toEqual(['d_me']);
  });

  it('hides an outbox row for someone who is now a friend, ignoring case', () => {
    const out = splitFriendRequests(
      [row('k1', 'riley@example.com'), row('k2', 'other@example.com')],
      [],
      [],
      ['Riley@Example.com'],
      NOW,
    );
    expect(out.sent.map((r) => r.id)).toEqual(['k2']);
  });
});

describe('sortFriends', () => {
  it('sorts by name ignoring case, then email, without mutating the input', () => {
    const f = (id: string, displayName: string, email: string) =>
      ({ id, displayName, email }) as unknown as FriendDoc;
    const input = [
      f('1', 'riley', 'b@example.com'),
      f('2', 'Avery', 'z@example.com'),
      f('3', 'Riley', 'a@example.com'),
    ];
    expect(sortFriends(input).map((x) => x.id)).toEqual(['2', '3', '1']);
    expect(input.map((x) => x.id)).toEqual(['1', '2', '3']);
  });
});
