import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Menu } from '@vibe/core';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeWorkspace, ts } from '../../test/fixtures';
import { chooseMenuItem } from '../../test/menu';
import { useUiStore } from '../AppShell/ui-store';
import { ArchiveWorkspaceDialog } from './ArchiveWorkspaceDialog';
import { ArchivedBanner } from './ArchivedBanner';
import { ARCHIVED_EMPTY, ARCHIVED_LOAD_FAILED, ArchivedSection } from './ArchivedSection';
import { useWorkspaceOwnerMenuItems } from './workspaceOwnerMenuItems';
import { ARCHIVE_FAILED, RESTORE_FAILED } from './useWorkspaceArchive';

const mocks = vi.hoisted(() => ({
  setArchived: vi.fn(),
  showToast: vi.fn(),
  workspace: null as unknown,
  active: [] as Array<{ id: string }>,
}));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../lib/callables', () => ({
  workspaceArchiveCalls: { setArchived: mocks.setArchived },
}));
vi.mock('../toast-store', () => ({ showToast: mocks.showToast }));
vi.mock('../../data', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  useWorkspace: () => ({ data: mocks.workspace, loading: false, error: null }),
  useActiveWorkspaces: () => ({ data: mocks.active, loading: false, error: null }),
}));

const user = userEvent.setup({ pointerEventsCheck: 0 });

const active = makeWorkspace({
  id: 'w1',
  name: 'Family Trips',
  roles: { u1: 'owner', u2: 'admin', u3: 'member', u4: 'viewer' },
});
const other = makeWorkspace({ id: 'w9', name: 'Second' });
const archived = makeWorkspace({
  id: 'w2',
  name: 'Old Garden',
  roles: { u1: 'owner', u3: 'member' },
  archivedAt: ts(),
  archivedBy: 'u1',
});

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}
const renderIn = (ui: React.ReactNode) =>
  render(
    <MemoryRouter initialEntries={['/workspaces/w1']}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              {ui}
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
const lastToast = () =>
  mocks.showToast.mock.calls.at(-1) as [
    string,
    { type?: string; action: { label: string; onClick: () => void } },
  ];

beforeEach(() => {
  mocks.setArchived.mockReset().mockResolvedValue(undefined);
  mocks.showToast.mockReset();
  mocks.workspace = active;
  mocks.active = [active, other];
  useUiStore.setState({ dialog: null });
});

function OwnerMenu({ workspace, uid }: { workspace: typeof active; uid: string | null }) {
  const items = useWorkspaceOwnerMenuItems(workspace, uid);
  return (
    <Menu id="t" size="medium">
      {items}
    </Menu>
  );
}
const entries = () => screen.queryAllByRole('menuitem').map((e) => e.textContent);

describe('owner menu entries', () => {
  it('gives the owner Archive and Delete', () => {
    renderIn(<OwnerMenu workspace={active} uid="u1" />);
    expect(entries()).toEqual(['Archive workspace', 'Delete workspace']);
  });

  it.each(['u2', 'u3', 'u4', 'stranger', null])('gives %s nothing', (uid) => {
    renderIn(<OwnerMenu workspace={active} uid={uid} />);
    expect(entries()).toEqual([]);
  });

  it('turns Archive off when it is the only active workspace', () => {
    mocks.active = [active];
    renderIn(<OwnerMenu workspace={active} uid="u1" />);
    const archive = screen.getByRole('menuitem', { name: 'Archive workspace' });
    expect(archive.className).toMatch(/disabled/);
    expect(screen.getByRole('menuitem', { name: 'Delete workspace' }).className).not.toMatch(
      /disabled/,
    );
  });

  it('keeps Restore on when no workspace is active', () => {
    mocks.active = [];
    renderIn(<OwnerMenu workspace={archived} uid="u1" />);
    expect(screen.getByRole('menuitem', { name: 'Restore workspace' }).className).not.toMatch(
      /disabled/,
    );
  });

  it('swaps Archive for Restore when the workspace is archived', () => {
    renderIn(<OwnerMenu workspace={archived} uid="u1" />);
    expect(entries()).toEqual(['Restore workspace', 'Delete workspace']);
  });

  it('offers non-owners nothing on an archived workspace either', () => {
    renderIn(<OwnerMenu workspace={archived} uid="u3" />);
    expect(entries()).toEqual([]);
  });

  it('opens the archive confirm and the existing delete dialog', async () => {
    renderIn(<OwnerMenu workspace={active} uid="u1" />);
    await chooseMenuItem(user, 'Archive workspace');
    await waitFor(() =>
      expect(useUiStore.getState().dialog).toEqual({ type: 'archiveWorkspace', workspaceId: 'w1' }),
    );
    await chooseMenuItem(user, 'Delete workspace');
    await waitFor(() =>
      expect(useUiStore.getState().dialog).toEqual({ type: 'deleteWorkspace', workspaceId: 'w1' }),
    );
  });

  it('restores from the menu', async () => {
    renderIn(<OwnerMenu workspace={archived} uid="u1" />);
    await chooseMenuItem(user, 'Restore workspace');
    await waitFor(() => expect(mocks.setArchived).toHaveBeenCalledWith('w2', false));
    await waitFor(() => expect(lastToast()[0]).toBe('Old Garden restored'));
  });
});

describe('archive confirm dialog', () => {
  const onClose = vi.fn();
  beforeEach(() => onClose.mockReset());
  const open = () => renderIn(<ArchiveWorkspaceDialog workspaceId="w1" onClose={onClose} />);

  it('asks once, in the approved words', () => {
    open();
    expect(screen.getByText('Archive Family Trips?')).toBeInTheDocument();
    expect(
      screen.getByText('It leaves your sidebar and becomes read-only. You can restore it anytime.'),
    ).toBeInTheDocument();
    expect(mocks.setArchived).not.toHaveBeenCalled();
  });

  it('cancels without calling the server', async () => {
    open();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(mocks.setArchived).not.toHaveBeenCalled();
  });

  it('archives, closes, leaves for All workspaces and offers Undo', async () => {
    open();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.setArchived).toHaveBeenCalledWith('w1', true);
    expect(screen.getByTestId('where')).toHaveTextContent('/workspaces');
    expect(screen.getByTestId('where').textContent).not.toContain('w1');
    const [text, options] = lastToast();
    expect(text).toBe('Family Trips archived');
    expect(options.action.label).toBe('Undo');
  });

  it('Undo restores the workspace and opens it again', async () => {
    open();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    lastToast()[1].action.onClick();
    await waitFor(() => expect(mocks.setArchived).toHaveBeenLastCalledWith('w1', false));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('w1'));
  });

  it('keeps the dialog open with the error, and retries', async () => {
    mocks.setArchived.mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    open();
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText(ARCHIVE_FAILED)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled(), { timeout: 4000 });
    expect(mocks.setArchived).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(ARCHIVE_FAILED)).toBeNull();
  });

  it('renders nothing while the workspace is unknown', () => {
    mocks.workspace = null;
    open();
    expect(screen.queryByText(/Archive .*\?/)).toBeNull();
  });
});

