import { updateMyIdentityRequestSchema, updateMyIdentityResultSchema } from '@atrium/shared';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest, parseInput } from '../lib/actor';
import { db } from '../lib/admin';
import { adminIdentityStore } from '../lib/admin-identity';
import { updateIdentity } from '../lib/identity';

/**
 * Settings -> Identity (PROFILE-1): the caller changes their display name and picture, or goes back
 * to the Google ones. Approved accounts only (the default of `actorFromRequest`). A Site Admin may
 * pass `targetUid`, but only for the AI account. 10 changes per hour per person.
 */
export const updateMyIdentity = onCall({ memory: '256MiB' }, async (request) => {
  const actor = actorFromRequest(request);
  const input = parseInput(updateMyIdentityRequestSchema, request.data, 'updateMyIdentity');
  const result = await updateIdentity(adminIdentityStore(db()), actor, input, Date.now());
  return updateMyIdentityResultSchema.parse(result);
});
