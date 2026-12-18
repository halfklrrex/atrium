import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeWorkspace, ts } from '../../test/fixtures';
import { chooseMenuItem } from '../../test/menu';
import { useUiStore } from '../AppShell/ui-store';
import { Sidebar } from './Sidebar';

const mocks = vi.hoisted(() => ({ uid: 'u1', workspace: null as unknown, addMenu: vi.fn() }));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../lib/callables', () => ({ workspaceArchiveCalls: { setArchived: vi.fn() } }));
vi.mock('../../auth/auth-context', () => ({ useAuth: () => ({ user: { uid: mocks.uid } }) }));
vi.mock('../AppShell/useCurrentWorkspace', () => ({
  useCurrentWorkspace: () => ({
    workspace: mocks.workspace,
    workspaces: [],
    loading: false,
    error: null,
  }),
}));
vi.mock('../../data', async (importOriginal) => {
  const none = { data: [], loading: false, error: null };
  return {
    ...((await importOriginal()) as Record<string, unknown>),
    useActiveWorkspaces: () => ({
      data: [{ id: 'w1' }, { id: 'w2' }],
      loading: false,
      error: null,
    }),
    useFolders: () => none,
    useBoards: () => none,
    useWorkspaceDashboards: () => none,
    useWorkspaceDocs: () => none,
  };
});
vi.mock('./Favorites', () => ({ Favorites: () => null }));
vi.mock('./SidebarTree', () => ({ SidebarTree: () => null }));
vi.mock('./WorkspaceSwitcher', () => ({ WorkspaceSwitcher: () => null }));
vi.mock('./AddMenu', () => ({
  AddMenu: (props: { canCreateBoards: boolean; canManageFolders: boolean }) => {
    mocks.addMenu(props);
    return null;
  },
}));

const user = userEvent.setup({ pointerEventsCheck: 0 });
const roles = { u1: 'owner', u2: 'admin', u3: 'member' } as const;
const live = makeWorkspace({ id: 'w1', name: 'Family Trips', roles });
const shelved = makeWorkspace({ id: 'w1', name: 'Family Trips', roles, archivedAt: ts() });

async function openMenu(workspace: unknown, uid = 'u1') {
  mocks.workspace = workspace;
  mocks.uid = uid;
  render(
    <MemoryRouter>
      <Sidebar />
    </MemoryRouter>,
  );
  await user.click(screen.getByRole('button', { name: 'Workspace options' }));
  await screen.findByRole('menuitem', { name: 'Browse all workspaces' });
}

beforeEach(() => {
  mocks.addMenu.mockReset();
  useUiStore.setState({ dialog: null });
});

describe('Sidebar workspace menu', () => {
  it('gives the owner Archive and Delete, and Archive opens the confirm', async () => {
    await openMenu(live);
    expect(screen.getByRole('menuitem', { name: 'Delete workspace' })).toBeInTheDocument();
    await chooseMenuItem(user, 'Archive workspace');
    expect(useUiStore.getState().dialog).toEqual({ type: 'archiveWorkspace', workspaceId: 'w1' });
  });

  it('Delete opens the existing delete dialog', async () => {
    await openMenu(live);
    await chooseMenuItem(user, 'Delete workspace');
    expect(useUiStore.getState().dialog).toEqual({ type: 'deleteWorkspace', workspaceId: 'w1' });
  });

  it('gives the owner Restore instead of Archive on an archived workspace', async () => {
    await openMenu(shelved);
    expect(screen.getByRole('menuitem', { name: 'Restore workspace' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Archive workspace' })).toBeNull();
  });

  it.each(['u2', 'u3'])('gives %s neither entry', async (uid) => {
    await openMenu(live, uid);
    expect(screen.queryByRole('menuitem', { name: 'Archive workspace' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Delete workspace' })).toBeNull();
  });

  it('turns off adding boards and folders in an archived workspace', async () => {
    await openMenu(shelved);
    expect(mocks.addMenu).toHaveBeenLastCalledWith(
      expect.objectContaining({ canCreateBoards: false, canManageFolders: false }),
    );
  });

  it('keeps adding on in an active one', async () => {
    await openMenu(live);
    expect(mocks.addMenu).toHaveBeenLastCalledWith(
      expect.objectContaining({ canCreateBoards: true, canManageFolders: true }),
    );
  });
});
