import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  convertCell,
  createLinkRewriter,
  docId,
  dropdownLabelsOf,
  hexOf,
  mapColumn,
  slugId,
  statusLabelsOf,
} from './map.mjs';

test('ids are deterministic, seed-specific and safe in URLs', () => {
  assert.equal(docId('s', 'item', 1), docId('s', 'item', 1));
  assert.notEqual(docId('s', 'item', 1), docId('t', 'item', 1));
  for (let i = 0; i < 200; i += 1) {
    assert.match(docId('seed', i), /^[A-Za-z0-9]{20}$/);
    assert.match(slugId('seed', i), /^[a-z0-9]{10}$/);
  }
});

test('colors: hex, short hex, palette names, objects', () => {
  assert.equal(hexOf('#ABCDEF'), '#abcdef');
  assert.equal(hexOf('#abc'), '#aabbcc');
  assert.equal(hexOf('working_orange'), '#fdab3d');
  assert.equal(hexOf({ color: '#00c875' }), '#00c875');
  assert.equal(hexOf({ var_name: 'egg_yolk' }), '#ffcb00');
  assert.equal(hexOf('nope'), null);
});

test('status labels, list form: monday order, indexes, colors and done flags', () => {
  const { labels } = statusLabelsOf({
    labels: [
      { id: 0, label: 'Working', color: 'working_orange', index: 1 },
      { id: 1, label: 'Done', color: '#00c875', index: 0, is_done: true },
      { id: 5, label: '', color: 'explosive', index: 2 },
    ],
  });
  assert.deepEqual(labels, [
    { id: 'm1', index: 1, label: 'Done', color: '#00c875', isDone: true },
    { id: 'm0', index: 0, label: 'Working', color: '#fdab3d' },
    { id: 'm5', index: 5, label: '', color: '#c4c4c4' },
  ]);
});

test('status labels, map form with positions, colors and done_colors', () => {
  const { labels, notes } = statusLabelsOf({
    labels: { 0: 'Low', 1: 'High', 7: 'Medium', 9: 'Odd' },
    labels_colors: {
      0: { color: '#579bfc' },
      1: { var_name: 'red' },
      7: { var_name: 'egg_yolk' },
      9: { color: 'weird' },
    },
    labels_positions_v2: { 1: 0, 7: 1, 0: 2, 9: 3 },
    done_colors: [0],
  });
  assert.deepEqual(
    labels.map((l) => [l.index, l.label, l.color, l.isDone === true]),
    [
      [1, 'High', '#df2f4a', false],
      [7, 'Medium', '#ffcb00', false],
      [0, 'Low', '#579bfc', true],
      [9, 'Odd', '#579bfc', false],
    ],
  );
  assert.equal(notes.length, 1);
});

test('dropdown labels accept name or label', () => {
  assert.deepEqual(
    dropdownLabelsOf({
      labels: [
        { id: 1, name: 'A' },
        { id: 2, label: 'B' },
        { id: 2, name: 'dup' },
      ],
    }),
    [
      { id: 1, label: 'A' },
      { id: 2, label: 'B' },
    ],
  );
});

test('columns: same types, derived types, text fallback, skipped name and subitems', () => {
  assert.equal(
    mapColumn({ id: 'name', type: 'name', title: 'Name' }, { seed: 's', position: 'a0' }),
    null,
  );
  assert.equal(
    mapColumn({ id: 'subitems', type: 'subtasks', title: 'S' }, { seed: 's', position: 'a0' }),
    null,
  );
  const mirror = mapColumn({ id: 'm', type: 'mirror', title: 'M' }, { seed: 's', position: 'a0' });
  assert.equal(mirror.def.type, 'text');
  assert.equal(mirror.kind, 'text');
  const itemId = mapColumn(
    { id: 'i', type: 'item_id', title: 'ID' },
    { seed: 's', position: 'a0' },
  );
  assert.equal(itemId.kind, 'derived');
  const status = mapColumn(
    {
      id: 'st',
      type: 'status',
      title: 'Status',
      settings: JSON.stringify({ labels: { 1: 'Done' }, done_colors: [1] }),
      width: 150,
    },
    { seed: 's', position: 'a1' },
  );
  assert.equal(status.def.width, 150);
  assert.deepEqual(status.def.settings.labels[0].isDone, true);
});

const ctx = (extra = {}) => ({
  rewriteText: (t) => t,
  rewriteUrl: (u) => u,
  people: (id) => (id === '1' ? 'uidOwner' : null),
  tags: [],
  ...extra,
});
const cell = (value, text = '') => ({ text, value: value === null ? null : JSON.stringify(value) });
const col = (type, settings) =>
  mapColumn({ id: 'c', type, title: 'C', settings }, { seed: 's', position: 'a0' });

