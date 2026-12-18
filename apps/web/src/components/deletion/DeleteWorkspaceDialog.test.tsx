import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteWorkspaceDialog } from './DeleteWorkspaceDialog';

const mocks = vi.hoisted(() => ({
  deleteWorkspace: vi.fn(),
  retryBootstrap: vi.fn(),
  showToast: vi.fn(),
  workspaces: [{ id: 'w1' }, { id: 'w2' }] as Array<{ id: string }>,
}));

vi.mock('../../lib/callables', () => ({
  deletionCalls: { deleteWorkspace: mocks.deleteWorkspace },
}));
vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../auth/auth-context', () => ({
  useAuth: () => ({ user: { uid: 'u1' }, retryBootstrap: mocks.retryBootstrap }),
}));
vi.mock('../toast-store', () => ({ showToast: mocks.showToast }));
vi.mock('../../data', () => ({
  useWorkspace: () => ({
    data: { name: 'Home base', memberIds: ['u1', 'u2', 'u3'] },
    loading: false,
    error: null,
  }),
  useBoards: () => ({ data: [{ id: 'b1' }, { id: 'b2' }], loading: false, error: null }),
  useWorkspaces: () => ({ data: mocks.workspaces, loading: false, error: null }),
}));

const user = userEvent.setup();
const onClose = vi.fn();

function open() {
  render(
    <MemoryRouter initialEntries={['/w/home-base-w1']}>
      <Routes>
        <Route path="/workspaces" element={<p>workspaces page</p>} />
        <Route path="*" element={<DeleteWorkspaceDialog workspaceId="w1" onClose={onClose} />} />
      </Routes>
    </MemoryRouter>,
  );
}
const fail = (code: string, reason?: string, extra: Record<string, unknown> = {}, message = 'x') =>
  Object.assign(new Error(message), {
    code: `functions/${code}`,
    details: reason ? { reason, ...extra } : undefined,
  });
const remove = () => screen.getByRole('button', { name: 'Delete workspace' });
// Vibe buttons use aria-disabled, not the disabled attribute.
const off = (el: HTMLElement) => el.getAttribute('aria-disabled') === 'true';
const typeName = (text: string) =>
  user.type(screen.getByLabelText(/Type the workspace name/), text);
// Vibe's Loader has role="alert" too, so look for an alert that carries text.
const alertText = () =>
  screen.queryAllByRole('alert').find((e) => e.textContent)?.textContent ?? '';

beforeEach(() => {
  mocks.deleteWorkspace.mockReset().mockResolvedValue(undefined);
  mocks.retryBootstrap.mockReset();
  mocks.showToast.mockReset();
  mocks.workspaces = [{ id: 'w1' }, { id: 'w2' }];
  onClose.mockReset();
});

describe('DeleteWorkspaceDialog', () => {
  it('states what is deleted and needs the typed name (trimmed, case-insensitive)', async () => {
    open();
    expect(screen.getByText('Delete Home base?')).toBeInTheDocument();
    expect(
      screen.getByText(/Its 2 boards, dashboards and files are deleted for all 3 members/),
    ).toBeInTheDocument();
    expect(off(remove())).toBe(true);
    await typeName('home');
    expect(off(remove())).toBe(true);
    await typeName(' BASE ');
    expect(off(remove())).toBe(false);
  });

  it('calls deleteWorkspace, toasts, closes and goes to /workspaces', async () => {
    open();
    await typeName('Home base');
    await user.click(remove());
    await waitFor(() => expect(mocks.deleteWorkspace).toHaveBeenCalledWith('w1', 'Home base'));
    expect(mocks.showToast).toHaveBeenCalledWith('Workspace deleted', { type: 'positive' });
    expect(onClose).toHaveBeenCalled();
    expect(await screen.findByText('workspaces page')).toBeInTheDocument();
    expect(mocks.retryBootstrap).not.toHaveBeenCalled();
  });

  it('re-runs bootstrap when it was the last workspace', async () => {
    mocks.workspaces = [{ id: 'w1' }];
    open();
    await typeName('Home base');
    await user.click(remove());
    await waitFor(() => expect(mocks.retryBootstrap).toHaveBeenCalledTimes(1));
  });

  it('does not re-run bootstrap while an archived workspace is still left', async () => {
    // Only the all-workspaces list is mocked: the dialog must count archived ones too.
    mocks.workspaces = [{ id: 'w1' }, { id: 'w3', archivedAt: {} } as { id: string }];
    open();
    await typeName('Home base');
    await user.click(remove());
    await waitFor(() => expect(mocks.deleteWorkspace).toHaveBeenCalled());
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mocks.retryBootstrap).not.toHaveBeenCalled();
  });

  it('does not close on Escape while the call runs', async () => {
    mocks.deleteWorkspace.mockReturnValue(new Promise(() => {}));
    open();
    await typeName('Home base');
    await user.click(remove());
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape when idle', async () => {
    open();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it.each([
    ['unavailable (kill switch)', fail('unavailable', 'kill-switch'), /not available yet/],
    ['not-owner', fail('permission-denied', 'not-owner'), /Only the owner/],
    ['not-found', fail('not-found'), /not found/],
    ['confirm-mismatch', fail('invalid-argument', 'confirm-mismatch'), /name does not match/],
    ['account-not-approved', fail('permission-denied', 'account-not-approved'), /can't do this/],
    ['account-deleting', fail('permission-denied', 'account-deleting'), /already being deleted/],
    [
      'too-many-requests',
      fail('resource-exhausted', 'too-many-requests', { retryAfter: 4 }),
      /Wait 4 seconds/,
    ],
    ['an unknown error', fail('internal'), /Could not delete the workspace/],
  ])('shows a message for %s and stays open', async (_name, error, text) => {
    mocks.deleteWorkspace.mockRejectedValue(error);
    open();
    await typeName('Home base');
    await user.click(remove());
    await waitFor(() => expect(alertText()).toMatch(text));
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.showToast).not.toHaveBeenCalled();
    await waitFor(() => expect(off(remove())).toBe(false));
  });
});
