import { Button } from '@vibe/core';
import { useState } from 'react';
import styles from './workspace-archive.module.css';
import { useWorkspaceArchive, type ArchivableWorkspace } from './useWorkspaceArchive';

/** Top of an archived workspace: it is read-only, and the owner can bring it back. */
export function ArchivedBanner({
  workspace,
  canRestore,
}: {
  workspace: ArchivableWorkspace;
  canRestore: boolean;
}) {
  const { restore } = useWorkspaceArchive();
  const [busy, setBusy] = useState(false);
  return (
    <div className={styles.banner} role="status" data-testid="archived-banner">
      <span className={styles.bannerText}>This workspace is archived and read-only.</span>
      {canRestore ? (
        <Button
          size="small"
          loading={busy}
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void restore(workspace).finally(() => setBusy(false));
          }}
        >
          Restore
        </Button>
      ) : null}
    </div>
  );
}
