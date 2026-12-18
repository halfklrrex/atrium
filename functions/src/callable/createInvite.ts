import {
  APP_BASE_URL,
  accountStatusFromClaims,
  createInviteRequestSchema,
  createInviteResultSchema,
} from '@atrium/shared';
import { getAuth } from 'firebase-admin/auth';
import { logger } from 'firebase-functions/v2';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest, parseInput } from '../lib/actor';
import { db } from '../lib/admin';
import { autoAcceptAiInvite } from '../lib/ai-invite';
import { acceptInviteInTransaction, createInviteInTransaction } from '../lib/membership';
import { withIdentityBestEffort } from '../lib/identity-admin';
import { adminMembershipTx } from '../lib/membership-admin';
import { adminProfileStore } from '../lib/admin-profile';
import { syncProfileToWorkspaces } from '../lib/profile';
import { adminMcpStore } from '../mcp/oauth/admin-store';
import { assertWorkspaceActive } from '../lib/assert-workspace-active';

/** Owner or admin invites an email address to a workspace; returns the link to send them. */
export const createInvite = onCall(async (request) => {
  const caller = actorFromRequest(request);
  const input = parseInput(createInviteRequestSchema, request.data, 'createInvite');
  await assertWorkspaceActive(input.workspaceId);
  const firestore = db();
  const actor = await withIdentityBestEffort(firestore, caller, (error) =>
    logger.warn('Could not load the caller identity for createInvite', error),
  );
  const result = await firestore.runTransaction((tx) =>
    createInviteInTransaction(
      adminMembershipTx(firestore, tx),
      actor,
      input,
      Date.now(),
      APP_BASE_URL,
    ),
  );
  const parsed = createInviteResultSchema.parse(result);
  // Best effort: on any failure the invite simply stays pending.
  try {
    const accepted = await autoAcceptAiInvite(
      {
        getAiUid: () => adminMcpStore(firestore).getAiUid(),
        getAccount: async (uid) => {
          const user = await getAuth().getUser(uid);
          return {
            email: user.email ?? null,
            emailVerified: user.emailVerified,
            displayName: user.displayName ?? null,
            photoURL: user.photoURL ?? null,
            approved: !user.disabled && accountStatusFromClaims(user.customClaims) === 'approved',
          };
        },
        accept: async (ai, invite) => {
          const aiActor = await withIdentityBestEffort(firestore, ai, (error) =>
            logger.warn('Could not load the AI identity for the auto-accept', error),
          );
          await firestore.runTransaction((tx) =>
            acceptInviteInTransaction(
              adminMembershipTx(firestore, tx),
              aiActor,
              invite,
              Date.now(),
            ),
          );
          await syncProfileToWorkspaces(adminProfileStore(firestore), ai.uid, [invite.workspaceId]);
        },
      },
      actor,
      { workspaceId: input.workspaceId, inviteId: parsed.inviteId, email: input.email },
    );
    if (accepted) logger.info('Invite to the AI account accepted automatically');
  } catch (error) {
    logger.warn('Auto-accept of an AI invite failed', error);
  }
  // The inviter's member doc may just have been healed without the optional profile fields.
  try {
    await syncProfileToWorkspaces(adminProfileStore(firestore), actor.uid, [input.workspaceId]);
  } catch (error) {
    logger.warn('Profile copy after createInvite failed', error);
  }
  return parsed;
});
