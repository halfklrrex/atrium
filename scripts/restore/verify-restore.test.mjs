// Tests for verify-restore: identical databases pass; a missing document, an extra one and a changed
// field are each reported; counts are right for nested sub-collections; the check never writes.
// Two in-memory databases stand in for the live and the restored one. Run through tsx.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIRESTORE_DATABASE_ID } from '@atrium/shared';
import { createFakeFirestore } from './fake-firestore.mjs';
import { groupOf, LEGACY_DATABASE_ID, listAllDocPaths, readOnly } from './lib.mjs';
import { parseCliArgs, pickSample, resolveOptions, verifyRestore } from './verify-restore.mjs';

const quiet = () => {};
const created = new Date('2026-03-04T05:06:07.123Z');

/** A small tree: a workspace, two boards, items, updates and replies, plus a "missing" parent. */
const fixture = () => ({
  'workspaces/w1': { name: 'Home', ownerId: 'u1' },
  'workspaces/w1/members/u1': { role: 'owner', joinedAt: created },
  'boards/b1': { name: 'Plan', workspaceId: 'w1', columns: [{ id: 'c1', type: 'text' }] },
  'boards/b1/items/i1': { name: 'First', values: { c1: 'x', n: 2 }, createdAt: created },
  'boards/b1/items/i2': { name: 'Second', values: {}, createdAt: created },
  'boards/b1/items/i1/updates/u1': { body: 'hello' },
  'boards/b1/items/i1/updates/u1/replies/r1': { body: 'reply one' },
  'boards/b1/items/i1/updates/u1/replies/r2': { body: 'reply two' },
  'boards/b2': { name: 'Other', workspaceId: 'w1', columns: [] },
  // "boards/ghost" has no document of its own, only a sub-document: it is not a document.
  'boards/ghost/items/g1': { name: 'orphan' },
});

const pair = (mutate) => {
  const source = createFakeFirestore({ database: FIRESTORE_DATABASE_ID, docs: fixture() });
  const target = createFakeFirestore({ database: 'restored', docs: fixture() });
  mutate?.(target);
  return { source, target };
};

const run = (clients, extra = {}) => verifyRestore({ ...clients, log: quiet, ...extra });

test('identical databases pass and nothing is written', async () => {
  const clients = pair();
  const report = await run(clients);
  assert.equal(report.ok, true);
  for (const g of Object.values(report.groups)) {
    assert.deepEqual([g.missing, g.extra, g.changed], [[], [], []]);
  }
  assert.deepEqual(clients.source.commits, []);
  assert.deepEqual(clients.target.commits, []);
});

test('counts are right per collection group, including nested sub-collections', async () => {
  const { groups } = await run(pair());
  const counts = Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, g.source]));
  assert.deepEqual(counts, {
    'workspaces/*': 1,
    'workspaces/*/members/*': 1,
    'boards/*': 2, // b1, b2: the "ghost" parent is not a document
    'boards/*/items/*': 3,
    'boards/*/items/*/updates/*': 1,
    'boards/*/items/*/updates/*/replies/*': 2,
  });
  assert.equal(groups['boards/*/items/*/updates/*/replies/*'].target, 2);
});

test('a missing document is reported and fails the check', async () => {
  const { source, target } = pair((db) => db.store.delete('boards/b1/items/i2'));
  const report = await run({ source, target });
  assert.equal(report.ok, false);
  const items = report.groups['boards/*/items/*'];
  assert.deepEqual(items.missing, ['boards/b1/items/i2']);
  assert.equal([items.source, items.target].join('/'), '3/2');
});

test('an extra document is reported and fails the check', async () => {
  const { source, target } = pair((db) =>
    db.store.set('boards/b2/items/new', {
      data: { name: 'written after the snapshot' },
      updateTime: 'x',
    }),
  );
  const report = await run({ source, target });
  assert.equal(report.ok, false);
  assert.deepEqual(report.groups['boards/*/items/*'].extra, ['boards/b2/items/new']);
});