test('cells convert to the Atrium shapes and are validated', () => {
  const status = col('status', { labels: { 1: 'Done', 2: 'Stuck' } });
  assert.deepEqual(convertCell(status, cell({ index: 1 }), ctx()), { value: { index: 1 } });
  assert.ok(convertCell(status, cell({ index: 4 }), ctx()).refused);
  assert.deepEqual(convertCell(status, cell(null, 'Stuck'), ctx()), { value: { index: 2 } });
  assert.deepEqual(
    convertCell(col('date'), cell({ date: '2026-01-02', time: '10:00:00' }), ctx()),
    {
      value: { date: '2026-01-02', time: '10:00:00' },
    },
  );
  assert.ok(convertCell(col('date'), cell({ date: '2026-02-30' }), ctx()).refused);
  assert.deepEqual(convertCell(col('numbers'), cell('42.5'), ctx()), { value: '42.5' });
  assert.deepEqual(convertCell(col('checkbox'), cell({ checked: 'true' }), ctx()), {
    value: { checked: 'true' },
  });
  assert.deepEqual(convertCell(col('checkbox'), cell({ checked: 'false' }), ctx()), {
    empty: true,
  });
  assert.deepEqual(
    convertCell(col('timeline'), cell({ from: '2026-01-01', to: '2026-01-05' }), ctx()),
    {
      value: { from: '2026-01-01', to: '2026-01-05' },
    },
  );
  assert.deepEqual(convertCell(col('long_text'), cell({ text: 'hi' }), ctx()), {
    value: { text: 'hi' },
  });
  assert.deepEqual(convertCell(col('email'), cell({ email: 'a@example.com', text: '' }), ctx()), {
    value: { email: 'a@example.com', text: 'a@example.com' },
  });
  const tagsCtx = ctx();
  assert.deepEqual(convertCell(col('tags'), cell({ tag_ids: [5, 6] }, 'a, b'), tagsCtx), {
    value: { tag_ids: [1, 2] },
  });
  assert.deepEqual(convertCell(col('tags'), cell({ tag_ids: [6] }, 'B'), tagsCtx), {
    value: { tag_ids: [2] },
  });
  const dropdown = col('dropdown', { labels: [{ id: 1, name: 'A' }] });
  assert.deepEqual(convertCell(dropdown, cell({ ids: [1] }), ctx()), { value: { ids: [1] } });
  assert.ok(convertCell(dropdown, cell({ ids: [9] }), ctx()).refused);
  assert.ok(convertCell(col('link'), cell({ url: 'javascript:x' }), ctx()).refused);
  assert.deepEqual(convertCell(col('item_id'), cell('1', '1'), ctx()), { empty: true });
});

test('people: only mapped monday users are kept, never anyone else', () => {
  const people = col('people');
  const both = cell({
    personsAndTeams: [
      { id: 1, kind: 'person' },
      { id: 2, kind: 'person' },
      { id: 3, kind: 'team' },
    ],
  });
  const result = convertCell(people, both, ctx());
  assert.deepEqual(result.value, { personsAndTeams: [{ id: 'uidOwner', kind: 'person' }] });
  assert.match(result.partial, /person 2, team 3/);
  assert.ok(
    convertCell(people, cell({ personsAndTeams: [{ id: 2, kind: 'person' }] }), ctx()).refused,
  );
});

test('link rewriter: items, boards, views and posts; unresolved and foreign links kept', () => {
  const rw = createLinkRewriter({
    items: new Map([['22', { mondayBoardId: '1', itemId: 'ITEM' }]]),
    boards: new Map([['1', { id: 'BOARD', name: 'Garden Plan' }]]),
    appOrigin: 'https://app.example.com/',
  });
  const item = 'https://app.example.com/boards/garden-plan-BOARD/items/ITEM';
  assert.equal(rw.rewriteUrl('https://team.monday.com/boards/1/pulses/22'), item);
  assert.equal(
    rw.rewriteUrl('https://team.monday.com/boards/1/views/9/pulses/22/posts/77?x=1'),
    item,
  );
  assert.equal(rw.rewriteUrl('https://team.monday.com/boards/1/items/22'), item);
  assert.equal(
    rw.rewriteUrl('https://team.monday.com/boards/1'),
    'https://app.example.com/boards/garden-plan-BOARD',
  );
  assert.equal(
    rw.rewriteUrl('https://team.monday.com/boards/1/pulses/99'),
    'https://team.monday.com/boards/1/pulses/99',
  );
  assert.equal(rw.rewriteUrl('https://example.com/a'), 'https://example.com/a');
  assert.equal(
    rw.rewriteText(
      'see https://team.monday.com/boards/1/pulses/22, and (https://team.monday.com/boards/5/pulses/1)',
    ),
    `see ${item}, and (https://team.monday.com/boards/5/pulses/1)`,
  );
  assert.equal(rw.stats.rewritten, 5);
  assert.equal(rw.stats.unresolved.length, 2);
});

test('status colors come from `hex` when `color` is a palette number', () => {
  const { labels, notes } = statusLabelsOf({
    labels: [
      { id: 2, color: 2, hex: '#df2f4a', label: 'Yes', index: 0, is_done: false },
      { id: 1, color: 1, hex: '#00c875', label: 'Done', index: 1, is_done: true },
    ],
  });
  assert.deepEqual(
    labels.map((l) => [l.label, l.color]),
    [
      ['Yes', '#df2f4a'],
      ['Done', '#00c875'],
    ],
  );
  assert.deepEqual(notes, []);
});
