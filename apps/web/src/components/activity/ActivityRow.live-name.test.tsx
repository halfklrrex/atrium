import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeActivity } from '../../test/activity';
import { makeMember, resetMembersStore, seedMembers } from '../../test/members';
import { ActivityRow } from './ActivityRow';

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../data/members-source', () => ({ subscribeToMembers: () => () => undefined }));
vi.mock('../../auth/auth-context', () => ({
  useAuth: () => ({ user: { uid: 'u9', displayName: 'Sam Rivera' } }),
}));

const event = () => makeActivity('a1', { kind: 'item_created', actorId: 'u1' });

describe('ActivityRow actor names resolve live', () => {
  afterEach(() => resetMembersStore());

  it('uses the current member name in the row sentence', () => {
    seedMembers([makeMember('u1', 'Avery Stone')]);
    render(
      <ul>
        <ActivityRow event={event()} columns={[]} />
      </ul>,
    );
    expect(screen.getByRole('listitem')).toHaveAccessibleName(
      'Avery Stone created "Ship the pipeline"',
    );
  });

  it('keeps the stored name when the actor is not a member any more', () => {
    seedMembers([makeMember('u3', 'Jamie Rowe')]);
    render(
      <ul>
        <ActivityRow event={event()} columns={[]} />
      </ul>,
    );
    expect(screen.getByRole('listitem').getAttribute('aria-label')).toContain('Avery Quinn');
  });
});
