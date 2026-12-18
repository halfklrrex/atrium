import { MenuDivider, MenuItem } from '@vibe/core';
import { Archive, Delete, Undo } from '@vibe/icons';
import type { ReactElement } from 'react';
import { isWorkspaceArchived, type WorkspaceDoc } from '../../data';
import { useUiStore } from '../AppShell/ui-store';
import { useWorkspaceArchive } from './useWorkspaceArchive';

/**
 * The owner-only entries of the workspace menus (WS-archive-1): Archive workspace (Restore workspace
 * when it is archived) and Delete workspace, which opens the existing delete dialog. Returns nothing
 * for anyone else, so the page menu and the sidebar menu share one source of truth.
 */
export function useWorkspaceOwnerMenuItems(
  workspace: WorkspaceDoc | null,
  uid: string | null,
): ReactElement[] {
  const openDialog = useUiStore((s) => s.openDialog);
  const { restore } = useWorkspaceArchive();
  if (!workspace || !uid || workspace.roles[uid] !== 'owner') return [];
  const archived = isWorkspaceArchived(workspace);
  return [
    <MenuDivider key="owner-divider" />,
    archived ? (
      <MenuItem
        key="restore"
        title="Restore workspace"
        icon={Undo}
        onClick={() => void restore(workspace)}
      />
    ) : (
      <MenuItem
        key="archive"
        title="Archive workspace"
        icon={Archive}
        onClick={() => openDialog({ type: 'archiveWorkspace', workspaceId: workspace.id })}
      />
    ),
    <MenuItem
      key="delete"
      title="Delete workspace"
      icon={Delete}
      onClick={() => openDialog({ type: 'deleteWorkspace', workspaceId: workspace.id })}
    />,
  ];
}
