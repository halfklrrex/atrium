// Writes a plan (pictures, boards, counters, items, posts), verifies what landed, and removes an
// import again. Every write is a create (`exists: false`) of a deterministic path, and every path
// written is recorded in a manifest under .private/, so a run can be resumed and undone.
import { ImportError } from './monday-api.mjs';
import { IMPORT_VIA } from './plan.mjs';

/** Writes per commit; well under Firestore's 500. */
export const BATCH = 400;
const ITEM_BATCH = 300;
const GLOBAL_COUNTER = 'counters/items';

/** JSON with sorted keys: Firestore returns map fields in its own order. */
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

const isConflict = (error) => error?.status === 409 || error?.status === 400;
const chunks = (list, size) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, (i + 1) * size),
  );

/** An empty manifest for a target. */
export function newManifest(target) {
  return {
    version: 1,
    target,
    created: {},
    storage: {},
    seqs: {},
    startedAt: new Date().toISOString(),
  };
}

/** True when the document at `path` is the one this import writes there (a resumed run). */
function isOurs(existing, planned, kind) {
  if (!existing) return false;
  if (kind === 'post') return existing.importedFrom === planned.importedFrom;
  if (kind === 'item') return existing.updatedVia === IMPORT_VIA && existing.name === planned.name;
  if (kind === 'board') {
    return (
      existing.workspaceId === planned.workspaceId &&
      existing.createdBy === planned.createdBy &&
      existing.name === planned.name
    );
  }
  if (kind === 'counter') return true;
  return false;
}

/** Creates `docs` in batches; a conflict is checked document by document (ours: skip; else stop). */
async function createAll(client, docs, kind, manifest, save, log) {
  const todo = docs.filter((d) => !manifest.created[d.path]);
  for (const batch of chunks(todo, BATCH)) {
    try {
      await client.commit(
        batch.map((d) => ({
          op: 'set',
          path: d.path,
          data: d.data,
          precondition: { exists: false },
        })),
      );
    } catch (error) {
      if (!isConflict(error)) throw error;
      const rest = [];
      for (const d of batch) {
        const existing = await client.getDoc(d.path);
        if (!existing) rest.push(d);
        else if (isOurs(existing, d.data, kind)) manifest.created[d.path] = true;
        else
          throw new ImportError(
            `${d.path} already exists and was not written by this import. Stopping.`,
          );
      }
      if (rest.length) {
        await client.commit(
          rest.map((d) => ({
            op: 'set',
            path: d.path,
            data: d.data,
            precondition: { exists: false },
          })),
        );
      }
    }
    for (const d of batch) manifest.created[d.path] = true;
    save(manifest);
    log(`  ${kind}s: ${Object.keys(manifest.created).length} documents written so far`);
  }
}

/**
 * Items carry their numbers (`seq` from the account-wide counter, `boardSeq` planned), so the
 * `onItemCreated` trigger leaves them alone and the numbers follow monday's creation order. Each
 * batch reserves its block of `seq` in the same commit, guarded by the counter's update time: a
 * concurrent item create elsewhere makes the commit fail and the batch is numbered again.
 */
async function createItems(client, items, manifest, save, log) {
  const todo = items.filter((i) => !manifest.created[i.path]);
  for (const batch of chunks(todo, ITEM_BATCH)) {
    for (let attempt = 0; ; attempt += 1) {
      const meta = await client.getDocMeta(GLOBAL_COUNTER);
      const last = Number.isInteger(meta?.data?.next) ? meta.data.next : 0;
      const pending = batch.filter((i) => !manifest.created[i.path]);
      if (pending.length === 0) break;
      const writes = pending.map((item, k) => ({
        op: 'set',
        path: item.path,
        data: { ...item.data, seq: last + k + 1 },
        precondition: { exists: false },
      }));
      writes.unshift({
        op: 'set',
        path: GLOBAL_COUNTER,
        data: { next: last + pending.length },
        precondition: meta ? { updateTime: meta.updateTime } : { exists: false },
      });
      try {
        await client.commit(writes);
        pending.forEach((item, k) => {
          manifest.created[item.path] = true;
          manifest.seqs[item.path] = last + k + 1;
        });
        save(manifest);
        break;
      } catch (error) {
        if (!isConflict(error) || attempt >= 8) throw error;
        // Either the counter moved (retry) or an item exists already (a resumed run).
        for (const item of pending) {
          const existing = await client.getDoc(item.path);
          if (!existing) continue;
          if (!isOurs(existing, item.data, 'item')) {
            throw new ImportError(
              `${item.path} already exists and was not written by this import. Stopping.`,
            );
          }
          manifest.created[item.path] = true;
          if (Number.isInteger(existing.seq)) manifest.seqs[item.path] = existing.seq;
        }
        save(manifest);
      }
    }
    log(`  items: ${items.filter((i) => manifest.created[i.path]).length}/${items.length} written`);
  }
}

/**
 * Applies the plan. Order: pictures, boards, board counters, items, updates, replies (a post's item
 * exists before the post; a picture exists before the item that lists it).
 */
