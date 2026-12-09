import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthContextValue } from '../../auth/auth-context';
import { UserMenu } from './UserMenu';

vi.mock('../../auth/useIsSiteAdmin', () => ({ useIsSiteAdmin: () => false }));
vi.mock('../../data/inbox', () => ({ useInboxUnreadCount: () => ({ count: 0, loading: false }) }));
vi.mock('../../data/my-identity', () => ({
  useMyIdentity: () => ({
    name: 'Ave',
    photoURL: 'https://atrium-workboards.web.app/avatar/u1?v=2',
  }),
}));

const auth = {
  status: 'ready',
  user: { uid: 'u1', displayName: 'Avery Quinn', email: 'avery@example.com', photoURL: null },
  signOut: vi.fn(),
} as unknown as AuthContextValue;

describe('UserMenu identity', () => {
  it('shows the name and picture set in Atrium, not the Google ones', () => {
    render(
      <AuthContext.Provider value={auth}>
        <MemoryRouter>
          <UserMenu />
        </MemoryRouter>
      </AuthContext.Provider>,
    );
    expect(screen.getByRole('button', { name: 'Account menu for Ave' })).toBeVisible();
    expect(screen.getByRole('img', { name: 'Ave' })).toHaveAttribute(
      'src',
      'https://atrium-workboards.web.app/avatar/u1?v=2',
    );
  });
});
