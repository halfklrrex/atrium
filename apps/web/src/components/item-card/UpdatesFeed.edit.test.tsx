import type { Editor } from '@tiptap/react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemUpdateDoc, UpdateReplyDoc } from '../../data/model';
import { EDIT_SAVE_ERROR } from './UpdateComposer';
import { UpdatesFeed } from './UpdatesFeed';

const mocks = vi.hoisted(() => ({
  editUpdate: vi.fn(),
  editReply: vi.fn(),
  updates: [] as unknown[],
  replies: [] as unknown[],
}));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../auth/auth-context', () => ({
  useAuth: () => ({ user: { uid: 'u1', displayName: 'Avery Quinn' } }),
}));
vi.mock('../../data/updates', () => ({
  useItemUpdates: () => ({ data: mocks.updates, loading: false, error: null }),
  useUpdateReplies: () => ({ data: mocks.replies, loading: false, error: null }),
  createUpdate: vi.fn(),
  createReply: vi.fn(),
  toggleLikeUpdate: vi.fn(),
  toggleLikeReply: vi.fn(),
  deleteUpdate: vi.fn(),
  deleteReply: vi.fn(),
  editUpdate: (params: unknown) => mocks.editUpdate(params),
  editReply: (params: unknown) => mocks.editReply(params),
}));
// Attachments are not editable here; a marker shows they stay on screen while editing.
vi.mock('./UpdateAttachments', () => ({
  UpdateAttachments: ({ attachments }: { attachments?: unknown[] }) =>
    attachments?.length ? <div>{`${attachments.length} attached files`}</div> : null,
}));

const at = (ms: number) => ({
  seconds: Math.floor(ms / 1000),
  nanoseconds: 0,
  toDate: () => new Date(ms),
  toMillis: () => ms,
});
const CREATED = at(1_700_000_000_000);
const LATER = at(1_700_000_600_000);

