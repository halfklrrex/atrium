import { friendOkResultSchema, removeFriendRequestSchema } from '@atrium/shared';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest, parseInput } from '../lib/actor';
import { db } from '../lib/admin';
import { adminFriendsStore } from '../lib/admin-friends';
import { removeFriend as run } from '../lib/friends';

/**
 * Settings -> Friends (FRIENDS-1): either side removes the friendship. Both friend docs go, silently;
 * nothing on boards or in workspaces changes. Idempotent. Approved accounts only.
 */
export const removeFriend = onCall({ memory: '256MiB' }, async (request) => {
  const actor = actorFromRequest(request);
  const input = parseInput(removeFriendRequestSchema, request.data, 'removeFriend');
  return friendOkResultSchema.parse(await run(adminFriendsStore(db()), actor, input.friendUid));
});
