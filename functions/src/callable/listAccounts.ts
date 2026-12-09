import {
  identityOverrideOf,
  listAccountsRequestSchema,
  listAccountsResultSchema,
} from '@atrium/shared';
import { logger } from 'firebase-functions/v2';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest, parseInput } from '../lib/actor';
import { assertAdminToken, listAccounts as run } from '../lib/account-admin';
import { db } from '../lib/admin';
import { adminAccountAuth, adminAccountStore } from '../lib/admin-account';
import { adminMcpStore } from '../mcp/oauth/admin-store';

/** The AI account and its name and picture set in Atrium; absent when none (or on a read failure). */
async function aiAccount() {
  try {
    const uid = await adminMcpStore(db()).getAiUid();
    if (!uid) return null;
    const snap = await db().collection('users').doc(uid).get();
    return { uid, identity: identityOverrideOf(snap.exists ? snap.data() : null) };
  } catch (error) {
    logger.warn('Could not read the AI account for the account list', { error });
    return null;
  }
}

/** One page of accounts for the admin screen. Site admins only; emails never leave through rules. */
export const listAccounts = onCall(async (request) => {
  const actor = actorFromRequest(request);
  assertAdminToken(actor.claims);
  const input = parseInput(listAccountsRequestSchema, request.data, 'listAccounts');
  const result = await run(
    { auth: adminAccountAuth(), store: adminAccountStore(db()), ai: await aiAccount() },
    input,
  );
  return listAccountsResultSchema.parse(result);
});
