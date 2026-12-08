import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ItemDoc } from '../../data';
import { makeItem } from '../../test/fixtures';
import type { TableCtx } from '../board-table/table-actions';
import { ItemSubitems, SUBITEMS_EXPANDED_KEY } from './ItemSubitems';

const mocks = vi.hoisted(() => ({
  phone: false,
  summary: { total: 0, done: null as number | null },
}));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../lib/use-media-query', () => ({ useIsPhone: () => mocks.phone }));
vi.mock('../item-card/item-panel-layout', () => ({ subitemSummary: () => mocks.summary }));
vi.mock('../board-table/table-actions', () => ({
  tableActions: { addSubitem: vi.fn(), renameItem: vi.fn() },
}));
vi.mock('./ItemCell', () => ({ ItemCell: () => null }));

const parent = makeItem({ id: 'p1', name: 'Plan the spring picnic', position: 'a0' });
const subs = [
  makeItem({ id: 's1', name: 'Draft the invitation', position: 'a0', parentItemId: 'p1' }),
  makeItem({ id: 's2', name: 'Book the picnic spot', position: 'a1', parentItemId: 'p1' }),
  makeItem({ id: 's3', name: 'Order the cake', position: 'a2', parentItemId: 'p1' }),
];
const ctx = {} as TableCtx;

function renderSubitems(
  options: { items?: ItemDoc[]; canEdit?: boolean; defaultExpanded?: boolean } = {},
) {
  return render(
    <ItemSubitems
      parent={parent}
      items={options.items ?? [parent, ...subs]}
      subColumns={[]}
      subCtx={ctx}
      ctx={ctx}
      canEdit={options.canEdit ?? true}
      onOpen={vi.fn()}
      defaultExpanded={options.defaultExpanded}
    />,
  );
}

const toggle = (): HTMLElement => {
  const row = document.querySelector<HTMLElement>('button[aria-expanded]');
  if (!row) throw new Error('no Subitems toggle');
  return row;
};

describe('ItemSubitems collapse', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.phone = false;
    mocks.summary = { total: 3, done: 1 };
  });

  it('starts collapsed on tablet and desktop, with the count and the done count', () => {
    renderSubitems();
    const row = screen.getByRole('button', { name: /Subitems \(3\)/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.textContent).toContain('1 done');
    expect(screen.queryByText('Draft the invitation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add subitem' })).toBeNull();
  });

  it('starts collapsed on a phone, with the phone label', () => {
    mocks.phone = true;
    renderSubitems();
    const row = screen.getByRole('button', { name: /3 subitems/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.textContent).toContain('1 done');
    expect(screen.queryByText('Draft the invitation')).toBeNull();
  });

  it('shows and hides the list, and points aria-controls at it', async () => {
    const user = userEvent.setup();
    renderSubitems();
    const row = screen.getByRole('button', { name: /Subitems \(3\)/ });
    const list = document.getElementById(row.getAttribute('aria-controls') ?? '');
    expect(list).not.toBeNull();
    expect(list?.hidden).toBe(true);

    await user.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(list?.hidden).toBe(false);
    expect(screen.getByText('Draft the invitation')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add subitem' })).toBeTruthy();

    await user.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Draft the invitation')).toBeNull();
  });

  it('toggles with Enter and Space', async () => {
    const user = userEvent.setup();
    renderSubitems();
    toggle().focus();
    await user.keyboard('{Enter}');
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    await user.keyboard(' ');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('remembers the choice on this device across a remount', async () => {
    const user = userEvent.setup();
    const first = renderSubitems();
    await user.click(toggle());
    expect(localStorage.getItem(SUBITEMS_EXPANDED_KEY)).toBe('true');
    first.unmount();

    const second = renderSubitems();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    await user.click(toggle());
    expect(localStorage.getItem(SUBITEMS_EXPANDED_KEY)).toBe('false');
    second.unmount();

    renderSubitems();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('reads a broken stored value as collapsed', () => {
    localStorage.setItem(SUBITEMS_EXPANDED_KEY, '{nope');
    renderSubitems();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('falls back to collapsed when storage throws', async () => {
    const user = userEvent.setup();
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    try {
      renderSubitems();
      expect(toggle().getAttribute('aria-expanded')).toBe('false');
      await user.click(toggle());
      expect(toggle().getAttribute('aria-expanded')).toBe('true');
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it('opens for a deep link without changing the remembered choice', async () => {
    const user = userEvent.setup();
    renderSubitems({ defaultExpanded: true });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Draft the invitation')).toBeTruthy();
    expect(localStorage.getItem(SUBITEMS_EXPANDED_KEY)).toBeNull();
    // Closing it afterwards is a choice, and is remembered.
    await user.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem(SUBITEMS_EXPANDED_KEY)).toBe('false');
  });

  it('says "No subitems" with no done count; opening shows only Add subitem', async () => {
    mocks.summary = { total: 0, done: 0 };
    const user = userEvent.setup();
    renderSubitems({ items: [parent] });
    const row = toggle();
    expect(row.textContent).toBe('No subitems');
    await user.click(row);
    expect(screen.getByRole('button', { name: 'Add subitem' })).toBeTruthy();
    expect(screen.queryByText(/No subitems yet/)).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('shows nothing more to a viewer opening an empty list', async () => {
    mocks.summary = { total: 0, done: 0 };
    const user = userEvent.setup();
    renderSubitems({ items: [parent], canEdit: false });
    await user.click(toggle());
    expect(screen.queryByRole('button', { name: 'Add subitem' })).toBeNull();
    const list = document.getElementById(toggle().getAttribute('aria-controls') ?? '');
    expect(list?.childElementCount).toBe(0);
  });

  it('leaves the done count out when there is no status column', () => {
    mocks.summary = { total: 3, done: null };
    renderSubitems();
    expect(toggle().textContent).toBe('Subitems (3)');
  });
});
