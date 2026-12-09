import type { AccountListItem } from '@atrium/shared';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountsTab } from './AccountsTab';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  setStatus: vi.fn(),
  update: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../auth/auth-context', () => ({ useAuth: () => ({ user: { uid: 'admin1' } }) }));
vi.mock('../../lib/callables', () => ({
  accountAdminCalls: { list: mocks.list, setStatus: mocks.setStatus },
  identityCalls: { update: (...args: unknown[]) => mocks.update(...args) },
  describeCallableError: (e: unknown, fallback: string) =>
    (e as { message?: string } | null)?.message ?? fallback,
}));
vi.mock('../../components/toast-store', () => ({ showToast: mocks.showToast }));

const row = (uid: string, over: Partial<AccountListItem> = {}): AccountListItem => ({
  uid,
  displayName: uid,
  email: `${uid}@example.com`,
  photoURL: null,
  status: 'approved',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastSignInAt: '2026-02-01T00:00:00.000Z',
  ...over,
});

const AI = row('ai1', { displayName: 'AI Agent Use', email: 'ai@example.com', isAi: true });

describe('AccountsTab: the AI account identity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue({ accounts: [row('avery'), AI], nextPageToken: null });
    mocks.update.mockResolvedValue({
      displayNameOverride: 'Ada',
      photoVersion: null,
      photoURL: null,
    });
  });

  it('offers "Edit profile" on the AI account only', async () => {
    render(<AccountsTab />);
    await screen.findByText('AI Agent Use');
    expect(screen.getAllByRole('button', { name: /^Edit name and picture of/ })).toHaveLength(1);
    expect(
      screen.getByRole('button', { name: 'Edit name and picture of AI Agent Use' }),
    ).toBeVisible();
  });

  it('renames the AI account through the callable with its uid and updates the row', async () => {
    const user = userEvent.setup();
    render(<AccountsTab />);
    await user.click(
      await screen.findByRole('button', { name: 'Edit name and picture of AI Agent Use' }),
    );
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByLabelText('Display name');
    expect(field).toHaveValue('AI Agent Use');
    await user.clear(field);
    await user.type(field, 'Ada');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(mocks.update).toHaveBeenCalledWith({ displayName: 'Ada', targetUid: 'ai1' });
    expect(await screen.findAllByText('Ada')).not.toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Edit name and picture of Ada' })).toBeVisible();
  });

  it('removes the picture with the AI uid', async () => {
    mocks.update.mockResolvedValue({
      displayNameOverride: null,
      photoVersion: null,
      photoURL: null,
    });
    const user = userEvent.setup();
    render(<AccountsTab />);
    await user.click(
      await screen.findByRole('button', { name: 'Edit name and picture of AI Agent Use' }),
    );
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove picture' }));
    expect(mocks.update).toHaveBeenCalledWith({ picture: null, targetUid: 'ai1' });
  });

  it('shows a refusal from the server in the dialog', async () => {
    mocks.update.mockRejectedValue({
      code: 'functions/permission-denied',
      message: 'A site admin can change only the AI account here.',
    });
    const user = userEvent.setup();
    render(<AccountsTab />);
    await user.click(
      await screen.findByRole('button', { name: 'Edit name and picture of AI Agent Use' }),
    );
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Display name'), 'x');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('only the AI account');
  });

  it('after a reset, takes the Google name from a fresh list', async () => {
    mocks.update.mockResolvedValue({
      displayNameOverride: null,
      photoVersion: null,
      photoURL: null,
    });
    const user = userEvent.setup();
    render(<AccountsTab />);
    await user.click(
      await screen.findByRole('button', { name: 'Edit name and picture of AI Agent Use' }),
    );
    const dialog = await screen.findByRole('dialog');
    mocks.list.mockResolvedValue({
      accounts: [row('avery'), { ...AI, displayName: 'Google AI Name' }],
      nextPageToken: null,
    });
    await user.click(within(dialog).getByRole('button', { name: 'Reset to Google name' }));
    expect(mocks.update).toHaveBeenCalledWith({ displayName: null, targetUid: 'ai1' });
    expect(await screen.findAllByText('Google AI Name')).not.toHaveLength(0);
  });
});
