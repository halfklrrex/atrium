import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IdentityCard } from './IdentityCard';

const mocks = vi.hoisted(() => ({
  identity: {
    name: 'Ave',
    photoURL: 'https://atrium-workboards.web.app/avatar/u1?v=2' as string | null,
    email: 'avery@example.com',
    googleName: 'Avery Quinn',
    hasNameOverride: true,
    hasPictureOverride: true,
  },
}));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../lib/callables', () => ({
  identityCalls: { update: vi.fn() },
  describeCallableError: (_e: unknown, fallback: string) => fallback,
}));
vi.mock('../../auth/auth-context', () => ({ useAuth: () => ({ user: { uid: 'u1' } }) }));
vi.mock('../../data/my-identity', () => ({ useMyIdentity: () => mocks.identity }));

describe('IdentityCard', () => {
  beforeEach(() => {
    mocks.identity = {
      name: 'Ave',
      photoURL: 'https://atrium-workboards.web.app/avatar/u1?v=2',
      email: 'avery@example.com',
      googleName: 'Avery Quinn',
      hasNameOverride: true,
      hasPictureOverride: true,
    };
  });

  it('shows your own name and picture, labelled as your profile', () => {
    render(<IdentityCard />);
    expect(screen.getByRole('region', { name: 'Your profile' })).toBeVisible();
    expect(screen.getByLabelText('Display name')).toHaveValue('Ave');
    expect(screen.getByRole('img', { name: 'Ave' })).toHaveAttribute(
      'src',
      'https://atrium-workboards.web.app/avatar/u1?v=2',
    );
    expect(screen.getByText('avery@example.com')).toBeVisible();
  });

  it('enables Reset and Remove only when something was set', () => {
    mocks.identity = { ...mocks.identity, hasNameOverride: false, hasPictureOverride: false };
    render(<IdentityCard />);
    expect(screen.getByRole('button', { name: 'Reset to Google name' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Remove picture' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
