import { cancelFriendRequestRequestSchema, friendOkResultSchema } from '@atrium/shared';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest, parseInput } from '../lib/actor';
import { db } from '../lib/admin';
import { adminFriendsStore } from '../lib/admin-friends';
import { cancelFriendRequest as run } from '../lib/friends';

/**
 * Settings -> Friends (FRIENDS-1): the sender takes back a request that is still pending. Silent and
 * idempotent. Approved accounts only.
 */
export const cancelFriendRequest = onCall({ memory: '256MiB' }, async (request) => {
  const actor = actorFromRequest(request);
  const input = parseInput(cancelFriendRequestRequestSchema, request.data, 'cancelFriendRequest');
  return friendOkResultSchema.parse(await run(adminFriendsStore(db()), actor, input.requestId));
});