const richDoc = (text: string) => ({
  type: 'doc' as const,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const makeUpdate = (over: Partial<ItemUpdateDoc>): ItemUpdateDoc => ({
  id: 'up',
  itemId: 'i1',
  authorId: 'u1',
  authorName: 'Avery Quinn',
  content: 'The picnic spot is booked',
  contentDoc: richDoc('The picnic spot is booked'),
  likes: [],
  repliesCount: 0,
  createdAt: CREATED,
  updatedAt: CREATED,
  ...over,
});

const makeReply = (over: Partial<UpdateReplyDoc>): UpdateReplyDoc =>
  ({
    id: 'r1',
    updateId: 'up',
    authorId: 'u1',
    authorName: 'Avery Quinn',
    content: 'I will bring the blankets',
    likes: [],
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  }) as UpdateReplyDoc;

/** The TipTap editor of the edit box (labelled like the action). */
const editorNamed = (name: string): Editor => {
  const dom = screen.getByRole('textbox', { name }) as HTMLElement & { editor: Editor };
  return dom.editor;
};
const replaceText = (editor: Editor, text: string) =>
  act(() => {
    editor.commands.setContent(text ? richDoc(text) : '', { emitUpdate: true });
  });

const updateCard = (text: string) => screen.getByText(text).closest('article') as HTMLElement;

describe('editing your own updates and replies', () => {
  beforeAll(async () => {
    await import('./UpdateComposer');
  }, 60_000);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.editUpdate.mockResolvedValue(undefined);
    mocks.editReply.mockResolvedValue(undefined);
    mocks.updates = [];
    mocks.replies = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers the pencil on your own posts only, even to a board owner', () => {
    mocks.updates = [
      makeUpdate({ id: 'a', content: 'Mine', contentDoc: richDoc('Mine') }),
      makeUpdate({
        id: 'b',
        authorId: 'u2',
        authorName: 'Sam Lee',
        content: 'Theirs',
        contentDoc: richDoc('Theirs'),
      }),
      makeUpdate({
        id: 'c',
        authorId: 'automation:x',
        authorName: undefined,
        content: 'Automated',
        contentDoc: richDoc('Automated'),
      }),
    ];
    render(<UpdatesFeed boardId="b1" itemId="i1" canManage hideComposer />);
    expect(within(updateCard('Mine')).getByRole('button', { name: 'Edit update' })).toBeTruthy();
    expect(within(updateCard('Theirs')).queryByRole('button', { name: 'Edit update' })).toBeNull();
    expect(
      within(updateCard('Automated')).queryByRole('button', { name: 'Edit update' }),
    ).toBeNull();
  });

  it('edits and saves content, contentDoc and nothing else, then shows the post again', async () => {
    const user = userEvent.setup();
    mocks.updates = [makeUpdate({ attachments: [{ id: 'f1' }] as ItemUpdateDoc['attachments'] })];
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    await user.click(screen.getByRole('button', { name: 'Edit update' }));

    const editor = await waitFor(() => editorNamed('Edit update'));
    expect(editor.getText()).toBe('The picnic spot is booked');
    // The header actions step aside while editing; attachments stay.
    expect(screen.queryByRole('button', { name: 'Edit update' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete update' })).toBeNull();
    expect(screen.getByText('1 attached files')).toBeTruthy();

    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    replaceText(editor, 'The picnic spot is booked for 11:30');
    expect(save).toHaveAttribute('aria-disabled', 'false');

    await user.click(save);
    expect(mocks.editUpdate).toHaveBeenCalledWith({
      boardId: 'b1',
      itemId: 'i1',
      updateId: 'up',
      content: 'The picnic spot is booked for 11:30',
      contentDoc: richDoc('The picnic spot is booked for 11:30'),
    });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Edit update' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Edit update' })).toBeTruthy();
  });

  it('keeps Save disabled while the text is empty or unchanged', async () => {
    const user = userEvent.setup();
    mocks.updates = [makeUpdate({})];
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    await user.click(screen.getByRole('button', { name: 'Edit update' }));
    const editor = await waitFor(() => editorNamed('Edit update'));
    const save = screen.getByRole('button', { name: 'Save' });
    replaceText(editor, '');
    expect(save).toHaveAttribute('aria-disabled', 'true');
    replaceText(editor, 'The picnic spot is booked');
    expect(save).toHaveAttribute('aria-disabled', 'true');
    // Mod+Enter does nothing either.
    act(() => {
      editor.commands.focus();
    });
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(mocks.editUpdate).not.toHaveBeenCalled();
  });

  it('saves with Ctrl+Enter', async () => {
    const user = userEvent.setup();
    mocks.updates = [makeUpdate({})];
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    await user.click(screen.getByRole('button', { name: 'Edit update' }));
    const editor = await waitFor(() => editorNamed('Edit update'));
    replaceText(editor, 'Booked for Sunday');
    act(() => {
      editor.commands.focus();
    });
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(mocks.editUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Booked for Sunday' }),
    );
  });

  it('Cancel and Escape put the post back unchanged, and Escape stays inside', async () => {
    const user = userEvent.setup();
    mocks.updates = [makeUpdate({})];
    const windowEscape = vi.fn();
    const onWindowKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) windowEscape();
    };
    window.addEventListener('keydown', onWindowKey);
    try {
      render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
      await user.click(screen.getByRole('button', { name: 'Edit update' }));
      let editor = await waitFor(() => editorNamed('Edit update'));
      replaceText(editor, 'Draft change');
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('textbox', { name: 'Edit update' })).toBeNull();
      expect(screen.getByText('The picnic spot is booked')).toBeTruthy();

      await user.click(screen.getByRole('button', { name: 'Edit update' }));
      editor = await waitFor(() => editorNamed('Edit update'));
      act(() => {
        editor.commands.focus();
      });
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('textbox', { name: 'Edit update' })).toBeNull();
      expect(windowEscape).not.toHaveBeenCalled();
      expect(mocks.editUpdate).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('makes the text read-only and the buttons inactive while saving', async () => {
    const user = userEvent.setup();
    let finish: () => void = () => undefined;
    mocks.editUpdate.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    mocks.updates = [makeUpdate({})];
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    await user.click(screen.getByRole('button', { name: 'Edit update' }));
    const editor = await waitFor(() => editorNamed('Edit update'));
    replaceText(editor, 'Booked for Sunday');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(editor.isEditable).toBe(false));
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true');
    act(() => finish());
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Edit update' })).toBeNull());
  });

  it('keeps the text and says so when a save fails', async () => {
    const user = userEvent.setup();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.editUpdate.mockRejectedValueOnce(new Error('unavailable'));
    mocks.updates = [makeUpdate({})];
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    await user.click(screen.getByRole('button', { name: 'Edit update' }));
    const editor = await waitFor(() => editorNamed('Edit update'));
    replaceText(editor, 'Booked for Sunday');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect((await screen.findByRole('alert')).textContent).toBe(EDIT_SAVE_ERROR);
    expect(editorNamed('Edit update').getText()).toBe('Booked for Sunday');
    expect(editorNamed('Edit update').isEditable).toBe(true);
    // A retry that works closes the editor.
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Edit update' })).toBeNull());
  });

  it('opens a post without a rich doc from its plain text', async () => {
    const user = userEvent.setup();
    mocks.updates = [makeUpdate({ content: 'Line one\nLine two', contentDoc: undefined })];
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    await user.click(screen.getByRole('button', { name: 'Edit update' }));
    const editor = await waitFor(() => editorNamed('Edit update'));
    expect(editor.getJSON().content).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('shows "Edited" only when updatedAt is later than createdAt', () => {
    mocks.updates = [
      makeUpdate({ id: 'a', content: 'Fresh', contentDoc: richDoc('Fresh') }),
      makeUpdate({ id: 'b', content: 'Changed', contentDoc: richDoc('Changed'), updatedAt: LATER }),
    ];
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    expect(within(updateCard('Fresh')).queryByText('· Edited')).toBeNull();
    expect(within(updateCard('Changed')).getByText('· Edited')).toBeTruthy();
  });

  it('closes an open edit without changes when another post is opened, and keeps one with changes', async () => {
    const user = userEvent.setup();
    mocks.updates = [
      makeUpdate({ id: 'a', content: 'First', contentDoc: richDoc('First') }),
      makeUpdate({ id: 'b', content: 'Second', contentDoc: richDoc('Second') }),
    ];
    render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
    const [first, second] = screen.getAllByRole('button', { name: 'Edit update' });
    await user.click(first!);
    await waitFor(() =>
      expect(screen.getAllByRole('textbox', { name: 'Edit update' })).toHaveLength(1),
    );
    await user.click(second!);
    // The first had no changes: only the second is open now.
    await waitFor(() =>
      expect(screen.getAllByRole('textbox', { name: 'Edit update' })).toHaveLength(1),
    );
    expect(screen.getByText('First')).toBeTruthy();

    // With changes in the second, opening the first leaves both open.
    replaceText(editorNamed('Edit update'), 'Second, changed');
    await user.click(screen.getByRole('button', { name: 'Edit update' }));
    await waitFor(() =>
      expect(screen.getAllByRole('textbox', { name: 'Edit update' })).toHaveLength(2),
    );
  });

  describe('replies', () => {
    beforeEach(() => {
      mocks.updates = [makeUpdate({ authorId: 'u2', authorName: 'Sam Lee', repliesCount: 2 })];
    });

    it('offers the pencil on your own reply only', () => {
      mocks.replies = [
        makeReply({ id: 'r1' }),
        makeReply({ id: 'r2', authorId: 'u2', authorName: 'Sam Lee', content: 'Yes' }),
      ];
      render(<UpdatesFeed boardId="b1" itemId="i1" canManage hideComposer />);
      expect(screen.getAllByRole('button', { name: 'Edit reply' })).toHaveLength(1);
      const mine = document.getElementById('reply-r1') as HTMLElement;
      expect(within(mine).getByRole('button', { name: 'Edit reply' })).toBeTruthy();
    });

    it('edits a reply and writes only its text', async () => {
      const user = userEvent.setup();
      mocks.replies = [makeReply({ id: 'r1' })];
      render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
      await user.click(screen.getByRole('button', { name: 'Edit reply' }));
      const editor = await waitFor(() => editorNamed('Edit reply'));
      expect(editor.getText()).toBe('I will bring the blankets');
      replaceText(editor, 'I will bring the blankets and the speaker');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(mocks.editReply).toHaveBeenCalledWith({
        boardId: 'b1',
        itemId: 'i1',
        updateId: 'up',
        replyId: 'r1',
        content: 'I will bring the blankets and the speaker',
        contentDoc: richDoc('I will bring the blankets and the speaker'),
      });
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Edit reply' })).toBeNull());
    });

    it('marks an edited reply', () => {
      mocks.replies = [makeReply({ id: 'r1', updatedAt: LATER })];
      render(<UpdatesFeed boardId="b1" itemId="i1" hideComposer />);
      const row = document.getElementById('reply-r1') as HTMLElement;
      expect(within(row).getByText('· Edited')).toBeTruthy();
    });
  });
});
