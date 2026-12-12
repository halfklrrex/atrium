import { resetMembersStore, useMembersStore } from '../data/members-store';
import type { MemberDoc } from '../data/model';
import { ts } from './fixtures';

/** A member doc as the workspace members store holds it. */
export function makeMember(
  id: string,
  displayName: string,
  photoURL: string | null = null,
): MemberDoc {
  return {
    id,
    displayName,
    photoURL,
    email: `${id}@example.com`,
    role: 'member',
    joinedAt: ts(),
    updatedAt: ts(),
  };
}

/** Puts these people in the members store of workspace `w1`, which is the active one. */
export function seedMembers(members: MemberDoc[]): void {
  useMembersStore.setState({
    activeWorkspaceId: 'w1',
    byWorkspace: { w1: { loaded: true, error: null, members } },
  });
}

export { resetMembersStore };
