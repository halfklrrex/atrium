// Tests for copy-subtree: a full board tree arrives with the same ids and fields, a newer target
// document is skipped and reported, --overwrite replaces it, nothing is written without --apply, and
// the unsafe targets are refused. In-memory databases stand in for the scratch and the live one.
// Run through tsx.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIRESTORE_DATABASE_ID } from '@atrium/shared';
import { copySubtree, parseCliArgs, planEntry, resolveOptions } from './copy-subtree.mjs';
import { createFakeFirestore } from './fake-firestore.mjs';
import { LEGACY_DATABASE_ID } from './lib.mjs';

const at = (iso) => new Date(iso);
const old = at('2026-05-01T10:00:00.250Z');
const recent = at('2026-06-01T10:00:00.750Z');

/** The scratch (restored) database: two workspaces, a board with a full tree, a doc, a dashboard. */
const scratchDocs = () => ({
  'workspaces/w1': { name: 'Home', ownerId: 'u1', updatedAt: old },
  'workspaces/w1/folders/f1': { name: 'Plans', updatedAt: old },
  'workspaces/w1/members/u1': { role: 'owner', joinedAt: old },
  'workspaces/w2': { name: 'Elsewhere', ownerId: 'u2', updatedAt: old },
  'workspaces/w2/members/u2': { role: 'owner', joinedAt: old },
  'boards/b1': { name: 'Plan', workspaceId: 'w1', columns: [{ id: 'c1' }], updatedAt: old },
  'boards/b1/items/i1': { name: 'First', values: { c1: 'x' }, createdAt: old, updatedAt: old },
  'boards/b1/items/i2': { name: 'Second', values: {}, createdAt: old, updatedAt: old },
  'boards/b1/items/i1/updates/u1': { body: 'hello', createdAt: old },
  'boards/b1/items/i1/updates/u1/replies/r1': { body: 'reply', createdAt: old },
  'boards/b1/views/v1': { name: 'Table', type: 'table' },
  'boards/b1/automations/a1': { name: 'Auto', enabled: true },
  'boards/b1/activity/e1': { kind: 'value_changed', expiresAt: recent },
  'boards/b1/counters/seq': { next: 3 },
  'boards/b2': { name: 'Other board', workspaceId: 'w1', columns: [], updatedAt: old },
  'boards/b3': { name: 'Not in w1', workspaceId: 'w2', columns: [], updatedAt: old },
  'docs/d1': { name: 'Notes', workspaceId: 'w1', updatedAt: old },
  'docs/d1/content/main': { blocks: ['a', 'b'] },
  'dashboards/dash1': { name: 'Overview', workspaceId: 'w1', boardIds: ['b1'] },
});

const setup = (liveDocs = {}) => {
  const source = createFakeFirestore({ database: 'atrium-restore-test', docs: scratchDocs() });
  const target = createFakeFirestore({ database: FIRESTORE_DATABASE_ID, docs: liveDocs });
  return { source, target };
};

const quiet = () => {};
const run = (clients, args) => copySubtree({ ...clients, log: quiet, ...args });
const dataOf = (db) => Object.fromEntries([...db.store].map(([path, doc]) => [path, doc.data]));

test('a full board tree arrives with the same ids and fields, timestamps included', async () => {
  const clients = setup();
  const result = await run(clients, { kind: 'board', id: 'b1', apply: true });
  const copied = Object.keys(scratchDocs()).filter((path) => path.startsWith('boards/b1'));
  assert.equal(copied.length, 9);
  assert.equal(result.written, copied.length);
  for (const path of copied) {
    assert.deepEqual(clients.target.store.get(path)?.data, scratchDocs()[path], path);
  }
  // Nothing outside the board came along.
  assert.equal(clients.target.store.size, copied.length);
  assert.equal(
    clients.target.store.get('boards/b1/items/i1').data.createdAt.getTime(),
    old.getTime(),
  );
  assert.ok(clients.target.store.has('boards/b1/items/i1/updates/u1/replies/r1'));
  assert.ok(clients.target.store.has('boards/b1/counters/seq'));
  assert.ok(clients.target.store.has('boards/b1/activity/e1'));
});

