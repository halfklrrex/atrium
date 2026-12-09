import {
  respondFriendRequestRequestSchema,
  respondFriendRequestResultSchema,
} from '@atrium/shared';
import { logger } from 'firebase-functions/v2';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest, parseInput } from '../lib/actor';
import { db } from '../lib/admin';
import { adminFriendsStore } from '../lib/admin-friends';
import { respondFriendRequest as run } from '../lib/friends';
import { withIdentityBestEffort } from '../lib/identity-admin';

/**
 * Settings -> Friends (FRIENDS-1): the recipient accepts or declines a request. Accepting creates
 * both friend docs in one transaction; declining is silent. Approved accounts only.
 */
export const respondFriendRequest = onCall({ memory: '256MiB' }, async (request) => {
  const caller = actorFromRequest(request);
  const input = parseInput(respondFriendRequestRequestSchema, request.data, 'respondFriendRequest');
  const firestore = db();
  const actor = await withIdentityBestEffort(firestore, caller, (error) =>
    logger.warn('Could not load the caller identity for respondFriendRequest', error),
  );
  return respondFriendRequestResultSchema.parse(
    await run(adminFriendsStore(firestore), actor, input, Date.now()),
  );
});
