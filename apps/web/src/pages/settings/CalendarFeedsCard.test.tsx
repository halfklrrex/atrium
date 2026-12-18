import type * as FeedHelpers from '../../components/calendar-feeds/calendar-feeds';
import type * as Callables from '../../lib/callables';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarFeedDoc } from '../../data';
import { CalendarFeedsCard } from './CalendarFeedsCard';

const URL_ONE = 'https://atrium-workboards.web.app/api/calendar/feed1.secretsecret.ics';
const WEBCAL_ONE = 'webcal://atrium-workboards.web.app/api/calendar/feed1.secretsecret.ics';

const BOARD = {
  id: 'b1',
  name: 'Kitchen renovation',
  workspaceId: 'w1',
  columns: [
    { id: 'due', type: 'date', title: 'Due date' },
    { id: 'tl', type: 'timeline', title: 'Timeline' },
    { id: 'note', type: 'text', title: 'Notes' },
  ],
};
const OTHER_BOARD = {
  id: 'b2',
  name: 'Garden plan',
  workspaceId: 'w1',
  columns: [{ id: 'due', type: 'date', title: 'Due date' }],
};

const mocks = vi.hoisted(() => ({
  feeds: [] as unknown[],
  loading: false,
  error: null as Error | null,
  manage: vi.fn(),
  open: vi.fn(),
}));

vi.mock('../../auth/auth-context', () => ({ useAuth: () => ({ user: { uid: 'u1' } }) }));
vi.mock('../../data', () => ({
  useCalendarFeeds: () => ({ data: mocks.feeds, loading: mocks.loading, error: mocks.error }),
  useBoardsByIds: (ids: readonly string[]) => ({
    boards: Object.fromEntries(
      ids.map((id) => [id, [BOARD, OTHER_BOARD].find((b) => b.id === id) ?? null]),
    ),
    loading: false,
  }),
  useActiveWorkspaces: () => ({ data: [{ id: 'w1', name: 'Home' }], loading: false, error: null }),
  useBoards: () => ({ data: [BOARD, OTHER_BOARD], loading: false, error: null }),
}));
vi.mock('../../lib/callables', async (importOriginal) => ({
  ...(await importOriginal<typeof Callables>()),
  calendarFeedCalls: { manage: mocks.manage },
}));
vi.mock('../../components/calendar-feeds/calendar-feeds', async (importOriginal) => ({
  ...(await importOriginal<typeof FeedHelpers>()),
  openCalendarLink: mocks.open,
}));

const NOW = Date.now();
const at = (ms: number) =>
  ({ toMillis: () => ms, toDate: () => new Date(ms) }) as unknown as CalendarFeedDoc['createdAt'];

function feed(overrides: Partial<CalendarFeedDoc> = {}): CalendarFeedDoc {
  return {
    id: 'f1',
    name: 'My work',
    kind: 'my_work',
    boardId: null,
    workspaceId: null,
    columnIds: null,
    includeDone: false,
    prefix: 'abcdef',
    createdAt: at(NOW - 5 * 86_400_000),
    updatedAt: at(NOW - 5 * 86_400_000),
    lastFetchedAt: at(NOW - 2 * 3_600_000),
    pausedAt: null,
    ...overrides,
  } as CalendarFeedDoc;
}

const failure = (code: string, message: string, details?: Record<string, unknown>) =>
  Object.assign(new Error(message), { code: `functions/${code}`, details });

beforeEach(() => {
  mocks.feeds = [];
  mocks.loading = false;
  mocks.error = null;
  mocks.manage.mockReset();
  mocks.open.mockReset();
});

