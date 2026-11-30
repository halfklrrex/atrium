import { columnRegistry, type ColumnDef, type GroupDef } from '@atrium/shared';
import { describe, expect, it } from 'vitest';
import type { ItemDoc } from '../../data';
import { ts } from '../../test/fixtures';
import { buildColumnViews, buildGroupModels, shareModelIdentity } from './table-model';

const group = (id: string, position: string): GroupDef => ({
  id,
  title: id,
  color: '#579bfc',
  position,
});

const budget: ColumnDef = {
  id: 'budget',
  type: 'numbers',
  title: 'Budget',
  position: 'a0',
  settings: columnRegistry.defaultSettings('numbers') as Record<string, unknown>,
};

const item = (
  id: string,
  groupId: string,
  position: string,
  value: unknown = 1,
  parentItemId: string | null = null,
): ItemDoc => ({
  id,
  name: id,
  groupId,
  position,
  parentItemId,
  values: { budget: value },
  state: 'active',
  deletedAt: null,
  createdAt: ts(1_700_000_000_000),
  createdBy: 'u1',
  updatedAt: ts(),
  updatedBy: 'u1',
});

const groups = [group('g1', 'a0'), group('g2', 'a1')];
const columns = buildColumnViews([budget]);
const build = (items: ItemDoc[]) =>
  buildGroupModels({ groups, items, columns, subColumns: columns, search: '' });

const a1 = item('a1', 'g1', 'a0');
const a2 = item('a2', 'g1', 'a1');
const b1 = item('b1', 'g2', 'a0');
const sub = item('s1', 'g1', 'a0', 1, 'a1');

describe('shareModelIdentity', () => {
  it('keeps every object when nothing changed', () => {
    const prev = shareModelIdentity([], build([a1, a2, b1, sub]));
    const again = shareModelIdentity(prev, build([a1, a2, b1, sub]));
    expect(again).toBe(prev);
  });

  it('a rebuild without sharing makes fresh objects (what the helper exists to prevent)', () => {
    const one = build([a1, a2, b1]);
    const two = build([a1, a2, b1]);
    expect(two[0]).not.toBe(one[0]);
    expect(two[1]!.items).not.toBe(one[1]!.items);
  });

  it('editing one item changes only its group', () => {
    const prev = shareModelIdentity([], build([a1, a2, b1, sub]));
    const edited = { ...a1, values: { budget: 99 } };
    const next = shareModelIdentity(prev, build([edited, a2, b1, sub]));
    expect(next).not.toBe(prev);
    expect(next[0]).not.toBe(prev[0]);
    expect(next[0]!.items[0]).toBe(edited);
    expect(next[0]!.items[1]).toBe(a2);
    // The untouched group keeps its model object and arrays.
    expect(next[1]).toBe(prev[1]);
    expect(next[1]!.items).toBe(prev[1]!.items);
    // Subitems did not change, so the shared map and its lists are kept for every group.
    expect(next[0]!.subitemsByParent).toBe(prev[0]!.subitemsByParent);
    expect(next[1]!.subitemsByParent).toBe(prev[1]!.subitemsByParent);
  });

  it('a changed subitem gives every group the new map but keeps the other lists', () => {
    const sub2 = item('s2', 'g1', 'a1', 1, 'a2');
    const prev = shareModelIdentity([], build([a1, a2, b1, sub, sub2]));
    const editedSub = { ...sub, values: { budget: 5 } };
    const next = shareModelIdentity(prev, build([a1, a2, b1, editedSub, sub2]));
    const map = next[0]!.subitemsByParent;
    expect(map).not.toBe(prev[0]!.subitemsByParent);
    expect(next[1]!.subitemsByParent).toBe(map);
    expect(map.get('a1')).not.toBe(prev[0]!.subitemsByParent.get('a1'));
    expect(map.get('a2')).toBe(prev[0]!.subitemsByParent.get('a2'));
  });

  it('follows added and removed items', () => {
    const prev = shareModelIdentity([], build([a1, a2, b1]));
    const c1 = item('c1', 'g2', 'a1');
    const grown = shareModelIdentity(prev, build([a1, a2, b1, c1]));
    expect(grown[0]).toBe(prev[0]);
    expect(grown[1]!.items.map((i) => i.id)).toEqual(['b1', 'c1']);
    const shrunk = shareModelIdentity(grown, build([a1, a2]));
    expect(shrunk).toHaveLength(2);
    expect(shrunk[0]).toBe(prev[0]);
    expect(shrunk[1]!.items).toEqual([]);
  });

  it('follows a changed group list', () => {
    const prev = shareModelIdentity([], build([a1, a2, b1]));
    const other = buildGroupModels({
      groups: [group('g1', 'a0')],
      items: [a1, a2, b1],
      columns,
      search: '',
    });
    const next = shareModelIdentity(prev, other);
    expect(next).toHaveLength(1);
    expect(next[0]).toBe(prev[0]);
  });
});
