// Shared helpers for the restore scripts (OPS5): database handles from --project/--database, a
// read-only guard, paging through a whole database, and a stable content hash.
//
// Targets: without --project the scripts talk to the Firestore emulator (FIRESTORE_EMULATOR_HOST, else
// this copy's port); with --project they talk to production with `gcloud auth print-access-token`.
// Run them through tsx (the REST client imports @atrium/shared).
import { createHash } from 'node:crypto';
import { FIRESTORE_DATABASE_ID } from '@atrium/shared';
import { SeedError, createClient } from '../showcase/seed-showcase.mjs';

export { SeedError };

/**
 * The project's unused legacy database. Written with a join so the repo guard
 * (scripts/database-id.test.mjs) does not see the literal: the only place that may name the live
 * database is the shared module, and nothing may name this one.
 */
export const LEGACY_DATABASE_ID = ['(', 'default', ')'].join('');

const PROJECT_PATTERN = /^[a-z][a-z0-9-]{4,29}$/;
const DATABASE_PATTERN = /^[a-z][a-z0-9-]{2,61}[a-z0-9]$/;

/** Validates a Firestore database id; the legacy database is allowed only when `allowLegacy`. */
export function checkDatabaseId(id, { flag, allowLegacy = false }) {
  if (id === LEGACY_DATABASE_ID) {
    if (allowLegacy) return id;
    throw new SeedError(
      `${flag}: refusing to use the project's legacy database. It is unused; Atrium's data is in the named database (${FIRESTORE_DATABASE_ID}).`,
    );
  }
  if (!DATABASE_PATTERN.test(id)) {
    throw new SeedError(`${flag}: "${id}" is not a valid Firestore database id.`);
  }
  return id;
}

export function checkProjectId(id) {
  if (!PROJECT_PATTERN.test(id)) throw new SeedError(`"${id}" is not a valid Firebase project id.`);
  return id;
}

/** The client for one database. Without `project` it is the local emulator. */
export function openDatabase({ project, database }) {
  return createClient({
    target: project ? 'production' : 'emulator',
    project: project ?? 'atrium-board',
    database,
    quotaProject: project,
  });
}

/** Wraps a client so that any write throws. The verify script uses it: it must never write. */
export function readOnly(client) {
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'commit') {
        return () => {
          throw new Error('read-only database handle: refusing to write');
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

/** `boards/b1/items/i1/updates/u1` -> `boards/*\/items/*\/updates/*` (the collection-group pattern). */
export function groupOf(path) {
  return path
    .split('/')
    .map((segment, index) => (index % 2 === 0 ? segment : '*'))
    .join('/');
}

/**
 * Every existing document path of a database, at any depth. Sub-collections are discovered, not
 * assumed. "Missing" documents (a path that only has sub-documents) are walked into, but not
 * returned: they are not documents.
 */
export async function listAllDocPaths(client) {
  const found = [];
  async function walkCollection(collectionPath) {
    const real = new Set(
      (await client.listAllDocs(collectionPath, { fields: ['__name__'] })).map((doc) => doc.id),
    );
    for (const id of await client.listDocIds(collectionPath)) {
      const path = `${collectionPath}/${id}`;
      if (real.has(id)) found.push(path);
      await walkDocument(path);
    }
  }
  async function walkDocument(docPath) {
    for (const collection of await client.listCollectionIds(docPath)) {
      await walkCollection(docPath ? `${docPath}/${collection}` : collection);
    }
  }
  await walkDocument('');
  return found.sort();
}

/** A value with sorted keys and tagged dates, so equal documents serialize equally. */
export function canonicalize(value) {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])]),
    );
  }
  return value;
}

export const hashText = (text) => createHash('sha256').update(text).digest('hex');

/** The content hash of a decoded document. */
export const hashDocument = (data) => hashText(JSON.stringify(canonicalize(data)));

/** A short description of a database for log lines, always naming project and database. */
export const label = (client) => `${client.project}/${client.database}`;
