import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { makeWorkspace, ts } from '../../test/fixtures';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../auth/auth-context', () => ({ useAuth: () => ({ user: { uid: 'u1' } }) }));
vi.mock('../../data', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  useRecents: () => ({ data: [], loading: false, error: null }),
}));

const live = makeWorkspace({ id: 'w1', name: 'Family Trips' });
const shelved = makeWorkspace({ id: 'w2', name: 'Old Garden', archivedAt: ts() });

const renderSwitcher = (current: typeof live | null) =>
  render(
    <MemoryRouter>
      <WorkspaceSwitcher current={current} workspaces={[live]} />
    </MemoryRouter>,
  );

describe('WorkspaceSwitcher archived tag', () => {
  it('tags the current workspace when it is archived', () => {
    renderSwitcher(shelved);
    expect(screen.getByRole('button', { name: /Old Garden/ })).toHaveTextContent('Archived');
  });

  it('shows no tag for an active workspace', () => {
    renderSwitcher(live);
    expect(screen.getByRole('button', { name: /Family Trips/ })).not.toHaveTextContent('Archived');
  });

  it('shows no tag when there is no current workspace', () => {
    renderSwitcher(null);
    expect(screen.queryByText('Archived')).toBeNull();
  });
});
