import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '../../auth/auth-context';
import type { NotificationDoc } from '../../data/model';
import { ts } from '../../test/fixtures';
import { makeMember, resetMembersStore, seedMembers } from '../../test/members';
import { NotificationsPanel } from './NotificationsPanel';
import { useUiStore } from './ui-store';

let mockList: NotificationDoc[] = [];

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../data/members-source', () => ({ subscribeToMembers: () => () => undefined }));
vi.mock('../../data/notifications', () => ({
  useNotifications: () => ({
    data: mockList,
    loading: false,
    error: null,
    hasMore: false,
    loadMore: vi.fn(),
  }),
  useUnreadNotifications: () => ({ count: 1, ids: ['n1'], loading: false }),
  notificationWrites: {
    markRead: vi.fn(),
    markUnread: vi.fn(),
    markAllRead: vi.fn(),
    remove: vi.fn(),
  },
}));

const auth = {
  status: 'ready',
  user: { uid: 'u1', displayName: 'Avery Quinn', email: 'avery@example.com', photoURL: null },
} as unknown as AuthContextValue;

const note = (): NotificationDoc => ({
  id: 'n1',
  kind: 'mention',
  actorId: 'u2',
  actorName: 'Jordan Lee',
  actorPhotoURL: null,
  workspaceId: 'w1',
  boardId: 'b1',
  boardName: 'Roadmap',
  itemId: 'i1',
  itemName: 'Ship the pipeline',
  updateId: 'up1',
  replyId: null,
  columnId: null,
  snippet: 'Can you take a look?',
  createdAt: ts(Date.now() - 5 * 60_000),
  readAt: null,
});

function renderPanel() {
  render(
    <MemoryRouter>
      <AuthContext.Provider value={auth}>
        <NotificationsPanel />
      </AuthContext.Provider>
    </MemoryRouter>,
  );
  act(() => useUiStore.getState().setNotificationsOpen(true));
}

describe('NotificationsPanel actor names resolve live', () => {
  beforeEach(() => {
    mockList = [note()];
  });
  afterEach(() => {
    resetMembersStore();
    act(() => useUiStore.getState().setNotificationsOpen(false));
  });

  it('shows the current member name, not the stored copy', () => {
    seedMembers([makeMember('u2', 'Jordan Rivera')]);
    renderPanel();
    expect(screen.getByText('Jordan Rivera')).toBeInTheDocument();
    expect(screen.queryByText('Jordan Lee')).not.toBeInTheDocument();
  });

  it('shows the stored name when the actor is not a member any more', () => {
    seedMembers([makeMember('u3', 'Sam Rivera')]);
    renderPanel();
    expect(screen.getByText('Jordan Lee')).toBeInTheDocument();
  });
});
