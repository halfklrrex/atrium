import type {
  DeleteAccountPlanResult,
  DeletionDecision,
  DeletionPlanSharedWorkspace,
} from '@atrium/shared';

/** One owned shared workspace: nothing chosen yet, give it to a member, or delete it for everyone. */
export type WorkspaceChoice = { action: 'transfer'; newOwnerUid: string } | { action: 'delete' };

export type Choices = Record<string, WorkspaceChoice | null>;

type Member = DeletionPlanSharedWorkspace['otherMembers'][number];

const ROLE_RANK: Record<string, number> = { owner: 0, admin: 1 };

/** Candidates for the new owner: admins first, then by name. A workspace may have none. */
export function transferCandidates(workspace: DeletionPlanSharedWorkspace): Member[] {
  return [...workspace.otherMembers].sort((a, b) => {
    const rank = (ROLE_RANK[a.role] ?? 2) - (ROLE_RANK[b.role] ?? 2);
    if (rank !== 0) return rank;
    return (a.displayName ?? a.email ?? '').localeCompare(b.displayName ?? b.email ?? '');
  });
}

export function memberLabel(member: Member): string {
  const name = member.displayName?.trim();
  if (name && member.email) return `${name} (${member.email})`;
  return name || member.email || 'Member';
}

/** Keeps earlier choices where they are still valid in a freshly loaded plan. */
export function keepValidChoices(plan: DeleteAccountPlanResult, previous: Choices): Choices {
  const next: Choices = {};
  for (const workspace of plan.ownedShared) {
    const old = previous[workspace.workspaceId] ?? null;
    if (old?.action === 'delete') next[workspace.workspaceId] = old;
    else if (
      old?.action === 'transfer' &&
      transferCandidates(workspace).some((m) => m.uid === old.newOwnerUid)
    ) {
      next[workspace.workspaceId] = old;
    } else next[workspace.workspaceId] = null;
  }
  return next;
}

/** True when every owned shared workspace has a choice. */
export function allChosen(plan: DeleteAccountPlanResult, choices: Choices): boolean {
  return plan.ownedShared.every((w) => choices[w.workspaceId] != null);
}

/** The `decisions` of `start`: exactly the owned shared workspaces. */
export function toDecisions(plan: DeleteAccountPlanResult, choices: Choices): DeletionDecision[] {
  const decisions: DeletionDecision[] = [];
  for (const workspace of plan.ownedShared) {
    const choice = choices[workspace.workspaceId];
    if (!choice) continue;
    decisions.push(
      choice.action === 'transfer'
        ? {
            workspaceId: workspace.workspaceId,
            action: 'transfer',
            newOwnerUid: choice.newOwnerUid,
          }
        : { workspaceId: workspace.workspaceId, action: 'delete' },
    );
  }
  return decisions;
}

const list = (names: string[]): string =>
  names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** The confirm step's summary, from the plan and the choices. */
export function summarize(plan: DeleteAccountPlanResult, choices: Choices): string {
  const kept: string[] = [];
  const deleted: string[] = [];
  for (const workspace of plan.ownedShared) {
    (choices[workspace.workspaceId]?.action === 'transfer' ? kept : deleted).push(workspace.name);
  }
  for (const solo of plan.ownedSolo) deleted.push(solo.name);
  const parts: string[] = [];
  if (kept.length) parts.push(`${list(kept)} will be given to the new owner you chose.`);
  if (deleted.length) parts.push(`${list(deleted)} will be deleted for everyone in it.`);
  if (plan.memberOfCount > 0) {
    parts.push(
      `You'll leave ${plan.memberOfCount} other workspace${plan.memberOfCount === 1 ? '' : 's'}.`,
    );
  }
  return parts.join(' ');
}
