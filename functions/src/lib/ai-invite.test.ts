import { describe, expect, it, vi } from 'vitest';
import { autoAcceptAiInvite, type AiAccount, type AiInviteDeps } from './ai-invite';

const account: AiAccount = {
  email: 'ada@example.com',
  emailVerified: true,
  displayName: 'Ada',
  photoURL: null,
  approved: true,
};
const admin = { uid: 'owner', claims: { admin: true } };
const invite = { workspaceId: 'w1', inviteId: 'i1', email: 'Ada@Example.com' };

function deps(overrides: Partial<AiAccount> = {}, aiUid: string | null = 'ai') {
  const accept = vi.fn<AiInviteDeps['accept']>(async () => {});
  return {
    accept,
    getAiUid: async () => aiUid,
    getAccount: async () => ({ ...account, ...overrides }),
  };
}

describe('autoAcceptAiInvite', () => {
  it("accepts a Site Admin's invite to the AI account, as that account", async () => {
    const d = deps();
    expect(await autoAcceptAiInvite(d, admin, invite)).toBe(true);
    expect(d.accept).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 'ai', email: 'ada@example.com', emailVerified: true }),
      { workspaceId: 'w1', inviteId: 'i1' },
    );
  });

  it('leaves everything else pending', async () => {
    const cases = [
      { d: deps(), inviter: { uid: 'friend', claims: {} }, email: invite.email },
      { d: deps(), inviter: { uid: 'friend', claims: { admin: 'true' } }, email: invite.email },
      { d: deps(), inviter: admin, email: 'someone@example.com' },
      { d: deps({}, null), inviter: admin, email: invite.email },
      { d: deps({ approved: false }), inviter: admin, email: invite.email },
      { d: deps({ emailVerified: false }), inviter: admin, email: invite.email },
    ];
    for (const { d, inviter, email } of cases) {
      expect(await autoAcceptAiInvite(d, inviter, { ...invite, email })).toBe(false);
      expect(d.accept).not.toHaveBeenCalled();
    }
  });
});
