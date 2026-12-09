import { sendFriendRequestRequestSchema, sendFriendRequestResultSchema } from '@atrium/shared';
import { logger } from 'firebase-functions/v2';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest, parseInput } from '../lib/actor';
import { db } from '../lib/admin';
import { adminFriendsStore } from '../lib/admin-friends';
import { sendFriendRequest as run } from '../lib/friends';
import { withIdentityBestEffort } from '../lib/identity-admin';

/**
 * Settings -> Friends (FRIENDS-1): ask the person with this email to be friends. Approved accounts
 * only. ALWAYS answers `{ ok: true }` for a valid email, whether or not it belongs to an approved
 * account, to yourself or to an existing friend, so nobody can find out who uses Atrium. The only
 * errors depend on the caller (10 requests an hour, 100 friends, 20 waiting).
 */
export const sendFriendRequest = onCall({ memory: '256MiB' }, async (request) => {
  const caller = actorFromRequest(request);
  const input = parseInput(sendFriendRequestRequestSchema, request.data, 'sendFriendRequest');
  const firestore = db();
  const actor = await withIdentityBestEffort(firestore, caller, (error) =>
    logger.warn('Could not load the caller identity for sendFriendRequest', error),
  );
  return sendFriendRequestResultSchema.parse(
    await run(adminFriendsStore(firestore), actor, input.email),
  );
});
