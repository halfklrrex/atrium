// In-memory stand-in for the REST client in scripts/showcase/firestore-rest.mjs, for the restore
// script tests. It implements the methods the restore scripts use, with the same semantics that
// matter here: "missing" documents (a path that only has sub-documents) show up in `listDocIds` but
// not in `listAllDocs`, every write gets a growing `updateTime`, and commits honor preconditions.
import { decodeFields, encodeFields } from '../showcase/firestore-rest.mjs';

const parentOf = (path) => path.split('/').slice(0, -1).join('/');
const idOf = (path) => path.split('/').at(-1);
const copy = (data) => decodeFields(encodeFields(data)); // the same round trip the REST client does

/**
 * @param {object} options
 * @param {string} [options.database]  Reported in `describe`/`database`.
 * @param {string} [options.project]
 * @param {Record<string, object>} [options.docs]  Initial documents by path.
 * @param {Record<string, string>} [options.updateTimes]  Initial `updateTime` by path (ISO string).
 */
export function createFakeFirestore({
  database = 'fake',
  project = 'fake-project',
  docs = {},
  updateTimes = {},
} = {}) {
  const store = new Map();
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const tick = () => new Date((clock += 1000)).toISOString();
  for (const [path, data] of Object.entries(docs)) {
    store.set(path, { data: copy(data), updateTime: updateTimes[path] ?? tick() });
  }

  const commits = [];
  const reads = { get: 0, list: 0 };

  /** Paths of every stored document and of every ancestor document ("missing" ones included). */
  const knownPaths = () => {
    const all = new Set();
    for (const path of store.keys()) {
      const segments = path.split('/');
      for (let n = 2; n <= segments.length; n += 2) all.add(segments.slice(0, n).join('/'));
    }
    return all;
  };

  const directChildren = (collectionPath, paths) =>
    [...paths]
      .filter((path) => parentOf(path) === collectionPath)
      .sort()
      .map(idOf);

  return {
    describe: `fake (project ${project}, database ${database})`,
    project,
    database,
    store,
    commits,
    reads,

    async getDoc(path) {
      reads.get += 1;
      const doc = store.get(path);
      return doc ? copy(doc.data) : null;
    },

    async getDocMeta(path) {
      reads.get += 1;
      const doc = store.get(path);
      return doc ? { data: copy(doc.data), updateTime: doc.updateTime } : null;
    },

    async listCollectionIds(docPath) {
      reads.list += 1;
      const depth = docPath ? docPath.split('/').length : 0;
      const ids = new Set();
      for (const path of knownPaths()) {
        const segments = path.split('/');
        if (segments.length !== depth + 2) continue;
        if (docPath && segments.slice(0, depth).join('/') !== docPath) continue;
        ids.add(segments[depth]);
      }
      return [...ids].sort();
    },

    async listDocIds(collectionPath) {
      reads.list += 1;
      return directChildren(collectionPath, knownPaths());
    },

    async listAllDocs(collectionPath) {
      reads.list += 1;
      return directChildren(collectionPath, store.keys()).map((id) => {
        const doc = store.get(`${collectionPath}/${id}`);
        return { id, data: copy(doc.data), updateTime: doc.updateTime };
      });
    },

    async runQuery(collectionPath, where = {}) {
      reads.list += 1;
      return (await this.listAllDocs(collectionPath)).filter((doc) =>
        Object.entries(where).every(([field, value]) => doc.data[field] === value),
      );
    },

    async commit(writes) {
      commits.push(writes.map((w) => ({ ...w })));
      // All or nothing, like the real commit: check every precondition first.
      for (const w of writes) {
        const existing = store.get(w.path);
        const pre = w.precondition;
        if (pre?.exists === true && !existing)
          throw Object.assign(new Error('409'), { status: 409 });
        if (pre?.exists === false && existing)
          throw Object.assign(new Error('409'), { status: 409 });
        if (pre?.updateTime && existing?.updateTime !== pre.updateTime) {
          throw Object.assign(new Error('409'), { status: 409 });
        }
      }
      for (const w of writes) {
        if (w.op === 'delete') store.delete(w.path);
        else if (w.op === 'set') store.set(w.path, { data: copy(w.data), updateTime: tick() });
        else throw new Error(`fake Firestore: unsupported op ${w.op}`);
      }
    },
  };
}
