import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { workspaceArchiveCalls } from '../../lib/callables';
import { workspacePath } from '../../lib/paths';
import { showToast } from '../toast-store';

/** What the actions need to know about a workspace. */
export interface ArchivableWorkspace {
  id: string;
  name: string;
}

export const RESTORE_FAILED = "Couldn't restore this workspace. Try again.";
export const ARCHIVE_FAILED = "Couldn't archive this workspace. Try again.";

/**
 * Archive and restore a workspace (WS-archive-1). The callable does the work and is idempotent; the
 * lists update by themselves because the workspace query is live.
 */
export function useWorkspaceArchive() {
  const navigate = useNavigate();

  /** Restores it. `open` takes the person back into the workspace (the Undo toast does). */
  const restore = useCallback(
    async (workspace: ArchivableWorkspace, options: { open?: boolean } = {}): Promise<boolean> => {
      try {
        await workspaceArchiveCalls.setArchived(workspace.id, false);
      } catch (error) {
        console.error('Could not restore the workspace', error);
        showToast(RESTORE_FAILED, { type: 'negative' });
        return false;
      }
      showToast(`${workspace.name} restored`, { type: 'positive' });
      if (options.open) void navigate(workspacePath(workspace));
      return true;
    },
    [navigate],
  );

  /**
   * Archives it, then leaves the workspace for the "All workspaces" page (the sidebar falls back to
   * the next active workspace by itself) with an Undo toast. Throws when the call fails, so the
   * confirm dialog can show its error state.
   */
  const archive = useCallback(
    async (workspace: ArchivableWorkspace): Promise<void> => {
      await workspaceArchiveCalls.setArchived(workspace.id, true);
      void navigate('/workspaces');
      showToast(`${workspace.name} archived`, {
        action: { label: 'Undo', onClick: () => void restore(workspace, { open: true }) },
      });
    },
    [navigate, restore],
  );

  return { archive, restore };
}
