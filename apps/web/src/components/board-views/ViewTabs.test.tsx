import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardViewDoc } from '../../data';
import { syntheticMainView } from '../../data/views';
import { chooseMenuItem } from '../../test/menu';
import { useFilterStore } from '../board-filters';
import { BoardViewsContext, type BoardViewsValue } from './view-context';
import { viewPermissions } from './view-permissions';
import { ViewTabs } from './ViewTabs';

const rename = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../data', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  viewWrites: { rename },
}));

const view = (
  id: string,
  name: string,
  ownerId: string | null,
  position: string,
): BoardViewDoc => ({
  ...syntheticMainView(),
  id,
  name,
  position,
  ownerId,
  synthetic: undefined,
});

const main = { ...syntheticMainView() };
const shared = view('v1', 'Due this week', null, 'a1');
const personal = view('p1', 'My tasks', 'me', 'a2');
const goTo = vi.fn();

function renderTabs(options: {
  canEdit: boolean;
  readOnly?: boolean;
  shown?: BoardViewDoc;
  tabs?: BoardViewDoc[];
}) {
  const tabs = options.tabs ?? [main, shared, personal];
  const shownView = options.shown ?? main;
  const value: BoardViewsValue = {
    views: tabs,
    view: shownView,
    actions: {
      boardId: 'b1',
      uid: 'me',
      canEdit: options.canEdit,
      readOnly: options.readOnly,
      views: tabs,
      goTo,
    },
    permissions: viewPermissions(shownView, 'me', options.canEdit, options.readOnly),
    save: () => Promise.resolve(),
    ready: true,
  };
  return render(
    <MemoryRouter>
      <BoardViewsContext.Provider value={value}>
        <ViewTabs />
      </BoardViewsContext.Provider>
    </MemoryRouter>,
  );
}

const openMenuOf = (name: string) => fireEvent.contextMenu(screen.getByText(name));
const menuItems = () =>
  screen
    .getAllByRole('menuitem')
    .map((item) => item.textContent ?? '')
    .filter(Boolean);

beforeEach(() => {
  goTo.mockClear();
  useFilterStore.setState({ activeView: {}, views: {} });
});

describe('view tabs in an archived workspace', () => {
  it('keeps Add view in an active workspace', () => {
    renderTabs({ canEdit: true });
    expect(screen.getByRole('button', { name: 'Add view' })).toBeInTheDocument();
  });

  it('hides Add view and offers no rename, delete or duplicate in the tab menu', () => {
    renderTabs({ canEdit: true, readOnly: true });
    expect(screen.queryByRole('button', { name: 'Add view' })).not.toBeInTheDocument();
    openMenuOf('Due this week');
    const items = screen.queryAllByRole('menuitem').map((item) => item.textContent ?? '');
    expect(items).not.toContain('Rename');
    expect(items).not.toContain('Delete');
    expect(items).not.toContain('Duplicate');
  });
});