describe('archived banner', () => {
  it('shows Restore to the owner, who brings it back', async () => {
    renderIn(<ArchivedBanner workspace={archived} canRestore />);
    expect(screen.getByText('This workspace is archived and read-only.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(mocks.setArchived).toHaveBeenCalledWith('w2', false));
    await waitFor(() => expect(lastToast()[0]).toBe('Old Garden restored'));
  });

  it('shows no Restore to anyone else', () => {
    renderIn(<ArchivedBanner workspace={archived} canRestore={false} />);
    expect(screen.getByText('This workspace is archived and read-only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  });

  it('says so when the restore fails', async () => {
    mocks.setArchived.mockRejectedValueOnce(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderIn(<ArchivedBanner workspace={archived} canRestore />);
    await user.click(screen.getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(lastToast()).toEqual([RESTORE_FAILED, { type: 'negative' }]));
  });
});

describe('Archived section', () => {
  const props = { uid: 'u1', loading: false, error: null, onRetry: vi.fn() };
  const memberOnly = makeWorkspace({
    id: 'w3',
    name: 'Book Club',
    roles: { u1: 'member' },
    archivedAt: ts(),
    archivedBy: 'u9',
  });

  it('lists archived workspaces with Restore for owners only', async () => {
    renderIn(<ArchivedSection {...props} workspaces={[archived, memberOnly]} />);
    expect(screen.getByRole('button', { name: /Archived \(2\)/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Old Garden' })).toHaveAttribute(
      'href',
      expect.stringContaining('w2'),
    );
    expect(screen.getByRole('link', { name: 'Book Club' })).toBeInTheDocument();
    const restores = screen.getAllByRole('button', { name: 'Restore' });
    expect(restores).toHaveLength(1);
    await user.click(restores[0]!);
    await waitFor(() => expect(mocks.setArchived).toHaveBeenCalledWith('w2', false));
  });

  it('shows the empty state', () => {
    renderIn(<ArchivedSection {...props} workspaces={[]} />);
    expect(screen.getByRole('button', { name: /Archived \(0\)/ })).toBeInTheDocument();
    expect(screen.getByText(ARCHIVED_EMPTY)).toBeInTheDocument();
  });

  it('shows the loading state', () => {
    renderIn(<ArchivedSection {...props} workspaces={[]} loading />);
    expect(screen.getByRole('status', { name: 'Loading archived workspaces' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Archived \(…\)/ })).toBeInTheDocument();
    expect(screen.queryByText(ARCHIVED_EMPTY)).toBeNull();
  });

  it('shows the error state with Try again', async () => {
    const onRetry = vi.fn();
    renderIn(
      <ArchivedSection {...props} workspaces={[]} error={new Error('nope')} onRetry={onRetry} />,
    );
    expect(screen.getByText(ARCHIVED_LOAD_FAILED)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('collapses and expands', async () => {
    renderIn(<ArchivedSection {...props} workspaces={[archived]} />);
    const header = screen.getByRole('button', { name: /Archived \(1\)/ });
    expect(header).toHaveAttribute('aria-expanded', 'true');
    await user.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'Old Garden' })).toBeNull();
    await user.click(header);
    expect(screen.getByRole('link', { name: 'Old Garden' })).toBeInTheDocument();
  });
});
