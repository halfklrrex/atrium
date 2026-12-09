import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FriendDoc, FriendRequestDoc, SentFriendRequestDoc } from '../../data/model';
import { FriendsCard, REQUEST_SENT_MESSAGE } from './FriendsCard';

const mocks = vi.hoisted(() => ({
  friends: { data: [] as unknown[], loading: false, error: null as Error | null },
  requests: {
    data: { incoming: [] as unknown[], sent: [] as unknown[] },
    loading: false,
    error: null as Error | null,
  },
  send: vi.fn(),
  respond: vi.fn(),
  cancel: vi.fn(),
  remove: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock('../../auth/auth-context', () => ({ useAuth: () => ({ user: { uid: 'me' } }) }));
vi.mock('../../data/friends', () => ({
  useFriends: () => mocks.friends,
  useFriendRequests: () => mocks.requests,
}));
vi.mock('../../lib/callables', () => ({
  describeCallableError: (e: { message?: string } | null, fallback: string) =>
    e?.message ?? fallback,
  friendCalls: {
    send: (...a: unknown[]) => mocks.send(...a),
    respond: (...a: unknown[]) => mocks.respond(...a),
    cancel: (...a: unknown[]) => mocks.cancel(...a),
    remove: (...a: unknown[]) => mocks.remove(...a),
  },
}));
vi.mock('../../components/toast-store', () => ({ showToast: mocks.showToast }));

const KEY = 'f'.repeat(64);
const at = (ms: number) => ({ toMillis: () => ms });
const DAY = 24 * 60 * 60 * 1000;

const incoming = {
  id: 'sam_me',
  fromUid: 'sam',
  toUid: 'me',
  fromName: 'Sam Morgan',
  fromPhotoURL: null,
  outboxKey: KEY,
  status: 'pending',
  createdAt: at(Date.now()),
  expiresAt: at(Date.now() + 14 * DAY),
} as unknown as FriendRequestDoc;
const outgoing = {
  id: KEY,
  toEmail: 'jules@example.com',
  status: 'pending',
  createdAt: at(Date.now()),
  expiresAt: at(Date.now() + 12 * DAY - 1000),
} as unknown as SentFriendRequestDoc;
const riley = {
  id: 'riley',
  displayName: 'Riley Park',
  photoURL: null,
  email: 'riley@example.com',
  since: at(0),
} as unknown as FriendDoc;

describe('FriendsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.friends = { data: [], loading: false, error: null };
    mocks.requests = { data: { incoming: [], sent: [] }, loading: false, error: null };
    mocks.send.mockResolvedValue({ ok: true });
    mocks.respond.mockResolvedValue({ status: 'accepted' });
    mocks.cancel.mockResolvedValue({ ok: true });
    mocks.remove.mockResolvedValue({ ok: true });
  });

  it('shows the empty state with the sharing line', () => {
    render(<FriendsCard />);
    expect(screen.getByText('No friends yet')).toBeVisible();
    expect(
      screen.getByText("They'll see your name, picture and email if they accept."),
    ).toBeVisible();
  });

  it('shows a loading skeleton instead of the lists', () => {
    mocks.friends.loading = true;
    render(<FriendsCard />);
    expect(screen.getByLabelText('Loading friends')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('No friends yet')).toBeNull();
  });

  it('shows an error when the lists cannot load', () => {
    mocks.requests.error = new Error('denied');
    render(<FriendsCard />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load your friends.');
  });

  it('keeps Send request off until the email is valid, then always shows the same neutral text', async () => {
    render(<FriendsCard />);
    const send = screen.getByRole('button', { name: 'Send request' });
    expect(send).toHaveAttribute('aria-disabled', 'true');
    await userEvent.type(screen.getByLabelText("Friend's email"), 'Nobody@Example.com');
    expect(send).toHaveAttribute('aria-disabled', 'false');
    await userEvent.click(send);
    expect(mocks.send).toHaveBeenCalledWith({ email: 'nobody@example.com' });
    expect(await screen.findByRole('status')).toHaveTextContent(REQUEST_SENT_MESSAGE);
    expect(screen.getByLabelText("Friend's email")).toHaveValue('');
  });

  it('shows a limit refusal from the server and no confirmation', async () => {
    mocks.send.mockRejectedValue(new Error('You can send 10 friend requests an hour.'));
    render(<FriendsCard />);
    await userEvent.type(screen.getByLabelText("Friend's email"), 'a@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('10 friend requests an hour');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('lists incoming requests with Accept and Decline', async () => {
    mocks.requests.data.incoming = [incoming];
    render(<FriendsCard />);
    const section = screen.getByRole('region', { name: 'Requests' });
    expect(within(section).getByText('Sam Morgan')).toBeVisible();
    expect(within(section).getByText('Requests (1)')).toBeVisible();
    await userEvent.click(within(section).getByRole('button', { name: 'Accept Sam Morgan' }));
    expect(mocks.respond).toHaveBeenCalledWith({ requestId: 'sam_me', accept: true });
    await userEvent.click(within(section).getByRole('button', { name: 'Decline Sam Morgan' }));
    expect(mocks.respond).toHaveBeenCalledWith({ requestId: 'sam_me', accept: false });
  });

  it('reports a failed answer', async () => {
    mocks.requests.data.incoming = [incoming];
    mocks.respond.mockRejectedValue(new Error('This request has expired.'));
    render(<FriendsCard />);
    await userEvent.click(screen.getByRole('button', { name: 'Accept Sam Morgan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This request has expired.');
  });

  it('lists sent requests as pending with the days left, and cancels one', async () => {
    mocks.requests.data.sent = [outgoing];
    render(<FriendsCard />);
    const section = screen.getByRole('region', { name: 'Sent' });
    expect(within(section).getByText('jules@example.com')).toBeVisible();
    expect(within(section).getByText('Pending, expires in 12 days')).toBeVisible();
    await userEvent.click(
      within(section).getByRole('button', { name: 'Cancel request to jules@example.com' }),
    );
    expect(mocks.cancel).toHaveBeenCalledWith({ key: KEY });
  });

  it('lists friends and asks before removing one', async () => {
    mocks.friends.data = [riley];
    render(<FriendsCard />);
    const section = screen.getByRole('region', { name: 'Your friends' });
    expect(within(section).getByText('riley@example.com')).toBeVisible();
    await userEvent.click(within(section).getByRole('button', { name: 'Remove Riley Park' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Remove Riley Park?')).toBeVisible();
    expect(mocks.remove).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(mocks.remove).toHaveBeenCalledWith({ friendUid: 'riley' });
  });

  it('does not remove anyone when the confirmation is canceled', async () => {
    mocks.friends.data = [riley];
    render(<FriendsCard />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove Riley Park' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