describe('CalendarFeedsCard list', () => {
  it('shows the empty state with a New feed button', () => {
    render(<CalendarFeedsCard />);
    expect(screen.getByRole('heading', { name: 'Calendar feeds' })).toBeInTheDocument();
    expect(screen.getByText(/No calendar feeds/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New feed' })).toBeEnabled();
  });

  it('lists My work, a board feed, a paused feed and a never-used feed', () => {
    mocks.feeds = [
      feed(),
      feed({
        id: 'f2',
        name: 'Kitchen plan',
        kind: 'board',
        boardId: 'b1',
        columnIds: ['due'],
        lastFetchedAt: at(NOW - 30 * 3_600_000),
      }),
      feed({
        id: 'f3',
        name: 'Garden',
        kind: 'board',
        boardId: 'b2',
        lastFetchedAt: null,
        pausedAt: at(NOW),
      }),
      feed({ id: 'f4', name: 'Fresh', lastFetchedAt: null }),
    ];
    render(<CalendarFeedsCard />);
    expect(
      screen.getByText('Everything assigned to you · Last updated by your calendar 2 hours ago'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Kitchen renovation · Due date · Last updated by your calendar yesterday'),
    ).toBeInTheDocument();
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.getAllByText('Link key abcdef…')).toHaveLength(4);
    expect(screen.getByText('Garden plan · All dates · Not used for 180 days')).toBeInTheDocument();
    expect(screen.getByText('Everything assigned to you · Not used yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resume Garden' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Garden' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Kitchen plan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset Kitchen plan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Kitchen plan' })).toBeInTheDocument();
  });

  it('disables New feed at ten feeds', () => {
    mocks.feeds = Array.from({ length: 10 }, (_, i) => feed({ id: `f${i}`, name: `Feed ${i}` }));
    render(<CalendarFeedsCard />);
    expect(screen.getByRole('button', { name: 'New feed' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    // The reason is reachable without a mouse: a focusable group described by it.
    const group = screen.getByRole('group', { name: 'New feed' });
    expect(group).toHaveAttribute('tabindex', '0');
    expect(group).toHaveAccessibleDescription(
      'You can have up to 10 calendar feeds. Delete one to add another.',
    );
  });

  it('says so when the feeds cannot be loaded', () => {
    mocks.error = new Error('denied');
    render(<CalendarFeedsCard />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load your calendar feeds.');
  });
});

describe('CalendarFeedsCard create', () => {
  it('creates a My work feed and shows the link once, with Copy and the subscribe buttons', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    mocks.manage.mockResolvedValue({ feedId: 'f1', url: URL_ONE, webcalUrl: WEBCAL_ONE });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'New feed' }));
    const dialog = screen.getByRole('dialog', { name: 'New calendar feed' });
    expect(within(dialog).getByLabelText('Name')).toHaveValue('My work');
    await user.click(within(dialog).getByRole('button', { name: 'Create feed' }));
    expect(mocks.manage).toHaveBeenCalledWith({
      action: 'create',
      name: 'My work',
      kind: 'my_work',
      includeDone: false,
    });

    const link = await screen.findByRole('dialog', { name: 'Your feed is ready' });
    expect(within(link).getByRole('alert')).toHaveTextContent(
      "Anyone with this link can see these items. You won't be able to see it again. Reset the feed if it leaks.",
    );
    expect(within(link).getByLabelText('Feed link')).toHaveValue(URL_ONE);
    await user.click(within(link).getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(URL_ONE);
    expect(await within(link).findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(within(link).getByRole('status')).toHaveTextContent('Copied');

    await user.click(within(link).getByRole('button', { name: 'Subscribe on this device' }));
    expect(mocks.open).toHaveBeenLastCalledWith(WEBCAL_ONE);
    await user.click(within(link).getByRole('button', { name: 'Apple Calendar' }));
    expect(mocks.open).toHaveBeenLastCalledWith(WEBCAL_ONE);
    await user.click(within(link).getByRole('button', { name: 'Google Calendar' }));
    expect(mocks.open).toHaveBeenLastCalledWith(
      `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(WEBCAL_ONE)}`,
    );
    await user.click(within(link).getByRole('button', { name: 'Outlook' }));
    expect(mocks.open).toHaveBeenLastCalledWith(
      `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(URL_ONE)}&name=My%20work`,
    );

    await user.click(within(link).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(URL_ONE)).not.toBeInTheDocument();
  });

  it('says so when the link cannot be copied', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    mocks.manage.mockResolvedValue({ feedId: 'f1', url: URL_ONE, webcalUrl: WEBCAL_ONE });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'New feed' }));
    await user.click(screen.getByRole('button', { name: 'Create feed' }));
    const link = await screen.findByRole('dialog', { name: 'Your feed is ready' });
    await user.click(within(link).getByRole('button', { name: 'Copy' }));
    expect(await within(link).findByText(/Could not copy/)).toBeInTheDocument();
  });

  it('ignores the X while the create call is out, then shows the link', async () => {
    const user = userEvent.setup();
    let finish: (value: unknown) => void = () => undefined;
    mocks.manage.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'New feed' }));
    await user.click(screen.getByRole('button', { name: 'Create feed' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('dialog', { name: 'New calendar feed' })).toBeInTheDocument();
    finish({ feedId: 'f1', url: URL_ONE, webcalUrl: WEBCAL_ONE });
    expect(await screen.findByRole('dialog', { name: 'Your feed is ready' })).toBeInTheDocument();
  });

  it('creates a board feed with the chosen date columns and done items', async () => {
    const user = userEvent.setup();
    mocks.manage.mockResolvedValue({ feedId: 'f2', url: URL_ONE, webcalUrl: WEBCAL_ONE });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'New feed' }));
    const dialog = screen.getByRole('dialog', { name: 'New calendar feed' });
    await user.click(within(dialog).getByRole('radio', { name: 'One board' }));
    expect(within(dialog).getByLabelText('Board')).toHaveValue('b1');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Kitchen renovation');
    expect(within(dialog).getByRole('checkbox', { name: 'Due date' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Timeline' })).toBeChecked();
    expect(within(dialog).queryByRole('checkbox', { name: 'Notes' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: 'Include done items' })).not.toBeChecked();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Timeline' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Include done items' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create feed' }));
    expect(mocks.manage).toHaveBeenCalledWith({
      action: 'create',
      name: 'Kitchen renovation',
      kind: 'board',
      boardId: 'b1',
      columnIds: ['due'],
      includeDone: true,
    });
  });

  it('asks for at least one date column', async () => {
    const user = userEvent.setup();
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'New feed' }));
    const dialog = screen.getByRole('dialog', { name: 'New calendar feed' });
    await user.click(within(dialog).getByRole('radio', { name: 'One board' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Due date' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Timeline' }));
    await user.click(within(dialog).getByRole('button', { name: 'Create feed' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Pick at least one date column.');
    expect(mocks.manage).not.toHaveBeenCalled();
  });

  it.each([
    [
      'too many requests',
      failure('resource-exhausted', 'Too many requests.', { retryAfter: 2 }),
      'Too many requests. Wait 2 seconds and try again.',
    ],
    [
      'too many feeds',
      failure('resource-exhausted', 'You can have at most 10 calendar feeds.'),
      'You already have 10 calendar feeds. Delete one first.',
    ],
    [
      'a board that cannot be read',
      failure('not-found', 'Board not found.'),
      "You can't open that board. Pick another one.",
    ],
    [
      'invalid columns',
      failure('invalid-argument', 'Pick date or timeline columns of this board.'),
      'Pick date or timeline columns of this board.',
    ],
    [
      'being offline',
      failure('unavailable', 'offline'),
      'You appear to be offline. Try again in a moment.',
    ],
    [
      'an answer that could not be read',
      Object.assign(new Error('x'), { code: 'calendar-feed/response-invalid' }),
      'Your feed may have been created. Check the list before trying again.',
    ],
    ['an unknown failure', new Error('boom'), 'Could not create the feed. Try again.'],
  ])('shows %s in the dialog and keeps it open', async (_name, error, text) => {
    const user = userEvent.setup();
    mocks.manage.mockRejectedValue(error);
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'New feed' }));
    const dialog = screen.getByRole('dialog', { name: 'New calendar feed' });
    await user.click(within(dialog).getByRole('button', { name: 'Create feed' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(text);
    expect(within(dialog).getByRole('button', { name: 'Create feed' })).toBeEnabled();
  });

  it('shows the not-available state when the kill switch is on, and the card still works', async () => {
    const user = userEvent.setup();
    mocks.feeds = [feed()];
    mocks.manage.mockRejectedValue(
      failure('failed-precondition', 'Calendar feeds are not switched on for this site yet.', {
        reason: 'kill-switch',
      }),
    );
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'New feed' }));
    await user.click(screen.getByRole('button', { name: 'Create feed' }));
    const dialog = await screen.findByRole('dialog', { name: 'Calendar feeds' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Calendar feeds are not available yet.',
    );
    expect(within(dialog).queryByRole('button', { name: 'Create feed' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('status')).toHaveTextContent('Calendar feeds are not available yet.');
    expect(screen.getByRole('button', { name: 'New feed' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByText(/Everything assigned to you/)).toBeInTheDocument();
  });
});

describe('CalendarFeedsCard edit, reset, delete, resume', () => {
  it('edits the name, done items and columns of a board feed', async () => {
    const user = userEvent.setup();
    mocks.feeds = [
      feed({ id: 'f2', name: 'Kitchen plan', kind: 'board', boardId: 'b1', columnIds: ['due'] }),
    ];
    mocks.manage.mockResolvedValue({ feedId: 'f2' });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Edit Kitchen plan' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit calendar feed' });
    expect(within(dialog).queryByRole('radio')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: 'Due date' })).toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Timeline' })).not.toBeChecked();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Timeline' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mocks.manage).toHaveBeenCalledWith({
        action: 'update',
        feedId: 'f2',
        name: 'Kitchen plan',
        includeDone: false,
        columnIds: null,
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('renames a board feed whose saved columns were all deleted, without sending columns', async () => {
    const user = userEvent.setup();
    mocks.feeds = [
      feed({ id: 'f2', name: 'Old name', kind: 'board', boardId: 'b1', columnIds: ['gone'] }),
    ];
    mocks.manage.mockResolvedValue({ feedId: 'f2' });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Edit Old name' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit calendar feed' });
    await user.clear(within(dialog).getByLabelText('Name'));
    await user.type(within(dialog).getByLabelText('Name'), 'New name');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mocks.manage).toHaveBeenCalledWith({
        action: 'update',
        feedId: 'f2',
        name: 'New name',
        includeDone: false,
      }),
    );
  });

  it('blocks an edit that empties the column set, and keeps an explicit full list as it was', async () => {
    const user = userEvent.setup();
    mocks.feeds = [
      feed({ id: 'f2', name: 'Plan', kind: 'board', boardId: 'b1', columnIds: ['due', 'tl'] }),
    ];
    mocks.manage.mockResolvedValue({ feedId: 'f2' });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Edit Plan' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit calendar feed' });
    await user.click(within(dialog).getByRole('checkbox', { name: 'Due date' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Timeline' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Pick at least one date column.');
    expect(mocks.manage).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('checkbox', { name: 'Due date' }));
    await user.click(within(dialog).getByRole('checkbox', { name: 'Timeline' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.manage).toHaveBeenCalledOnce());
    // Changed and changed back: the person edited the set, so it is saved as "all".
    expect(mocks.manage).toHaveBeenCalledWith(expect.objectContaining({ columnIds: null }));
  });

  it('does not rewrite an untouched explicit full column list to null', async () => {
    const user = userEvent.setup();
    mocks.feeds = [
      feed({ id: 'f2', name: 'Plan', kind: 'board', boardId: 'b1', columnIds: ['due', 'tl'] }),
    ];
    mocks.manage.mockResolvedValue({ feedId: 'f2' });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Edit Plan' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Edit calendar feed' })).getByRole('button', {
        name: 'Save',
      }),
    );
    await waitFor(() => expect(mocks.manage).toHaveBeenCalledOnce());
    expect(mocks.manage.mock.calls[0]![0]).not.toHaveProperty('columnIds');
  });

  it('resets after a confirmation and shows the new link once', async () => {
    const user = userEvent.setup();
    mocks.feeds = [feed()];
    mocks.manage.mockResolvedValue({ feedId: 'f1', url: URL_ONE, webcalUrl: WEBCAL_ONE });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Reset My work' }));
    const confirm = screen.getByRole('dialog', { name: 'Reset the link for My work?' });
    expect(
      within(confirm).getByText('The old link stops working. Anyone with it loses access.'),
    ).toBeInTheDocument();
    expect(mocks.manage).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Reset link' }));
    expect(mocks.manage).toHaveBeenCalledWith({ action: 'reset', feedId: 'f1' });
    const link = await screen.findByRole('dialog', { name: 'Your new link' });
    expect(within(link).getByLabelText('Feed link')).toHaveValue(URL_ONE);
  });

  it('deletes after a confirmation', async () => {
    const user = userEvent.setup();
    mocks.feeds = [feed()];
    mocks.manage.mockResolvedValue({ feedId: 'f1', deleted: true });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Delete My work' }));
    const confirm = screen.getByRole('dialog', { name: 'Delete My work?' });
    expect(
      within(confirm).getByText('Calendar apps that use this link stop updating.'),
    ).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
    expect(mocks.manage).toHaveBeenCalledWith({ action: 'delete', feedId: 'f1' });
  });

  it('cancelling a confirmation calls nothing', async () => {
    const user = userEvent.setup();
    mocks.feeds = [feed()];
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Delete My work' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.manage).not.toHaveBeenCalled();
  });

  it('resumes a paused feed after reading what resuming does', async () => {
    const user = userEvent.setup();
    mocks.feeds = [feed({ pausedAt: at(NOW) })];
    mocks.manage.mockResolvedValue({ feedId: 'f1' });
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Resume My work' }));
    const confirm = screen.getByRole('dialog', { name: 'Resume My work?' });
    expect(
      within(confirm).getByText(
        'Resuming turns the old calendar link back on. If you are not sure who has the link, use Reset link instead: it gives you a new one and stops the old one.',
      ),
    ).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Resume' }));
    expect(mocks.manage).toHaveBeenCalledWith({ action: 'update', feedId: 'f1', resume: true });
  });

  it('shows a failed delete on the card and a gone feed in plain words', async () => {
    const user = userEvent.setup();
    mocks.feeds = [feed()];
    mocks.manage.mockRejectedValue(failure('not-found', 'No such calendar feed.'));
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Delete My work' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That feed no longer exists.');
  });

  it('shows the wait when resets are too fast', async () => {
    const user = userEvent.setup();
    mocks.feeds = [feed()];
    mocks.manage.mockRejectedValue(
      failure('resource-exhausted', 'Too many requests.', { retryAfter: 2 }),
    );
    render(<CalendarFeedsCard />);
    await user.click(screen.getByRole('button', { name: 'Reset My work' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Reset link' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many requests. Wait 2 seconds and try again.',
    );
  });
});