describe('view tabs', () => {
  it('shows one tab per view, with a person icon on personal views', () => {
    renderTabs({ canEdit: true });
    expect(screen.getByText('Main table')).toBeInTheDocument();
    expect(screen.getByText('Due this week')).toBeInTheDocument();
    expect(screen.getByText('My tasks')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Personal view')).toHaveLength(1);
  });

  it('marks tabs with unsaved changes', () => {
    useFilterStore.getState().syncView('b1', 'v1', null);
    useFilterStore.getState().setHiddenColumnIds('b1', ['a']);
    renderTabs({ canEdit: true, shown: shared });
    expect(screen.getAllByRole('img', { name: 'Unsaved changes' })).toHaveLength(1);
  });

  it('lists every tab action for an editor on a shared view', () => {
    renderTabs({ canEdit: true });
    openMenuOf('Due this week');
    expect(menuItems()).toEqual(['Rename', 'Duplicate', 'Make personal', 'Delete']);
  });

  it('offers only Duplicate on Main table', () => {
    renderTabs({ canEdit: true });
    openMenuOf('Main table');
    expect(menuItems()).toEqual(['Duplicate']);
  });

  it('offers a viewer only Duplicate on a shared view', () => {
    renderTabs({ canEdit: false });
    openMenuOf('Due this week');
    expect(menuItems()).toEqual(['Duplicate']);
  });

  it('lets a viewer manage their own personal view, but not share it', () => {
    renderTabs({ canEdit: false });
    openMenuOf('My tasks');
    expect(menuItems()).toEqual(['Rename', 'Duplicate', 'Delete']);
  });

  it('lets an editor share their personal view', () => {
    renderTabs({ canEdit: true });
    openMenuOf('My tasks');
    expect(menuItems()).toEqual(['Rename', 'Duplicate', 'Make shared', 'Delete']);
  });

  it('renames a view inline: Rename, type, Enter', async () => {
    renderTabs({ canEdit: true });
    openMenuOf('Due this week');
    await chooseMenuItem(userEvent.setup({ pointerEventsCheck: 0 }), 'Rename');
    const input = await screen.findByRole('textbox', { name: 'View name' });
    fireEvent.change(input, { target: { value: 'Due soon' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(rename).toHaveBeenCalledWith('b1', 'me', 'v1', 'Due soon'));
    expect(screen.queryByRole('textbox', { name: 'View name' })).toBeNull();
  });

  it('navigates to a view when its tab is clicked', () => {
    renderTabs({ canEdit: true });
    fireEvent.click(screen.getByText('Due this week'));
    expect(goTo).toHaveBeenCalledWith('v1');
  });

  it('adds views from the plus menu, with only the later types marked as coming soon', async () => {
    renderTabs({ canEdit: true });
    fireEvent.click(screen.getByRole('button', { name: 'Add view' }));
    const items = await screen.findAllByRole('menuitem');
    const titles = items.map((item) => item.textContent);
    expect(titles).toEqual(
      expect.arrayContaining([
        'Table',
        'Kanban',
        'Calendar',
        'Timeline',
        'Gantt',
        'Workload',
        'Chart',
        'Files gallery',
        'Map',
      ]),
    );
    const kanban = items.find((item) => item.textContent === 'Kanban');
    expect(kanban?.className).not.toMatch(/disabled/);
    const calendar = items.find((item) => item.textContent === 'Calendar');
    expect(calendar?.className).not.toMatch(/disabled/);
    const timeline = items.find((item) => item.textContent === 'Timeline');
    expect(timeline?.className).not.toMatch(/disabled/);
    const chart = items.find((item) => item.textContent === 'Chart');
    expect(chart?.className).not.toMatch(/disabled/);
    const files = items.find((item) => item.textContent === 'Files gallery');
    expect(files?.className).not.toMatch(/disabled/);
    const gantt = items.find((item) => item.textContent === 'Gantt');
    expect(gantt?.className).not.toMatch(/disabled/);
    const map = items.find((item) => item.textContent === 'Map');
    expect(map?.className).toMatch(/disabled/);
    const table = items.find((item) => item.textContent === 'Table');
    expect(table?.className).not.toMatch(/disabled/);
  });

  it('offers the Form view to editors only', async () => {
    const { unmount } = renderTabs({ canEdit: true });
    fireEvent.click(screen.getByRole('button', { name: 'Add view' }));
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).toContain('Form');
    unmount();
    renderTabs({ canEdit: false });
    fireEvent.click(screen.getByRole('button', { name: 'Add view' }));
    expect((await screen.findAllByRole('menuitem')).map((i) => i.textContent)).not.toContain(
      'Form',
    );
  });

  it('never offers to make a form view personal', () => {
    const form: BoardViewDoc = { ...view('f1', 'Sign up', null, 'a3'), type: 'form' };
    renderTabs({ canEdit: true, shown: form, tabs: [main, form] });
    openMenuOf('Sign up');
    expect(menuItems()).toEqual(expect.arrayContaining(['Rename', 'Duplicate', 'Delete']));
    expect(menuItems()).not.toContain('Make personal');
  });

  describe('overflow', () => {
    const many = [
      main,
      ...['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((name, i) =>
        view(`o${i}`, name, null, `b${i}`),
      ),
    ];
    const restore: Array<() => void> = [];

    /** jsdom has no layout: give the row 460px and every tab 100px. */
    function fakeLayout() {
      const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(460);
      const rect = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          const w = this.getAttribute('role') === 'tab' ? 100 : 0;
          return {
            width: w,
            height: 0,
            top: 0,
            left: 0,
            right: w,
            bottom: 0,
            x: 0,
            y: 0,
          } as DOMRect;
        });
      restore.push(
        () => width.mockRestore(),
        () => rect.mockRestore(),
      );
    }

    afterEach(() => restore.splice(0).forEach((fn) => fn()));

    it('puts the tabs that do not fit behind a "N more" menu', () => {
      fakeLayout();
      renderTabs({ canEdit: true, tabs: many });
      expect(screen.getByRole('button', { name: /more views?/ })).toBeInTheDocument();
      expect(screen.getByText('Main table')).toBeInTheDocument();
      expect(screen.queryByText('Six')).not.toBeInTheDocument();
    });

    it('keeps the selected view visible even when it would be hidden', () => {
      fakeLayout();
      renderTabs({ canEdit: true, tabs: many, shown: many[6] });
      expect(screen.getByText('Six')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /more views?/ })).toBeInTheDocument();
    });

    it('lists the hidden views with their names and opens one on click', async () => {
      fakeLayout();
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      renderTabs({ canEdit: true, tabs: many });
      await user.click(screen.getByRole('button', { name: /more views?/ }));
      const names = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
      expect(names).toContain('Six');
      await chooseMenuItem(user, 'Six');
      await waitFor(() => expect(goTo).toHaveBeenCalledWith('o5'));
    });

    it('shows no More trigger when every tab fits', () => {
      renderTabs({ canEdit: true });
      expect(screen.queryByRole('button', { name: /more views?/ })).not.toBeInTheDocument();
    });
  });
});
