import { normalizeEmail } from '@atrium/shared';
import type { Actor } from './membership';

/**
 * Invites to the AI account (`system/mcpConfig.aiUid`, the account behind `/mcp-ai`) are accepted
 * as soon as they are made, but only when a Site Admin makes them. Anyone else's invite stays
 * pending: otherwise any workspace owner could pull the AI into their content and instruct it.
 */

export interface AiAccount {
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  photoURL: string | null;
  approved: boolean;
}

export interface AiInviteDeps {
  getAiUid(): Promise<string | null>;
  getAccount(uid: string): Promise<AiAccount | null>;
  /** Runs the normal accept as `actor`, with all of its checks. */
  accept(actor: Actor, invite: { workspaceId: string; inviteId: string }): Promise<void>;
}

export async function autoAcceptAiInvite(
  deps: AiInviteDeps,
  inviter: { uid: string; claims: Readonly<Record<string, unknown>> },
  invite: { workspaceId: string; inviteId: string; email: string },
): Promise<boolean> {
  if (inviter.claims.admin !== true) return false;
  const uid = await deps.getAiUid();
  if (!uid || uid === inviter.uid) return false;
  const account = await deps.getAccount(uid);
  if (!account?.approved || !account.emailVerified || !account.email) return false;
  if (normalizeEmail(account.email) !== normalizeEmail(invite.email)) return false;
  await deps.accept(
    {
      uid,
      email: account.email,
      emailVerified: true,
      displayName: account.displayName,
      photoURL: account.photoURL,
    },
    { workspaceId: invite.workspaceId, inviteId: invite.inviteId },
  );
  return true;
}