test('nothing is written without --apply', async () => {
  const clients = setup({ 'boards/b1': { name: 'Damaged', workspaceId: 'w1', updatedAt: old } });
  const before = dataOf(clients.target);
  const result = await run(clients, { kind: 'board', id: 'b1' });
  assert.equal(result.applied, false);
  assert.equal(result.written, 0);
  assert.deepEqual(clients.target.commits, []);
  assert.deepEqual(dataOf(clients.target), before);
  assert.equal(result.counts.create, 8);
  assert.equal(result.counts.update, 1);
});

test('a document that is newer in the target is skipped and reported; --overwrite replaces it', async () => {
  const live = {
    'boards/b1/items/i1': {
      name: 'Edited after the snapshot',
      values: { c1: 'new' },
      updatedAt: recent,
    },
  };
  const clients = setup(live);
  const first = await run(clients, { kind: 'board', id: 'b1', apply: true });
  assert.deepEqual(first.skipped, ['boards/b1/items/i1']);
  assert.equal(first.counts.skip, 1);
  assert.equal(
    clients.target.store.get('boards/b1/items/i1').data.name,
    'Edited after the snapshot',
  );
  assert.ok(clients.target.store.has('boards/b1/items/i2'), 'the rest still arrives');

  const second = await run(clients, { kind: 'board', id: 'b1', apply: true, overwrite: true });
  assert.deepEqual(second.skipped, []);
  assert.equal(second.counts.overwrite, 1);
  assert.equal(clients.target.store.get('boards/b1/items/i1').data.name, 'First');
});

test('without updatedAt, the Firestore update time decides which side is newer', () => {
  const source = { data: { a: 1 }, updateTime: '2026-01-01T00:00:00Z' };
  const olderTarget = { data: { a: 2 }, updateTime: '2025-12-01T00:00:00Z' };
  const newerTarget = { data: { a: 2 }, updateTime: '2026-02-01T00:00:00Z' };
  assert.equal(planEntry(source, olderTarget, {}).action, 'update');
  assert.equal(planEntry(source, newerTarget, {}).action, 'skip');
  assert.equal(planEntry(source, newerTarget, { overwrite: true }).action, 'overwrite');
  assert.equal(planEntry(source, { ...source }, {}).action, 'unchanged');
  assert.equal(planEntry(source, null, {}).action, 'create');
});

test('a target document older than the source is updated; a second run changes nothing', async () => {
  const clients = setup({
    'boards/b1': { name: 'Damaged name', workspaceId: 'w1', updatedAt: at('2026-04-01T00:00:00Z') },
  });
  const first = await run(clients, { kind: 'board', id: 'b1', apply: true });
  assert.equal(first.counts.update, 1);
  assert.equal(clients.target.store.get('boards/b1').data.name, 'Plan');
  const commitsBefore = clients.target.commits.length;
  const second = await run(clients, { kind: 'board', id: 'b1', apply: true });
  assert.equal(second.written, 0);
  assert.equal(second.counts.unchanged, 9);
  assert.equal(clients.target.commits.length, commitsBefore, 'no empty commit');
});

test('a document that changed in the target after it was read fails the commit and writes nothing', async () => {
  const clients = setup({ 'boards/b1': { name: 'Old', workspaceId: 'w1', updatedAt: old } });
  const realGet = clients.target.getDocMeta.bind(clients.target);
  clients.target.getDocMeta = async (path) => {
    const meta = await realGet(path);
    // Someone writes the document right after the script has read it.
    if (path === 'boards/b1')
      await clients.target.commit([{ op: 'set', path, data: { name: 'Raced' } }]);
    return meta;
  };
  const before = clients.target.store.size;
  await assert.rejects(run(clients, { kind: 'board', id: 'b1', apply: true }), /409/);
  assert.equal(clients.target.store.size, before);
  assert.equal(clients.target.store.get('boards/b1').data.name, 'Raced');
});

