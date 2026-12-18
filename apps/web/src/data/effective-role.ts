import { resolveBoardRole, type BoardAccessInput, type BoardRole } from '@atrium/shared';
import type { WorkspaceDoc } from './model';

/** True when the owner archived the workspace (WS-archive-1): hidden from lists and read-only. */
export function isWorkspaceArchived(workspace: Pick<WorkspaceDoc, 'archivedAt'>): boolean {
  return workspace.archivedAt != null;
}

/**
 * The role the UI should act on (WS-archive-1): `resolveBoardRole`, except that anyone who can open
 * the entity is a viewer while its workspace is archived. The rules refuse the writes either way;
 * this keeps the edit controls off.
 */
export function effectiveRole(
  entity: BoardAccessInput,
  uid: string,
  workspace: Pick<WorkspaceDoc, 'roles' | 'archivedAt'> | null | undefined,
): BoardRole | null {
  const role = resolveBoardRole(entity, uid, workspace?.roles[uid]);
  return role !== null && workspace && isWorkspaceArchived(workspace) ? 'viewer' : role;
}

/** True when the workspace is known and archived (false while it is still loading). */
export const isArchivedWorkspace = (workspace: WorkspaceDoc | null | undefined): boolean =>
  workspace ? isWorkspaceArchived(workspace) : false;
