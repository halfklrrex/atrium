import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFakeClient } from '@atrium/mcp-core/fake-client';
import {
  applyPlan,
  applyRemoval,
  newManifest,
  planRemoval,
  stableJson,
  verifyImport,
} from './apply.mjs';
import { buildPlan } from './plan.mjs';
import { planOptions, snapshot } from './plan.test.mjs';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const readFile = (file) => readFileSync(join(FIXTURES, file));

/** The in-memory Firestore fake plus the two listing calls the remover needs. */
function fakeFirestore(initial = {}) {
  const client = createFakeClient(initial);
  client.listCollectionIds = async (docPath) => {
    const ids = new Set();
    for (const path of client.docs.keys()) {
      if (!path.startsWith(`${docPath}/`)) continue;
      const rest = path.slice(docPath.length + 1).split('/');
      if (rest.length >= 2) ids.add(rest[0]);
    }
    return [...ids];
  };
  client.listDocIds = async (collection) => {
    const ids = new Set();
    for (const path of client.docs.keys()) {
      if (!path.startsWith(`${collection}/`)) continue;
      ids.add(path.slice(collection.length + 1).split('/')[0]);
    }
    return [...ids];
  };
  return client;
}

function fakeStorage() {
  const objects = new Map();
  return {
    objects,
    async upload(path, bytes, contentType) {
      if (objects.has(path)) return false;
      objects.set(path, { size: bytes.length, contentType });
      return true;
    },
    async stat(path) {
      return objects.get(path) ?? null;
    },
    async remove(path) {
      return objects.delete(path);
    },
  };
}

const WORKSPACE = {
  'workspaces/ws1': { name: 'Family', memberIds: ['owner1'], roles: { owner1: 'owner' } },
};
const planned = () => buildPlan(snapshot(), planOptions()).plan;
const quiet = () => {};

test('writes everything, numbers items after the account counter, and verifies', async () => {
  const client = fakeFirestore({ ...WORKSPACE, 'counters/items': { next: 41 } });
  const storage = fakeStorage();
  const plan = planned();
  const manifest = newManifest({});
  await applyPlan({ client, storage, plan, manifest, save: quiet, readFile, log: quiet });
  for (const doc of [...plan.boards, ...plan.counters, ...plan.items, ...plan.posts]) {
    assert.ok(client.docs.has(doc.path), doc.path);
  }
  const seqs = plan.items.map((i) => client.docs.get(i.path).data.seq).sort((a, b) => a - b);
  assert.deepEqual(seqs, [42, 43, 44, 45]);
  assert.equal(client.docs.get('counters/items').data.next, 45);
  assert.equal(storage.objects.size, 1);
  assert.deepEqual(await verifyImport({ client, storage, plan }), []);
  // Every document was a create: nothing was overwritten.
  for (const commit of client.commits) {
    for (const w of commit) {
      if (w.path !== 'counters/items') assert.deepEqual(w.precondition, { exists: false });
    }
  }
});

test('a second run writes nothing; a run that stopped half way resumes without duplicates', async () => {
  const client = fakeFirestore(WORKSPACE);
  const storage = fakeStorage();
  const plan = planned();
  const manifest = newManifest({});
  await applyPlan({ client, storage, plan, manifest, save: quiet, readFile, log: quiet });
  const commits = client.commits.length;
  await applyPlan({ client, storage, plan, manifest, save: quiet, readFile, log: quiet });
  assert.equal(client.commits.length, commits);

  // A fresh manifest (as if it was lost after the writes): conflicts are recognised as ours.
  const lost = newManifest({});
  await applyPlan({ client, storage, plan, manifest: lost, save: quiet, readFile, log: quiet });
  assert.equal(Object.keys(lost.created).length, Object.keys(manifest.created).length);
  assert.equal(client.docs.get('counters/items').data.next, 4);
  assert.deepEqual(await verifyImport({ client, storage, plan }), []);
});

test('a concurrent item create elsewhere moves the counter: the batch is renumbered', async () => {
  const client = fakeFirestore({ ...WORKSPACE, 'counters/items': { next: 10 } });
  const commit = client.commit.bind(client);
  let raced = false;
  client.commit = async (writes) => {
    if (!raced && writes.some((w) => w.path === 'counters/items')) {
      raced = true;
      await commit([{ op: 'set', path: 'counters/items', data: { next: 11 } }]); // someone else's item
    }
    return commit(writes);
  };
  const plan = planned();
  await applyPlan({
    client,
    storage: fakeStorage(),
    plan,
    manifest: newManifest({}),
    save: quiet,
    readFile,
    log: quiet,
  });
  const seqs = plan.items.map((i) => client.docs.get(i.path).data.seq).sort((a, b) => a - b);
  assert.deepEqual(seqs, [12, 13, 14, 15]);
});

test('a document the import did not write at a planned path stops the run', async () => {
  const plan = planned();
  const post = plan.posts[0];
  const client = fakeFirestore({ ...WORKSPACE, [post.path]: { content: 'someone else' } });
  await assert.rejects(
    applyPlan({
      client,
      storage: fakeStorage(),
      plan,
      manifest: newManifest({}),
      save: quiet,
      readFile,
      log: quiet,
    }),
    /not written by this import/,
  );
});

test('verification notices a missing post and a changed value', async () => {
  const client = fakeFirestore(WORKSPACE);
  const storage = fakeStorage();
  const plan = planned();
  await applyPlan({
    client,
    storage,
    plan,
    manifest: newManifest({}),
    save: quiet,
    readFile,
    log: quiet,
  });
  client.docs.delete(plan.posts[0].path);
  const item = client.docs.get(plan.items[0].path);
  item.data.values = {};
  const problems = await verifyImport({ client, storage, plan });
  assert.ok(problems.some((p) => p.includes('updates')));
  assert.ok(problems.some((p) => p.includes('values differ')));
});

test('removal deletes exactly what the import wrote; later changes block it unless included', async () => {
  const client = fakeFirestore({
    ...WORKSPACE,
    'boards/other': { name: 'Keep me' },
    'counters/items': { next: 3 },
  });
  const storage = fakeStorage();
  storage.objects.set('boards/other/items/x/description/y', { size: 1 });
  const plan = planned();
  const manifest = newManifest({});
  await applyPlan({ client, storage, plan, manifest, save: quiet, readFile, log: quiet });
  const later = `${plan.boards[0].path}/views/v1`;
  await client.commit([{ op: 'set', path: later, data: { name: 'My view' } }]);

  const removal = await planRemoval({ client, manifest });
  assert.deepEqual(removal.foreign, [later]);
  await assert.rejects(
    applyRemoval({
      client,
      storage,
      manifest,
      removal,
      includeForeign: false,
      save: quiet,
      log: quiet,
    }),
    /Nothing was deleted/,
  );
  assert.ok(client.docs.has(plan.boards[0].path));

  await applyRemoval({
    client,
    storage,
    manifest,
    removal,
    includeForeign: true,
    save: quiet,
    log: quiet,
  });
  assert.deepEqual([...client.docs.keys()].sort(), [
    'boards/other',
    'counters/items',
    'workspaces/ws1',
  ]);
  assert.deepEqual([...storage.objects.keys()], ['boards/other/items/x/description/y']);
  assert.deepEqual(manifest.created, {});
});

test('stableJson ignores key order', () => {
  assert.equal(
    stableJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } }),
    stableJson({ a: { c: null, d: [1, { x: 1, y: 2 }] }, b: 1 }),
  );
});
