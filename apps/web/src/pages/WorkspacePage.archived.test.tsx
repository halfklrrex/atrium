import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeWorkspace, ts } from '../test/fixtures';
import { chooseMenuItem } from '../test/menu';
import { useUiStore } from '../components/AppShell/ui-store';
import { WorkspacePage } from './WorkspacePage';

const mocks = vi.hoisted(() => ({
  uid: 'u1',
  workspace: null as unknown,
  setArchived: vi.fn(),
}));

vi.mock('../lib/firebase', () => ({ db: {} }));
vi.mock('../lib/callables', () => ({ workspaceArchiveCalls: { setArchived: mocks.setArchived } }));
vi.mock('../auth/auth-context', () => ({
  useAuth: () => ({ user: { uid: mocks.uid }, rememberWorkspace: vi.fn() }),
}));
vi.mock('../components/workspace/WorkspaceLists', () => ({
  WorkspaceContentList: () => null,
  WorkspaceRecentsList: () => null,
}));
vi.mock('../components/UserAvatar', () => ({ UserAvatar: () => null }));
vi.mock('../data', async (importOriginal) => {
  const none = { data: [], loading: false, error: null };
  return {
    ...((await importOriginal()) as Record<string, unknown>),
    useWorkspace: () => ({ data: mocks.workspace, loading: false, error: null }),
    useFolders: () => none,
    useBoards: () => none,
    useWorkspaceDashboards: () => none,
    useWorkspaceDocs: () => none,
    useRecents: () => none,
    useBoardsByIds: () => ({ boards: {}, loading: false }),
    writes: {},
  };
});

const user = userEvent.setup({ pointerEventsCheck: 0 });
const roles = { u1: 'owner', u2: 'admin', u3: 'member' } as const;
const live = makeWorkspace({ id: 'w1', name: 'Family Trips', roles });
const shelved = makeWorkspace({
  id: 'w1',
  name: 'Family Trips',
  roles,
  archivedAt: ts(),
  archivedBy: 'u1',
});

const open = (workspace: unknown, uid = 'u1') => {
  mocks.workspace = workspace;
  mocks.uid = uid;
  render(
    <MemoryRouter initialEntries={['/workspaces/w1']}>
      <Routes>
        <Route path="/workspaces/:workspaceId" element={<WorkspacePage />} />
      </Routes>
    </MemoryRouter>,
  );
};
const off = (el: HTMLElement) =>
  el.getAttribute('aria-disabled') === 'true' || (el as HTMLButtonElement).disabled;

beforeEach(() => {
  mocks.setArchived.mockReset().mockResolvedValue(undefined);
  useUiStore.setState({ dialog: null });
});

describe('WorkspacePage for an archived workspace', () => {
  it('shows no banner on an active workspace and lets members create', () => {
    open(live);
    expect(screen.queryByTestId('archived-banner')).toBeNull();
    expect(off(screen.getByRole('button', { name: /^Invite/ }))).toBe(false);
  });

  it('shows the banner with Restore to the owner', () => {
    open(shelved);
    expect(screen.getByText('This workspace is archived and read-only.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument();
  });

  it.each(['u2', 'u3'])('shows the banner without Restore to %s', (uid) => {
    open(shelved, uid);
    expect(screen.getByText('This workspace is archived and read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  });

  it('turns off Invite and the Create board action, and makes the name read-only', () => {
    open(shelved);
    expect(off(screen.getByRole('button', { name: /^Invite/ }))).toBe(true);
    expect(off(screen.getByRole('button', { name: 'Create board' }))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Workspace name' })).toBeNull();
  });

  it('offers the owner Restore and Delete in the page menu, not Archive', async () => {
    open(shelved);
    await user.click(screen.getByRole('button', { name: 'Workspace options' }));
    expect(await screen.findByRole('menuitem', { name: 'Restore workspace' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete workspace' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Archive workspace' })).toBeNull();
  });

  it('offers the owner of an active workspace Archive and Delete, and Archive opens the confirm', async () => {
    open(live);
    await user.click(screen.getByRole('button', { name: 'Workspace options' }));
    await chooseMenuItem(user, 'Archive workspace');
    expect(useUiStore.getState().dialog).toEqual({ type: 'archiveWorkspace', workspaceId: 'w1' });
  });

  it('gives an admin no archive or delete entries', async () => {
    open(live, 'u2');
    await user.click(screen.getByRole('button', { name: 'Workspace options' }));
    expect(await screen.findByRole('menuitem', { name: 'Workspace settings' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Archive workspace' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Delete workspace' })).toBeNull();
  });
});
