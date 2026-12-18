import { Button, Icon, Skeleton } from '@vibe/core';
import { DropdownChevronDown, NavigationChevronRight } from '@vibe/icons';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import type { WorkspaceDoc } from '../../data';
import { formatUpdated } from '../../lib/format';
import { workspacePath } from '../../lib/paths';
import { WorkspaceTile } from '../WorkspaceTile';
import styles from './workspace-archive.module.css';
import { useWorkspaceArchive } from './useWorkspaceArchive';

export const ARCHIVED_LOAD_FAILED = "Couldn't load archived workspaces.";
export const ARCHIVED_EMPTY = 'Nothing is archived. Workspaces you archive show up here.';

/** The collapsible "Archived" list on the All workspaces page (WS-archive-1). */
export function ArchivedSection({
  workspaces,
  uid,
  loading,
  error,
  onRetry,
}: {
  workspaces: readonly WorkspaceDoc[];
  uid: string | null;
  loading: boolean;
  error: Error | null;
  onRetry: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { restore } = useWorkspaceArchive();
  const bodyId = useId();
  const count = loading || error ? '…' : String(workspaces.length);

  return (
    <section className={styles.section} aria-label="Archived workspaces">
      <button
        type="button"
        className={styles.sectionHeader}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon icon={open ? DropdownChevronDown : NavigationChevronRight} size={16} />
        <span>Archived ({count})</span>
      </button>
      <div id={bodyId} hidden={!open}>
        {loading ? (
          <div className={styles.skeletons} role="status" aria-label="Loading archived workspaces">
            <Skeleton type="rectangle" className={styles.skeletonRow} />
            <Skeleton type="rectangle" className={styles.skeletonRow} />
          </div>
        ) : error ? (
          <div className={styles.failure} role="alert">
            <span>{ARCHIVED_LOAD_FAILED}</span>
            <Button size="small" kind="secondary" onClick={onRetry}>
              Try again
            </Button>
          </div>
        ) : workspaces.length === 0 ? (
          <p className={styles.empty}>{ARCHIVED_EMPTY}</p>
        ) : (
          <ul className={styles.rows}>
            {workspaces.map((workspace) => (
              <li key={workspace.id} className={styles.row}>
                <WorkspaceTile
                  icon={workspace.icon}
                  color={workspace.color}
                  name={workspace.name}
                  size="sm"
                />
                <span className={styles.rowText}>
                  <Link to={workspacePath(workspace)} className={styles.rowName}>
                    {workspace.name}
                  </Link>
                  <span className={styles.rowMeta}>
                    Archived {formatUpdated(workspace.archivedAt)}
                  </span>
                </span>
                {uid && workspace.roles[uid] === 'owner' ? (
                  <Button
                    size="small"
                    kind="secondary"
                    loading={busyId === workspace.id}
                    disabled={busyId !== null}
                    onClick={() => {
                      setBusyId(workspace.id);
                      void restore(workspace).finally(() => setBusyId(null));
                    }}
                  >
                    Restore
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
