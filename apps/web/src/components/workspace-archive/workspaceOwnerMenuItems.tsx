import { MenuDivider, MenuItem } from '@vibe/core';
import { Archive, Delete, Undo } from '@vibe/icons';
import type { ReactElement } from 'react';
import { useActiveWorkspaces, type WorkspaceDoc } from '../../data';
import { isWorkspaceArchived } from '../../data/effective-role';
import { useUiStore } from '../AppShell/ui-store';
import styles from './workspace-archive.module.css';
import { useWorkspaceArchive } from './useWorkspaceArchive';

export const KEEP_ONE_ACTIVE = 'Keep at least one active workspace.';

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
  const { data: active } = useActiveWorkspaces(uid);
  if (!workspace || !uid || workspace.roles[uid] !== 'owner') return [];
  const archived = isWorkspaceArchived(workspace);
  // The last active workspace stays: archiving it would leave the person with nowhere to work.
  const onlyActive = !archived && active.every((w) => w.id === workspace.id);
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
        disabled={onlyActive}
        disableReason={KEEP_ONE_ACTIVE}
        onClick={() => openDialog({ type: 'archiveWorkspace', workspaceId: workspace.id })}
      />
    ),
    <MenuItem
      key="delete"
      title="Delete workspace"
      icon={Delete}
      className={styles.danger}
      onClick={() => openDialog({ type: 'deleteWorkspace', workspaceId: workspace.id })}
    />,
  ];
}
