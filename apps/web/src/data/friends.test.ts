import { describe, expect, it } from 'vitest';
import { sortFriends, splitFriendRequests } from './friends';
import type { FriendDoc, FriendRequestDoc, FriendRequestStateDoc } from './model';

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
    toEmail: 'x@example.com',
    status: over.status ?? 'pending',
    createdAt: at(over.createdAt ?? NOW - DAY),
    expiresAt: at(over.expiresAt ?? NOW + DAY),
  }) as unknown as FriendRequestDoc;

const state = (id: string) => ({ id, state: 'declined' }) as unknown as FriendRequestStateDoc;

describe('splitFriendRequests', () => {
  it('keeps live pending requests, newest first, on each side', () => {
    const out = splitFriendRequests(
      [request('me_a', { createdAt: 1 }), request('me_b', { createdAt: 2 })],
      [request('c_me', { createdAt: 1 }), request('d_me', { createdAt: 3 })],
      [],
      NOW,
    );
    expect(out.sent.map((r) => r.id)).toEqual(['me_b', 'me_a']);
    expect(out.incoming.map((r) => r.id)).toEqual(['d_me', 'c_me']);
  });

  it('hides expired and accepted requests', () => {
    const out = splitFriendRequests(
      [request('me_a', { expiresAt: NOW - 1 }), request('me_b', { status: 'accepted' })],
      [request('c_me', { expiresAt: NOW }), request('d_me', { status: 'accepted' })],
      [],
      NOW,
    );
    expect(out).toEqual({ incoming: [], sent: [] });
  });

  it('hides an incoming request the person declined, but never one they sent', () => {
    const out = splitFriendRequests(
      [request('me_a')],
      [request('c_me'), request('d_me')],
      [state('c_me'), state('me_a')],
      NOW,
    );
    expect(out.incoming.map((r) => r.id)).toEqual(['d_me']);
    expect(out.sent.map((r) => r.id)).toEqual(['me_a']);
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