test('a changed field is reported, a changed timestamp too', async () => {
  const { source, target } = pair((db) => {
    db.store.get('boards/b1/items/i1').data.values.c1 = 'changed';
    db.store.get('boards/b1/items/i2').data.createdAt = new Date('2026-03-04T05:06:07.124Z');
  });
  const report = await run({ source, target });
  assert.equal(report.ok, false);
  assert.deepEqual(report.groups['boards/*/items/*'].changed, [
    'boards/b1/items/i1',
    'boards/b1/items/i2',
  ]);
});

test('key order does not matter, content does', async () => {
  const { source, target } = pair((db) => {
    db.store.get('boards/b1').data = {
      columns: [{ type: 'text', id: 'c1' }],
      workspaceId: 'w1',
      name: 'Plan',
    };
  });
  assert.equal((await run({ source, target })).ok, true);
});

test('the tolerance accepts a few differences per group, no more', async () => {
  const mutate = (db) => {
    db.store.delete('boards/b1/items/i2');
    db.store.set('boards/b2/items/new', { data: { name: 'late' }, updateTime: 'x' });
  };
  assert.equal((await run(pair(mutate), { tolerance: 1 })).ok, true);
  assert.equal((await run(pair(mutate), { tolerance: 0 })).ok, false);
});

test('the sample is limited, deterministic, and only sampled documents are compared', async () => {
  const paths = Array.from({ length: 40 }, (_, i) => `boards/b/items/i${i}`);
  assert.equal(pickSample(paths, 5).length, 5);
  assert.deepEqual(pickSample(paths, 5), pickSample([...paths].reverse(), 5));
  assert.equal(pickSample(paths, Infinity).length, 40);

  // With a sample of 0 a changed field is not looked at (counts and ids still are).
  const { source, target } = pair((db) => {
    db.store.get('boards/b1/items/i1').data.name = 'changed';
  });
  assert.equal((await run({ source, target }, { sample: 0 })).ok, true);
  assert.equal((await run({ source, target }, { sample: Infinity })).ok, false);
});

test('the handles it uses refuse to write', () => {
  const guarded = readOnly(createFakeFirestore());
  assert.throws(() => guarded.commit([{ op: 'delete', path: 'boards/b1' }]), /read-only/);
});

test('listAllDocPaths walks every depth and skips "missing" parents', async () => {
  const paths = await listAllDocPaths(createFakeFirestore({ docs: fixture() }));
  assert.ok(paths.includes('boards/b1/items/i1/updates/u1/replies/r2'));
  assert.ok(paths.includes('boards/ghost/items/g1'));
  assert.ok(!paths.includes('boards/ghost'));
  assert.equal(paths.length, Object.keys(fixture()).length);
  assert.equal(groupOf('boards/b1/items/i1'), 'boards/*/items/*');
});

test('arguments: the target is required, source defaults to the live database, same ids are refused', () => {
  assert.throws(() => resolveOptions(parseCliArgs([])), /--target/);
  const options = resolveOptions(parseCliArgs(['--target', 'atrium-restore-20261201']));
  assert.equal(options.source, FIRESTORE_DATABASE_ID);
  assert.equal(options.project, undefined);
  assert.equal(options.sample, 50);
  assert.throws(
    () => resolveOptions(parseCliArgs(['--source', 'abc-def', '--target', 'abc-def'])),
    /same database/,
  );
  assert.throws(
    () => resolveOptions(parseCliArgs(['--target', 'Not Valid'])),
    /not a valid Firestore database id/,
  );
  assert.throws(
    () => resolveOptions(parseCliArgs(['--target', 'abc-def', '--sample', 'lots'])),
    /--sample/,
  );
  assert.equal(
    resolveOptions(parseCliArgs(['--target', 'abc-def', '--sample', 'all'])).sample,
    Infinity,
  );
  assert.equal(LEGACY_DATABASE_ID.length, 9);
});
