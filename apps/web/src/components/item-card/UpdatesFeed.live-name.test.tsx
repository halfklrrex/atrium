import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ItemUpdateDoc } from '../../data/model';
import { makeMember, resetMembersStore, seedMembers } from '../../test/members';
import { UpdatesFeed } from './UpdatesFeed';

let mockUpdates: ItemUpdateDoc[] = [];

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../data/members-source', () => ({ subscribeToMembers: () => () => undefined }));
vi.mock('../../auth/auth-context', () => ({
  useAuth: () => ({ user: { uid: 'u1', displayName: 'Avery Quinn' } }),
}));
vi.mock('../../data/updates', () => ({
  useItemUpdates: () => ({ data: mockUpdates, loading: false, error: null }),
  useUpdateReplies: () => ({ data: [], loading: false, error: null }),
  createUpdate: vi.fn(),
  toggleLikeUpdate: vi.fn(),
  deleteUpdate: vi.fn(),
}));

const stamp = { seconds: 1700000000, nanoseconds: 0, toDate: () => new Date(), toMillis: () => 1 };
const update = (): ItemUpdateDoc =>
  ({
    id: 'up',
    itemId: 'i1',
    authorId: 'u2',
    authorName: 'Jordan Lee',
    content: 'text',
    likes: [],
    repliesCount: 0,
    createdAt: stamp,
    updatedAt: stamp,
  }) as ItemUpdateDoc;

describe('UpdatesFeed author names resolve live', () => {
  afterEach(() => resetMembersStore());

  it('shows the current member name, not the stored copy', () => {
    mockUpdates = [update()];
    seedMembers([makeMember('u2', 'Jordan Rivera')]);
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    expect(screen.getByText('Jordan Rivera')).toBeInTheDocument();
    expect(screen.getByLabelText('Profile of Jordan Rivera')).toBeInTheDocument();
    expect(screen.queryByText('Jordan Lee')).not.toBeInTheDocument();
  });

  it('falls back to the stored name when the author is not a member any more', () => {
    mockUpdates = [update()];
    seedMembers([makeMember('u3', 'Sam Rivera')]);
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    expect(screen.getByText('Jordan Lee')).toBeInTheDocument();
  });
});
