import { type WorkspaceDoc } from '../../data';
import { isWorkspaceArchived } from '../../data/effective-role';
import { ArchivedBanner } from './ArchivedBanner';
import styles from './workspace-archive.module.css';

/**
 * The read-only banner for pages inside a workspace (board, doc, dashboard). Renders nothing unless
 * the workspace is archived; only its owner gets Restore.
 */
export function ArchivedNotice({
  workspace,
  uid,
}: {
  workspace: WorkspaceDoc | null | undefined;
  uid: string | null | undefined;
}) {
  if (!workspace || !isWorkspaceArchived(workspace)) return null;
  return (
    <div className={styles.notice}>
      <ArchivedBanner workspace={workspace} canRestore={workspace.roles[uid ?? ''] === 'owner'} />
    </div>
  );
}
