import { describe, expect, it } from 'vitest';
import {
  FRIEND_LIMITS,
  cancelFriendRequestRequestSchema,
  friendRequestId,
  friendRequestSchema,
  friendSchema,
  removeFriendRequestSchema,
  respondFriendRequestRequestSchema,
  respondFriendRequestResultSchema,
  sendFriendRequestRequestSchema,
  sendFriendRequestResultSchema,
} from '../index';

const ts = { seconds: 1, nanoseconds: 0, toDate: () => new Date(1000), toMillis: () => 1000 };

describe('friend limits', () => {
  it('match the spec', () => {
    expect(FRIEND_LIMITS.maxFriends).toBe(100);
    expect(FRIEND_LIMITS.maxOutgoingPending).toBe(20);
    expect(FRIEND_LIMITS.requestsPerHour).toBe(10);
    expect(FRIEND_LIMITS.requestExpiryMs).toBe(14 * 24 * 60 * 60 * 1000);
    expect(FRIEND_LIMITS.resendCooldownMs).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

describe('friend documents', () => {
  it('accepts a friend and a request', () => {
    expect(
      friendSchema.safeParse({
        displayName: 'Blake Rivera',
        photoURL: null,
        email: 'blake@example.com',
        since: ts,
      }).success,
    ).toBe(true);
    expect(
      friendRequestSchema.safeParse({
        fromUid: 'a',
        toUid: 'b',
        fromName: 'Avery Quinn',
        fromPhotoURL: null,
        status: 'pending',
        createdAt: ts,
        expiresAt: ts,
      }).success,
    ).toBe(true);
  });
  it('refuses an unknown status', () => {
    expect(
      friendRequestSchema.safeParse({
        fromUid: 'a',
        toUid: 'b',
        fromName: 'Avery',
        fromPhotoURL: null,
        status: 'blocked',
        createdAt: ts,
        expiresAt: ts,
      }).success,
    ).toBe(false);
  });
  it('builds the request id from both uids', () => {
    expect(friendRequestId('a', 'b')).toBe('a_b');
    expect(friendRequestId('b', 'a')).not.toBe(friendRequestId('a', 'b'));
  });
});

describe('callable schemas', () => {
  it('normalizes the email and refuses extra keys', () => {
    expect(sendFriendRequestRequestSchema.parse({ email: ' Blake@Example.com ' })).toEqual({
      email: 'blake@example.com',
    });
    expect(sendFriendRequestRequestSchema.safeParse({ email: 'nope' }).success).toBe(false);
    expect(sendFriendRequestRequestSchema.safeParse({ email: 'a@example.com', x: 1 }).success).toBe(
      false,
    );
  });
  it('has one fixed answer for a request', () => {
    expect(sendFriendRequestResultSchema.safeParse({ ok: true }).success).toBe(true);
    expect(sendFriendRequestResultSchema.safeParse({ ok: true, exists: false }).success).toBe(
      false,
    );
    expect(sendFriendRequestResultSchema.safeParse({ ok: false }).success).toBe(false);
  });
  it('checks the other requests', () => {
    expect(
      respondFriendRequestRequestSchema.safeParse({ requestId: 'a_b', accept: true }).success,
    ).toBe(true);
    expect(respondFriendRequestRequestSchema.safeParse({ requestId: 'a_b' }).success).toBe(false);
    expect(respondFriendRequestResultSchema.safeParse({ status: 'declined' }).success).toBe(true);
    expect(cancelFriendRequestRequestSchema.safeParse({ requestId: '' }).success).toBe(false);
    expect(removeFriendRequestSchema.safeParse({ friendUid: 'u1' }).success).toBe(true);
    expect(removeFriendRequestSchema.safeParse({}).success).toBe(false);
    expect(removeFriendRequestSchema.safeParse({ friendUid: 'a/b' }).success).toBe(false);
    expect(
      respondFriendRequestRequestSchema.safeParse({ requestId: 'a/b_c', accept: true }).success,
    ).toBe(false);
  });
});