export async function applyPlan({
  client,
  storage,
  plan,
  manifest,
  save,
  readFile,
  log = console.log,
}) {
  let uploaded = 0;
  for (const image of plan.images) {
    if (manifest.storage[image.storagePath]) continue;
    if (await storage.upload(image.storagePath, readFile(image.file), image.mimeType))
      uploaded += 1;
    const stat = await storage.stat(image.storagePath);
    if (!stat || stat.size !== image.size) {
      throw new Error(`Picture ${image.storagePath} did not upload correctly.`);
    }
    manifest.storage[image.storagePath] = true;
    save(manifest);
  }
  if (plan.images.length)
    log(`  pictures: ${uploaded} uploaded, ${plan.images.length - uploaded} already there`);
  await createAll(client, plan.boards, 'board', manifest, save, log);
  await createAll(client, plan.counters, 'counter', manifest, save, log);
  // Parents before subitems; then creation order, which is the order the numbers follow.
  const items = [...plan.items].sort(
    (a, b) => Number(a.isSubitem) - Number(b.isSubitem) || a.createdAt - b.createdAt,
  );
  await createItems(client, items, manifest, save, log);
  await createAll(
    client,
    plan.posts.filter((p) => p.kind === 'update'),
    'post',
    manifest,
    save,
    log,
  );
  await createAll(
    client,
    plan.posts.filter((p) => p.kind === 'reply'),
    'post',
    manifest,
    save,
    log,
  );
  manifest.finishedAt = new Date().toISOString();
  save(manifest);
}

/**
 * Re-reads what the import wrote and compares it with the plan: boards, items per board and group,
 * item numbers, posts per item, replies per post and every picture's size. Returns the mismatches
 * (empty: verified).
 */
export async function verifyImport({ client, storage, plan }) {
  const problems = [];
  const planned = new Map(plan.items.map((i) => [i.path, i]));
  for (const board of plan.boards) {
    const stored = await client.getDoc(board.path);
    if (!stored) {
      problems.push(`${board.path} is missing`);
      continue;
    }
    if (stored.columns?.length !== board.data.columns.length)
      problems.push(`${board.path}: column count differs`);
    if (stored.groups?.length !== board.data.groups.length)
      problems.push(`${board.path}: group count differs`);
    const items = await client.listAllDocs(`${board.path}/items`);
    const ours = items.filter((i) => planned.has(`${board.path}/items/${i.id}`));
    const expected = plan.items.filter((i) => i.path.startsWith(`${board.path}/items/`));
    if (ours.length !== expected.length) {
      problems.push(`${board.path}: ${ours.length} of ${expected.length} items found`);
    }
    const seqs = new Set();
    for (const item of ours) {
      const want = planned.get(`${board.path}/items/${item.id}`).data;
      if (item.data.groupId !== want.groupId) problems.push(`item ${item.id}: group differs`);
      if (!Number.isInteger(item.data.seq) || seqs.has(item.data.seq))
        problems.push(`item ${item.id}: seq missing or repeated`);
      seqs.add(item.data.seq);
      if (item.data.boardSeq !== want.boardSeq) problems.push(`item ${item.id}: boardSeq differs`);
      if (stableJson(item.data.values ?? {}) !== stableJson(want.values)) {
        problems.push(`item ${item.id}: values differ`);
      }
      const updates = await client.listAllDocs(`${board.path}/items/${item.id}/updates`);
      if (updates.length !== want.updatesCount) {
        problems.push(`item ${item.id}: ${updates.length} of ${want.updatesCount} updates`);
      }
      for (const update of updates) {
        if ((update.data.repliesCount ?? 0) === 0) continue;
        const replies = await client.listAllDocs(
          `${board.path}/items/${item.id}/updates/${update.id}/replies`,
        );
        if (replies.length !== update.data.repliesCount) {
          problems.push(
            `update ${update.id}: ${replies.length} of ${update.data.repliesCount} replies`,
          );
        }
      }
    }
  }
  for (const image of plan.images) {
    const stat = await storage.stat(image.storagePath);
    if (!stat || stat.size !== image.size)
      problems.push(`picture ${image.storagePath} missing or wrong size`);
  }
  return problems;
}

/** Every document path below `docPath` (sub-collections discovered). */
async function collectTree(client, docPath) {
  const paths = [];
  for (const collection of await client.listCollectionIds(docPath)) {
    for (const id of await client.listDocIds(`${docPath}/${collection}`)) {
      const path = `${docPath}/${collection}/${id}`;
      paths.push(path, ...(await collectTree(client, path)));
    }
  }
  return paths;
}

/**
 * What removing an import deletes: exactly the documents and pictures in its manifest. Documents
 * someone else added under an imported board since (new items, views, activity) are listed as
 * `foreign`; they are deleted only with `includeForeign` (the board can't go without them).
 */
export async function planRemoval({ client, manifest }) {
  const ours = Object.keys(manifest.created);
  const boards = ours.filter((p) => /^boards\/[^/]+$/.test(p));
  const foreign = [];
  for (const board of boards) {
    for (const path of await collectTree(client, board)) {
      if (!manifest.created[path]) foreign.push(path);
    }
  }
  return { documents: ours, pictures: Object.keys(manifest.storage), foreign, boards };
}

export async function applyRemoval({
  client,
  storage,
  manifest,
  removal,
  includeForeign,
  save,
  log = console.log,
}) {
  if (removal.foreign.length && !includeForeign) {
    throw new ImportError(
      `${removal.foreign.length} documents under the imported boards were not written by the import ` +
        '(see the list above). Nothing was deleted. Add --include-later-changes to delete them too.',
    );
  }
  const paths = [...removal.documents, ...(includeForeign ? removal.foreign : [])];
  // Deepest first, so a board goes last.
  paths.sort((a, b) => b.split('/').length - a.split('/').length);
  for (const batch of chunks(paths, BATCH)) {
    await client.commit(batch.map((path) => ({ op: 'delete', path })));
    for (const path of batch) delete manifest.created[path];
    save(manifest);
  }
  for (const path of removal.pictures) {
    await storage.remove(path);
    delete manifest.storage[path];
    save(manifest);
  }
  manifest.removedAt = new Date().toISOString();
  manifest.seqs = {};
  save(manifest);
  log(`  removed ${paths.length} documents and ${removal.pictures.length} pictures`);
}
