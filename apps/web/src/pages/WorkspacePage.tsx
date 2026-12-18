import { canManageWorkspace } from '@atrium/shared';
import {
  AvatarGroup,
  Button,
  Loader,
  Menu,
  MenuButton,
  MenuItem,
  SplitButton,
  Tab,
  TabList,
} from '@vibe/core';
import {
  Add,
  Board,
  Dashboard,
  Doc,
  ClassicFolder as Folder,
  Delete,
  Locked,
  Settings,
  Time,
  ContentDirectory,
} from '@vibe/icons';
import classNames from 'classnames';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useAuth } from '../auth/auth-context';
import { useUiStore } from '../components/AppShell/ui-store';
import { InlineEdit } from '../components/InlineEdit';
import { showComingSoon, showToast } from '../components/toast-store';
import { UserAvatar } from '../components/UserAvatar';
import { WorkspaceTile } from '../components/WorkspaceTile';
import { EmptyState } from '../components/EmptyState/EmptyState';
import { EmptyWorkspace } from '../components/illustrations';
import { NotFoundPage } from './NotFoundPage';
import { WorkspaceContentList, WorkspaceRecentsList } from '../components/workspace/WorkspaceLists';
import {
  writes,
  useBoards,
  useBoardsByIds,
  useFolders,
  useRecents,
  useWorkspace,
  useWorkspaceDashboards,
  useWorkspaceDocs,
} from '../data';
import { isWorkspaceArchived } from '../data/effective-role';
import styles from './WorkspacePage.module.css';
import pageStyles from './Pages.module.css';
import { idFromSlugParam, workspacePath, workspaceParam } from '../lib/paths';
import { CanonicalUrl } from '../components/CanonicalUrl';
import { ConfirmDialog } from '../components/board-table/ConfirmDialog';
import { describeCallableError, membershipCalls } from '../lib/callables';
import { ArchivedBanner } from '../components/workspace-archive/ArchivedBanner';
import { useWorkspaceOwnerMenuItems } from '../components/workspace-archive/workspaceOwnerMenuItems';

const TAB_RECENTS = 0;
const TAB_CONTENT = 1;

