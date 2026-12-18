import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatViewingNow, resolveViewers } from './formatPresence';
import { PresenceAvatars } from './PresenceAvatars';
import type { BoardPresence } from '../../data/presence';

vi.mock('../../auth/auth-context', () => ({
  useAuth: vi.fn(() => ({
    user: { uid: 'u1', displayName: 'Avery' },
  })),
}));

const mockLookup = vi.fn((_uid: string): unknown => undefined);
vi.mock('../../data/members-store', () => ({
  useUserLookup: () => mockLookup,
}));

const mockUseBoardPresence = vi.fn();
const mockUseDocPresence = vi.fn();
vi.mock('../../data/presence', () => ({
  useBoardPresence: (...args: unknown[]) => mockUseBoardPresence(...args),
  useDocPresence: (...args: unknown[]) => mockUseDocPresence(...args),
}));

describe('formatViewingNow helper', () => {
  it('formats empty list gracefully', () => {
    expect(formatViewingNow([])).toBe('No active viewers');
  });

  it('formats a single viewer identifying current user', () => {
    const viewers: BoardPresence[] = [
      { uid: 'u1', displayName: 'Avery', photoURL: null, lastActiveAt: null },
    ];
    expect(formatViewingNow(viewers, 'u1')).toBe('Viewing now: Avery (You)');
  });

  it('formats multiple viewers with current user', () => {
    const viewers: BoardPresence[] = [
      { uid: 'u1', displayName: 'Avery', photoURL: null, lastActiveAt: null },
      { uid: 'u2', displayName: 'Alice', photoURL: null, lastActiveAt: null },
      { uid: 'u3', displayName: null, photoURL: null, lastActiveAt: null },
    ];
    expect(formatViewingNow(viewers, 'u1')).toBe('Viewing now: Avery (You), Alice, Anonymous');
  });
});

describe('resolveViewers', () => {
  const viewers: BoardPresence[] = [
    {
      uid: 'u2',
      displayName: 'Alice Google',
      photoURL: 'https://example.com/g.png',
      lastActiveAt: null,
    },
    { uid: 'u3', displayName: 'Bo', photoURL: null, lastActiveAt: null },
  ];

  it('uses the name and picture from the members store before the presence values', () => {
    const out = resolveViewers(viewers, (uid) =>
      uid === 'u2'
        ? {
            uid,
            name: 'Ali',
            photoURL: 'https://atrium-workboards.web.app/avatar/u2?v=3',
            email: null,
          }
        : undefined,
    );
    expect(out[0]).toMatchObject({
      displayName: 'Ali',
      photoURL: 'https://atrium-workboards.web.app/avatar/u2?v=3',
    });
    // Not in the members store: the presence values stay.
    expect(out[1]).toEqual(viewers[1]);
  });
});

describe('PresenceAvatars component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLookup.mockReturnValue(undefined);
  });

  it('shows the name chosen in Settings in the tooltip label', () => {
    mockLookup.mockImplementation((uid: string) =>
      uid === 'u2' ? { uid, name: 'Ali', photoURL: null, email: null } : undefined,
    );
    mockUseBoardPresence.mockReturnValue({
      activeViewers: [
        { uid: 'u1', displayName: 'Avery', photoURL: null, lastActiveAt: null },
        { uid: 'u2', displayName: 'Alice Google', photoURL: null, lastActiveAt: null },
      ],
      loading: false,
    });
    render(<PresenceAvatars boardId="b1" />);
    expect(screen.getByTestId('presence-avatars')).toHaveAttribute(
      'aria-label',
      'Viewing now: Avery (You), Ali',
    );
  });

  it('renders null when there are no active viewers', () => {
    mockUseBoardPresence.mockReturnValue({ activeViewers: [], loading: false });
    const { container } = render(<PresenceAvatars boardId="b1" />);
    expect(container.firstChild).toBeNull();
  });

  it('renders null when you are the only active viewer (monday fidelity)', () => {
    mockUseBoardPresence.mockReturnValue({
      activeViewers: [{ uid: 'u1', displayName: 'Avery', photoURL: null, lastActiveAt: null }],
      loading: false,
    });
    const { container } = render(<PresenceAvatars boardId="b1" />);
    expect(container.firstChild).toBeNull();
  });

  it('renders active viewer avatars with live indicator and tooltip label', () => {
    mockUseBoardPresence.mockReturnValue({
      activeViewers: [
        { uid: 'u1', displayName: 'Avery', photoURL: null, lastActiveAt: null },
        {
          uid: 'u2',
          displayName: 'Alice',
          photoURL: 'https://example.com/alice.png',
          lastActiveAt: null,
        },
      ],
      loading: false,
    });

    render(<PresenceAvatars boardId="b1" />);

    const container = screen.getByTestId('presence-avatars');
    expect(container).toBeInTheDocument();
    expect(container).toHaveAttribute('aria-label', 'Viewing now: Avery (You), Alice');
  });

  it('never announces the user in a read-only (archived) workspace', () => {
    mockUseBoardPresence.mockReturnValue({ activeViewers: [], loading: false });
    mockUseDocPresence.mockReturnValue({ activeViewers: [], loading: false });
    render(<PresenceAvatars boardId="b1" readOnly />);
    expect(mockUseBoardPresence).toHaveBeenCalledWith('b1', expect.anything(), false);
    render(<PresenceAvatars docId="d1" readOnly />);
    expect(mockUseDocPresence).toHaveBeenCalledWith('d1', expect.anything(), false);
  });

  it('shows the viewers of a doc, listening to the doc and not to a board', () => {
    mockUseBoardPresence.mockReturnValue({ activeViewers: [], loading: false });
    mockUseDocPresence.mockReturnValue({
      activeViewers: [
        { uid: 'u1', displayName: 'Avery', photoURL: null, lastActiveAt: null },
        { uid: 'u2', displayName: 'Jordan', photoURL: null, lastActiveAt: null },
      ],
      loading: false,
    });

    render(<PresenceAvatars docId="d1" />);

    expect(mockUseDocPresence).toHaveBeenCalledWith('d1', expect.anything(), true);
    expect(mockUseBoardPresence).toHaveBeenCalledWith(undefined, expect.anything(), true);
    expect(screen.getByTestId('presence-avatars')).toHaveAttribute(
      'aria-label',
      'Here now: Avery (You), Jordan',
    );
  });
});
