import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarFeedDialog } from './CalendarFeedDialog';

const board = (id: string, name: string) => ({
  id,
  name,
  workspaceId: 'w1',
  columns: [{ id: 'due', type: 'date', title: 'Due date' }],
});

const mocks = vi.hoisted(() => ({
  boards: [] as unknown[],
  loading: false,
  manage: vi.fn(),
}));

vi.mock('../../auth/auth-context', () => ({ useAuth: () => ({ user: { uid: 'u1' } }) }));
vi.mock('../../data', () => ({
  useActiveWorkspaces: () => ({ data: [{ id: 'w1', name: 'Home' }], loading: false, error: null }),
  useBoards: () => ({ data: mocks.boards, loading: mocks.loading, error: null }),
  useBoardsByIds: () => ({ boards: {}, loading: false }),
}));
vi.mock('../../lib/callables', () => ({ calendarFeedCalls: { manage: mocks.manage } }));

beforeEach(() => {
  mocks.boards = [board('b0', 'Alpha'), board('b1', 'Kitchen renovation')];
  mocks.loading = false;
  mocks.manage.mockReset();
});

const preset = { boardId: 'b1', workspaceId: 'w1' };
const disabled = (el: HTMLElement) => el.getAttribute('aria-disabled') === 'true';

describe('CalendarFeedDialog with a preset board', () => {
  it('selects the preset board even when it is not first', () => {
    render(<CalendarFeedDialog mode="create" preset={preset} onClose={() => undefined} />);
    expect(screen.getByLabelText('Board', { exact: true })).toHaveValue('b1');
    expect(screen.getByLabelText('Name')).toHaveValue('Kitchen renovation');
  });

  it('does not pick another board while the list loads', () => {
    mocks.loading = true;
    mocks.boards = [];
    render(<CalendarFeedDialog mode="create" preset={preset} onClose={() => undefined} />);
    expect(screen.queryByLabelText('Board', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText('This workspace has no boards yet.')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(disabled(screen.getByRole('button', { name: 'Create feed' }))).toBe(true);
  });

  it('shows an error, not another board, when the preset board is not in the list', async () => {
    const user = userEvent.setup();
    mocks.boards = [board('b0', 'Alpha')];
    render(<CalendarFeedDialog mode="create" preset={preset} onClose={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent("You can't open that board.");
    expect(screen.getByRole('option', { name: 'Pick a board' })).toBeInTheDocument();
    expect(disabled(screen.getByRole('button', { name: 'Create feed' }))).toBe(true);
    // Picking a board by hand clears it.
    await user.selectOptions(screen.getByLabelText('Board', { exact: true }), 'b0');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(disabled(screen.getByRole('button', { name: 'Create feed' }))).toBe(false);
  });

  it('says a workspace has no boards only once the list has loaded', async () => {
    const user = userEvent.setup();
    mocks.boards = [];
    mocks.loading = true;
    const { rerender } = render(<CalendarFeedDialog mode="create" onClose={() => undefined} />);
    await user.click(screen.getByRole('radio', { name: 'One board' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.queryByText('This workspace has no boards yet.')).not.toBeInTheDocument();
    mocks.loading = false;
    rerender(<CalendarFeedDialog mode="create" onClose={() => undefined} />);
    expect(dialog.getByText('This workspace has no boards yet.')).toBeInTheDocument();
  });
});
