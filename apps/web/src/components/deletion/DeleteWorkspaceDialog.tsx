import { Button, Modal, ModalBasicLayout, ModalContent, ModalHeader, TextField } from '@vibe/core';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../../auth/auth-context';
import { useBoards, useWorkspace, useWorkspaces } from '../../data';
import { deletionCalls } from '../../lib/callables';
import { submitOnEnter } from '../dialogs/submitOnEnter';
import { showToast } from '../toast-store';
import { classifyDeletionError, describeDeletionFailure } from './deletion-errors';
import styles from './deletion.module.css';

/** What the dialog remembers about the workspace: its own listener loses access once it is sealed. */
interface Snapshot {
  name: string;
  members: number;
}

/** Workspace settings > Danger zone > Delete workspace (GDPR-2 G2): typed-name confirmation. */
export function DeleteWorkspaceDialog({
  workspaceId,
  onClose,
}: {
  workspaceId: string;
  onClose: () => void;
}) {
  const { user, retryBootstrap } = useAuth();
  const uid = user?.uid ?? '';
  const navigate = useNavigate();
  const { data: workspace } = useWorkspace(workspaceId);
  const { data: boards } = useBoards(workspaceId, uid);
  const { data: workspaces } = useWorkspaces(uid || null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<Snapshot | null>(null);

  // Remember the workspace while it is readable; once it is sealed the listener goes empty.
  if (workspace && (info?.name !== workspace.name || info.members !== workspace.memberIds.length)) {
    setInfo({ name: workspace.name, members: workspace.memberIds.length });
  }
  if (!info) return null;

  const matches =
    typed.trim().toLowerCase() === info.name.trim().toLowerCase() && typed.trim() !== '';
  // Archived workspaces count: while the person still belongs to one, no new personal one is made.
  const wasLast = workspaces.length <= 1;

  const submit = async () => {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    try {
      await deletionCalls.deleteWorkspace(workspaceId, typed.trim());
    } catch (e) {
      setError(describeDeletionFailure(classifyDeletionError(e), 'workspace'));
      setBusy(false);
      return;
    }
    showToast('Workspace deleted', { type: 'positive' });
    onClose();
    navigate('/workspaces');
    // The person's last workspace is gone: bootstrapUser creates a new personal one.
    if (wasLast) retryBootstrap();
  };

  return (
    <Modal
      id="delete-workspace-dialog"
      show
      size="small"
      className={styles.modal}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <ModalBasicLayout>
        <ModalHeader title={`Delete ${info.name}?`} />
        <ModalContent>
          <div className={styles.body}>
            <p className={styles.text}>
              Its {boards.length} board{boards.length === 1 ? '' : 's'}, dashboards and files are
              deleted for all {info.members} member{info.members === 1 ? '' : 's'}. This can&apos;t
              be undone.
            </p>
            <TextField
              title="Type the workspace name to confirm"
              inputAriaLabel="Type the workspace name to confirm"
              value={typed}
              onChange={(value: string) => setTyped(value)}
              onKeyDown={submitOnEnter(() => void submit())}
              disabled={busy}
              autoFocus
              size="medium"
            />
            {error ? (
              <p className={styles.alert} role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </ModalContent>
      </ModalBasicLayout>
      <div className={styles.footer}>
        <div className={styles.footerEnd}>
          <Button kind="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            color="negative"
            onClick={() => void submit()}
            disabled={!matches || busy}
            loading={busy}
          >
            Delete workspace
          </Button>
        </div>
      </div>
    </Modal>
  );
}
