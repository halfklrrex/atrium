import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateReplyDoc } from '../../data/model';
import { makeMember, resetMembersStore, seedMembers } from '../../test/members';
import { UpdateReplies } from './UpdateReplies';

let mockReplies: UpdateReplyDoc[] = [];

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../data/members-source', () => ({ subscribeToMembers: () => () => undefined }));
vi.mock('../../auth/auth-context', () => ({
  useAuth: () => ({ user: { uid: 'u1', displayName: 'Avery Quinn' } }),
}));
vi.mock('../../data/updates', () => ({
  useUpdateReplies: () => ({ data: mockReplies, loading: false, error: null }),
  createReply: vi.fn(),
  deleteReply: vi.fn(),
  toggleLikeReply: vi.fn(),
}));

const stamp = { seconds: 1700000000, nanoseconds: 0, toDate: () => new Date(), toMillis: () => 1 };
const makeReply = (over: Partial<UpdateReplyDoc>): UpdateReplyDoc =>
  ({
    id: 'r1',
    authorId: 'u2',
    authorName: 'Jordan Lee',
    content: 'reply text',
    likes: [],
    createdAt: stamp,
    ...over,
  }) as UpdateReplyDoc;

describe('UpdateReplies author names resolve live', () => {
  beforeEach(() => {
    mockReplies = [makeReply({})];
  });
  afterEach(() => resetMembersStore());

  it('shows the current member name, not the stored copy', () => {
    seedMembers([makeMember('u2', 'Jordan Rivera')]);
    render(<UpdateReplies boardId="b1" itemId="i1" updateId="up" />);
    expect(screen.getByText('Jordan Rivera')).toBeInTheDocument();
    expect(screen.queryByText('Jordan Lee')).not.toBeInTheDocument();
  });

  it('falls back to the stored name when the author is not a member any more', () => {
    seedMembers([makeMember('u3', 'Sam Rivera')]);
    render(<UpdateReplies boardId="b1" itemId="i1" updateId="up" />);
    expect(screen.getByText('Jordan Lee')).toBeInTheDocument();
  });
});