test('a workspace copy includes folders, members, boards, docs and dashboards of that workspace only', async () => {
  const clients = setup();
  await run(clients, { kind: 'workspace', id: 'w1', apply: true });
  const paths = [...clients.target.store.keys()];
  for (const expected of [
    'workspaces/w1',
    'workspaces/w1/folders/f1',
    'workspaces/w1/members/u1',
    'boards/b1',
    'boards/b1/items/i1/updates/u1/replies/r1',
    'boards/b2',
    'docs/d1',
    'docs/d1/content/main',
    'dashboards/dash1',
  ]) {
    assert.ok(paths.includes(expected), `${expected} is copied`);
  }
  assert.ok(!paths.some((p) => p.includes('w2') || p === 'boards/b3'), 'the other workspace stays');
});

test('a doc copy brings its content parts', async () => {
  const clients = setup();
  await run(clients, { kind: 'doc', id: 'd1', apply: true });
  assert.deepEqual([...clients.target.store.keys()].sort(), ['docs/d1', 'docs/d1/content/main']);
});

test('a missing source document is refused', async () => {
  await assert.rejects(run(setup(), { kind: 'board', id: 'nope' }), /boards\/nope does not exist/);
  await assert.rejects(run(setup(), { kind: 'workspace', id: 'nope' }), /does not exist/);
});

test('the source and the target must differ', async () => {
  const db = createFakeFirestore({ database: 'same-db', docs: scratchDocs() });
  await assert.rejects(
    run({ source: db, target: db }, { kind: 'board', id: 'b1', apply: true }),
    /same database/,
  );
  assert.throws(
    () =>
      resolveOptions(parseCliArgs(['--source', 'abc-def', '--target', 'abc-def', '--board', 'b1'])),
    /same database/,
  );
});

test('the legacy database is refused on either side', () => {
  assert.throws(
    () => resolveOptions(parseCliArgs(['--source', LEGACY_DATABASE_ID, '--board', 'b1'])),
    /legacy database/,
  );
  assert.throws(
    () =>
      resolveOptions(
        parseCliArgs(['--source', 'abc-def', '--target', LEGACY_DATABASE_ID, '--board', 'b1']),
      ),
    /legacy database/,
  );
});

test('arguments: exactly one kind, a plain id, the live database is the default target', () => {
  assert.throws(() => resolveOptions(parseCliArgs(['--board', 'b1'])), /--source/);
  assert.throws(() => resolveOptions(parseCliArgs(['--source', 'abc-def'])), /exactly one/);
  assert.throws(
    () => resolveOptions(parseCliArgs(['--source', 'abc-def', '--board', 'b1', '--doc', 'd1'])),
    /exactly one/,
  );
  assert.throws(
    () => resolveOptions(parseCliArgs(['--source', 'abc-def', '--board', '../x'])),
    /plain id/,
  );
  const options = resolveOptions(parseCliArgs(['--source', 'abc-def', '--board', 'b1']));
  assert.equal(options.target, FIRESTORE_DATABASE_ID);
  assert.equal(options.apply, false);
  assert.equal(options.overwrite, false);
  assert.equal(options.project, undefined);
});

test('every log line names the target database', async () => {
  const lines = [];
  const clients = setup({ 'boards/b1/items/i1': { name: 'x', updatedAt: recent } });
  await copySubtree({ ...clients, kind: 'board', id: 'b1', log: (line) => lines.push(line) });
  assert.ok(lines.length > 3);
  for (const line of lines)
    assert.ok(line.includes(`-> fake-project/${FIRESTORE_DATABASE_ID}`), line);
});
