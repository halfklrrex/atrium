import { Modal, ModalBasicLayout, ModalContent, ModalFooter, ModalHeader } from '@vibe/core';
import { useState } from 'react';
import { useWorkspace } from '../../data';
import styles from './workspace-archive.module.css';
import { ARCHIVE_FAILED, useWorkspaceArchive } from './useWorkspaceArchive';

/** Owner-only confirmation before archiving a workspace. Errors stay in the dialog. */
export function ArchiveWorkspaceDialog({
  workspaceId,
  onClose,
}: {
  workspaceId: string;
  onClose: () => void;
}) {
  const { data: workspace } = useWorkspace(workspaceId);
  const { archive } = useWorkspaceArchive();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!workspace) return null;

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await archive(workspace);
    } catch (error) {
      console.error('Could not archive the workspace', error);
      setFailed(true);
      setBusy(false);
      return;
    }
    onClose();
  };

  return (
    <Modal
      id="archive-workspace-dialog"
      show
      size="small"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <ModalBasicLayout>
        <ModalHeader title={`Archive ${workspace.name}?`} />
        <ModalContent>
          <p className={styles.text}>
            It leaves your sidebar and becomes read-only. You can restore it anytime.
          </p>
          {failed ? (
            <p className={styles.error} role="alert">
              {ARCHIVE_FAILED}
            </p>
          ) : null}
        </ModalContent>
      </ModalBasicLayout>
      <ModalFooter
        primaryButton={{
          text: failed ? 'Try again' : 'Archive',
          onClick: () => void submit(),
          disabled: busy,
          loading: busy,
        }}
        secondaryButton={{ text: 'Cancel', onClick: onClose, disabled: busy }}
      />
    </Modal>
  );
}