export function WorkspacePage() {
  const { workspaceId: workspaceParamValue } = useParams();
  const workspaceId = idFromSlugParam(workspaceParamValue);
  const navigate = useNavigate();
  const { user, rememberWorkspace } = useAuth();
  const uid = user?.uid ?? null;
  const openDialog = useUiStore((s) => s.openDialog);
  const { data: workspace, loading } = useWorkspace(workspaceId);
  const { data: folders } = useFolders(workspaceId);
  const { data: boards } = useBoards(workspaceId, uid);
  const { data: dashboards } = useWorkspaceDashboards(workspaceId, uid);
  const { data: docs } = useWorkspaceDocs(workspaceId, uid);
  const { data: recents } = useRecents(uid);
  const [chosenTab, setTab] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(false);
  const workspaceFound = workspace !== null;
  const ownerMenuItems = useWorkspaceOwnerMenuItems(workspace, uid);

  // Remember the last workspace the user actually opened.
  useEffect(() => {
    if (workspaceId && workspaceFound) rememberWorkspace(workspaceId);
  }, [workspaceId, workspaceFound, rememberWorkspace]);

  const recentIds = useMemo(
    () => recents.filter((r) => r.workspaceId === workspaceId).map((r) => r.boardId),
    [recents, workspaceId],
  );
  const { boards: recentBoards } = useBoardsByIds(recentIds);
  const recentList = recentIds.flatMap((id) => {
    const board = recentBoards[id];
    return board && board.state === 'active' ? [board] : [];
  });

  // Like monday, open on Recents - but only once there is something to show there.
  const tab = chosenTab ?? (recentList.length > 0 ? TAB_RECENTS : TAB_CONTENT);

  if (loading) {
    return (
      <div className={pageStyles.center} role="status">
        <Loader size="medium" />
      </div>
    );
  }

  // Missing workspaces and ones the user cannot read look the same on purpose.
  if (!workspace) return <NotFoundPage />;

  const role = workspace.roles[uid ?? ''] ?? null;
  // An archived workspace is read-only for everyone (the rules refuse the writes anyway).
  const archived = isWorkspaceArchived(workspace);
  const canManage = canManageWorkspace(role) && !archived;
  const canCreateBoards = (role === 'owner' || role === 'admin' || role === 'member') && !archived;
  const memberIds = workspace.memberIds;

  const save = (patch: Parameters<typeof writes.updateWorkspace>[1]) => {
    writes.updateWorkspace(workspace.id, patch).catch((error: unknown) => {
      console.error('Could not update the workspace', error);
      showToast('Could not save your change.', { type: 'negative' });
    });
  };

  const newBoard = () =>
    openDialog({ type: 'newBoard', workspaceId: workspace.id, folderId: null });
  const newDoc = () => openDialog({ type: 'newDoc', workspaceId: workspace.id, folderId: null });
  const newDashboard = () =>
    openDialog({ type: 'newDashboard', workspaceId: workspace.id, folderId: null });
  const newFolder = () =>
    openDialog({ type: 'folder', workspaceId: workspace.id, parentFolderId: null });
  const isEmpty =
    boards.length === 0 && dashboards.length === 0 && docs.length === 0 && folders.length === 0;

  return (
    <div className={styles.page}>
      <CanonicalUrl param={workspaceParamValue} canonical={workspaceParam(workspace)} />
      {archived ? (
        <div className={styles.inner}>
          <ArchivedBanner workspace={workspace} canRestore={role === 'owner'} />
        </div>
      ) : null}
      <div className={styles.cover} aria-hidden="true" />

      <div className={styles.inner}>
        <header className={styles.header}>
          <WorkspaceTile
            icon={workspace.icon}
            color={workspace.color}
            name={workspace.name}
            size="xl"
            className={styles.avatar}
          />
          <div className={styles.titleBlock}>
            <InlineEdit
              value={workspace.name}
              ariaLabel="Workspace name"
              readOnly={!canManage}
              maxLength={80}
              onCommit={(name) => save({ name })}
              className={styles.name}
            />
            <InlineEdit
              value={workspace.description}
              ariaLabel="Workspace description"
              placeholder="Add workspace description"
              readOnly={!canManage}
              allowEmpty
              maxLength={500}
              onCommit={(description) => save({ description })}
              className={styles.description}
            />
          </div>
          <div className={styles.headerActions}>
            <Button kind="tertiary" size="small" onClick={() => showComingSoon('Feedback')}>
              Feedback
            </Button>
            <AvatarGroup max={3} size="small" type="img">
              {memberIds.map((id) => (
                <UserAvatar key={id} uid={id} />
              ))}
            </AvatarGroup>
            <Button
              size="small"
              disabled={archived}
              onClick={() => openDialog({ type: 'members', workspaceId: workspace.id })}
            >
              Invite / {memberIds.length}
            </Button>
            <MenuButton size="small" aria-label="Workspace options" closeMenuOnItemClick>
              <Menu id="workspace-page-menu" size="medium">
                <MenuItem
                  title="Workspace settings"
                  icon={Settings}
                  disabled={!canManage}
                  disableReason={
                    archived
                      ? 'This workspace is archived'
                      : 'Only workspace admins can change settings'
                  }
                  onClick={() =>
                    openDialog({ type: 'workspaceSettings', workspaceId: workspace.id })
                  }
                />
                <MenuItem
                  title="Archive & Trash"
                  icon={Delete}
                  onClick={() => navigate(workspacePath(workspace, '/trash'))}
                />
                {ownerMenuItems}
                {archived && role && role !== 'owner' ? (
                  <MenuItem
                    title="Leave workspace"
                    icon={Delete}
                    onClick={() => setLeaving(true)}
                  />
                ) : null}
              </Menu>
            </MenuButton>
          </div>
        </header>

        <div className={styles.tabsRow}>
          <TabList activeTabId={tab} onTabChange={setTab} stretchedUnderline>
            <Tab icon={Time}>Recents</Tab>
            <Tab icon={ContentDirectory}>Content</Tab>
            <Tab icon={Locked} disabled>
              Permissions
            </Tab>
          </TabList>
          <SplitButton
            size="small"
            leftIcon={Add}
            disabled={!canCreateBoards}
            onClick={newBoard}
            shouldCloseOnClickInsideDialog
            secondaryDialogContent={
              <Menu id="workspace-add-menu" size="medium">
                <MenuItem title="New board" icon={Board} onClick={newBoard} />
                <MenuItem title="New doc" icon={Doc} onClick={newDoc} />
                <MenuItem title="New dashboard" icon={Dashboard} onClick={newDashboard} />
                <MenuItem
                  title="New folder"
                  icon={Folder}
                  disabled={!canManage}
                  disableReason={
                    archived
                      ? 'This workspace is archived'
                      : 'Only workspace admins can add folders'
                  }
                  onClick={newFolder}
                />
              </Menu>
            }
          >
            Add
          </SplitButton>
        </div>

        <div className={classNames(styles.tabBody, archived && styles.archivedDim)}>
          {isEmpty ? (
            <EmptyState
              size="page"
              className={styles.empty}
              illustration={<EmptyWorkspace />}
              title="This workspace is empty"
              body="Create a board to start planning, or add a folder to organize them."
              primaryAction={{
                label: 'Create board',
                disabled: !canCreateBoards,
                onClick: newBoard,
              }}
              secondaryAction={{
                label: 'Add folder',
                variant: 'button',
                disabled: !canManage,
                onClick: newFolder,
              }}
            />
          ) : tab === TAB_RECENTS ? (
            recentList.length > 0 ? (
              <WorkspaceRecentsList boards={recentList} />
            ) : (
              <p className={styles.muted}>Boards you open in this workspace will show up here.</p>
            )
          ) : tab === TAB_CONTENT ? (
            <WorkspaceContentList
              folders={folders}
              boards={boards}
              dashboards={dashboards}
              docs={docs}
            />
          ) : null}
        </div>
      </div>
      {leaving ? (
        <ConfirmDialog
          title={`Leave ${workspace.name}?`}
          message="You lose access to its boards until someone invites you again."
          confirmLabel="Leave workspace"
          onConfirm={async () => {
            try {
              await membershipCalls.leaveWorkspace({ workspaceId: workspace.id });
              showToast('You left the workspace.', { type: 'positive' });
              void navigate('/');
            } catch (error) {
              console.error('Could not leave the workspace', error);
              showToast(describeCallableError(error, 'Could not leave the workspace.'), {
                type: 'negative',
              });
            }
          }}
          onClose={() => setLeaving(false)}
        />
      ) : null}
    </div>
  );
}
