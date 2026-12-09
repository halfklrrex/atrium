import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePostUpdate } from './use-post-update';

const mocks = vi.hoisted(() => ({ createUpdate: vi.fn() }));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../auth/auth-context', () => ({
  useAuth: () => ({
    user: {
      uid: 'u1',
      displayName: 'Avery Quinn',
      email: 'avery@example.com',
      photoURL: 'https://example.com/google.png',
    },
  }),
}));
vi.mock('../../data/user-settings', () => ({
  useMyUserDoc: () => ({ data: { displayNameOverride: 'Ave', photoVersion: 2 }, loading: false }),
}));
vi.mock('../../data/updates', () => ({ createUpdate: mocks.createUpdate }));

describe('usePostUpdate identity', () => {
  beforeEach(() => mocks.createUpdate.mockReset());

  it('writes the name and picture chosen in Settings, not the Google ones', async () => {
    const { result } = renderHook(() => usePostUpdate('b1', 'i1'));
    await act(async () => {
      await result.current({ content: 'hi', contentDoc: null, mentions: [] } as never);
    });
    expect(mocks.createUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: 'u1',
        authorName: 'Ave',
        authorPhotoUrl: 'https://atrium-workboards.web.app/avatar/u1?v=2',
      }),
    );
  });
});
