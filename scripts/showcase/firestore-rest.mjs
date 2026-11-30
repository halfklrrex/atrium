// A tiny Firestore REST client: no SDK, no service-account key, no ADC.
//
// - Emulator: `http://<FIRESTORE_EMULATOR_HOST>` with the emulator's `Bearer owner` token (it
//   bypasses security rules, like the Admin SDK does).
// - Production: `https://firestore.googleapis.com` with `gcloud auth print-access-token`.
//
// It talks to Atrium's named Firestore database (`FIRESTORE_DATABASE_ID` in @atrium/shared) unless told otherwise.
//
// It only does what the seed script needs: get, list, list sub-collections, and batched commits.

import { FIRESTORE_DATABASE_ID } from '@atrium/shared';

const SERVER_ERRORS = new Set([429, 500, 502, 503, 504]);

const SIMPLE_SEGMENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A dotted field path (`values.abc-1`) as an `updateMask` wants it: odd segments in backticks. */
export function maskPath(dotted) {
  return dotted
    .split('.')
    .map((segment) =>
      SIMPLE_SEGMENT.test(segment) ? segment : `\`${segment.replace(/[\\`]/g, '\\$&')}\``,
    )
    .join('.');
}

/** Puts `encoded` at the dotted path of a REST `fields` object, creating the maps on the way. */
function setNestedField(fields, dotted, encoded) {
  const segments = dotted.split('.');
  let level = fields;
  for (const segment of segments.slice(0, -1)) {
    level[segment] ??= { mapValue: { fields: {} } };
    level = level[segment].mapValue.fields;
  }
  level[segments.at(-1)] = encoded;
}

/** JS value -> Firestore REST `Value`. Anything with `toMillis()` (or a Date) becomes a timestamp. */
export function encodeValue(value) {
  if (value === null) return { nullValue: null };
  switch (typeof value) {
    case 'string':
      return { stringValue: value };
    case 'boolean':
      return { booleanValue: value };
    case 'number':
      if (!Number.isFinite(value)) throw new Error(`Cannot store ${value} in Firestore`);
      return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
    case 'object': {
      if (value instanceof Date) return { timestampValue: value.toISOString() };
      if (typeof value.toMillis === 'function') {
        return { timestampValue: new Date(value.toMillis()).toISOString() };
      }
      if (Array.isArray(value)) return { arrayValue: { values: value.map(encodeValue) } };
      return { mapValue: { fields: encodeFields(value) } };
    }
    default:
      throw new Error(`Cannot encode a ${typeof value} for Firestore`);
  }
}

/** Plain object -> REST `fields`. `undefined` properties are skipped, like the SDKs do. */
export function encodeFields(object) {
  const fields = {};
  for (const [key, value] of Object.entries(object)) {
    if (value === undefined) continue;
    fields[key] = encodeValue(value);
  }
  return fields;
}

/** Firestore REST `Value` -> JS value (timestamps become `Date`). */
export function decodeValue(value) {
  if ('nullValue' in value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return new Date(value.timestampValue);
  if ('arrayValue' in value) return (value.arrayValue.values ?? []).map(decodeValue);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields ?? {});
  if ('referenceValue' in value) return value.referenceValue;
  if ('geoPointValue' in value) return value.geoPointValue;
  if ('bytesValue' in value) return value.bytesValue;
  throw new Error(`Unknown Firestore value: ${JSON.stringify(value)}`);
}

export function decodeFields(fields) {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, decodeValue(v)]));
}

/**
 * @param {object} options
 * @param {string} options.origin       `http://127.0.0.1:8080` or `https://firestore.googleapis.com`.
 * @param {string} options.project      Firebase project id.
 * @param {() => Promise<string>|string} options.getToken  Bearer token provider.
 * @param {string} [options.quotaProject]  Sent as `x-goog-user-project` (user credentials need one).
 * @param {string} [options.database]   Firestore database id; defaults to `FIRESTORE_DATABASE_ID`.
 * @param {typeof fetch} [options.fetch]
 */
export function createFirestoreRest({
  origin,
  project,
  getToken,
  quotaProject,
  database = FIRESTORE_DATABASE_ID,
  fetch: f = fetch,
}) {
  const root = `projects/${project}/databases/${database}/documents`;
  const base = `${origin}/v1/${root}`;

  async function request(method, url, body) {
    const token = await getToken();
    for (let attempt = 0; ; attempt += 1) {
      const response = await f(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...(quotaProject ? { 'x-goog-user-project': quotaProject } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.ok) return response.status === 204 ? {} : response.json();
      if (response.status === 404) return null;
      if (SERVER_ERRORS.has(response.status) && attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
        continue;
      }
      const text = await response.text();
      throw Object.assign(
        new Error(`Firestore ${method} ${url.replace(origin, '')} -> ${response.status}: ${text}`),
        { status: response.status },
      );
    }
  }

  const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

  return {
    describe: `${origin} (project ${project}, database ${database})`,
    project,
    database,

    /** The decoded fields of a document, or `null` when it does not exist. */
    async getDoc(path) {
      const doc = await request('GET', `${base}/${encodePath(path)}`);
      return doc ? decodeFields(doc.fields ?? {}) : null;
    },

    /**
     * A document with its `updateTime` (for a precondition on a later commit), or `null` when it
     * does not exist.
     */
    async getDocMeta(path) {
      const doc = await request('GET', `${base}/${encodePath(path)}`);
      return doc ? { data: decodeFields(doc.fields ?? {}), updateTime: doc.updateTime } : null;
    },

    /** Ids of the documents in a collection, including "missing" ones that only have sub-documents. */
    async listDocIds(collectionPath) {
      const ids = [];
      let pageToken = '';
      do {
        const query = new URLSearchParams({
          pageSize: '300',
          showMissing: 'true',
          'mask.fieldPaths': '__name__',
        });
        if (pageToken) query.set('pageToken', pageToken);
        const page = await request('GET', `${base}/${encodePath(collectionPath)}?${query}`);
        for (const doc of page?.documents ?? []) ids.push(doc.name.split('/').at(-1));
        pageToken = page?.nextPageToken ?? '';
      } while (pageToken);
      return ids;
    },

    /** Decoded documents (with ids) of a collection. Only for small collections (discovery). */
    async listDocs(collectionPath, pageSize = 100) {
      const page = await request(
        'GET',
        `${base}/${encodePath(collectionPath)}?pageSize=${pageSize}`,
      );
      return (page?.documents ?? []).map((doc) => ({
        id: doc.name.split('/').at(-1),
        data: decodeFields(doc.fields ?? {}),
      }));
    },

    /**
     * Every document of a collection (all pages), decoded, with ids. `fields` limits which fields
     * come back (a field mask), so a scan of big documents stays cheap.
     */
    async listAllDocs(collectionPath, { fields } = {}) {
      const docs = [];
      let pageToken = '';
      do {
        const query = new URLSearchParams({ pageSize: '300' });
        for (const field of fields ?? []) query.append('mask.fieldPaths', field);
        if (pageToken) query.set('pageToken', pageToken);
        const page = await request('GET', `${base}/${encodePath(collectionPath)}?${query}`);
        for (const doc of page?.documents ?? []) {
          docs.push({
            id: doc.name.split('/').at(-1),
            data: decodeFields(doc.fields ?? {}),
            updateTime: doc.updateTime,
          });
        }
        pageToken = page?.nextPageToken ?? '';
      } while (pageToken);
      return docs;
    },

    /**
     * Documents of a collection (top-level, or nested such as `boards/b1/items`) matching every
     * filter (AND), decoded, with ids and `updateTime`. `where` is `{ field: value }` for equality,
     * `{ field: { arrayContains: value } }` for an array membership test (`memberIds` array-contains
     * uid) or `{ field: { arrayContainsAny: [values] } }` (at most 30 values). `options`: `limit`,
     * and `orderBy: { field, direction: 'asc' | 'desc' }`, which is only allowed without filters so
     * no composite index is ever needed.
     */
    async runQuery(collectionPath, where = {}, options = {}) {
      const segments = collectionPath.split('/');
      const collectionId = segments.at(-1);
      const parent = segments.slice(0, -1).join('/');
      const { limit, orderBy } = options;
      if (orderBy && Object.keys(where).length > 0) {
        throw new Error('runQuery: orderBy is only supported without filters (it needs an index)');
      }
      const filters = Object.entries(where).map(([field, condition]) => {
        const isObject = condition !== null && typeof condition === 'object';
        if (isObject && 'arrayContainsAny' in condition) {
          if (
            !Array.isArray(condition.arrayContainsAny) ||
            condition.arrayContainsAny.length === 0 ||
            condition.arrayContainsAny.length > 30
          ) {
            throw new Error('runQuery: arrayContainsAny takes 1 to 30 values');
          }
          return {
            fieldFilter: {
              field: { fieldPath: field },
              op: 'ARRAY_CONTAINS_ANY',
              value: encodeValue(condition.arrayContainsAny),
            },
          };
        }
        const contains = isObject && 'arrayContains' in condition;
        return {
          fieldFilter: {
            field: { fieldPath: field },
            op: contains ? 'ARRAY_CONTAINS' : 'EQUAL',
            value: encodeValue(contains ? condition.arrayContains : condition),
          },
        };
      });
      const structuredQuery = {
        from: [{ collectionId }],
        ...(filters.length > 0 ? { where: { compositeFilter: { op: 'AND', filters } } } : {}),
        ...(orderBy
          ? {
              orderBy: [
                {
                  field: { fieldPath: orderBy.field },
                  direction: orderBy.direction === 'desc' ? 'DESCENDING' : 'ASCENDING',
                },
              ],
            }
          : {}),
        ...(limit === undefined ? {} : { limit }),
      };
      const url = parent ? `${base}/${encodePath(parent)}:runQuery` : `${base}:runQuery`;
      const rows = (await request('POST', url, { structuredQuery })) ?? [];
      return rows
        .filter((row) => row.document)
        .map((row) => ({
          id: row.document.name.split('/').at(-1),
          data: decodeFields(row.document.fields ?? {}),
          updateTime: row.document.updateTime,
        }));
    },

    /** Sub-collection ids of a document; an empty path lists the database's root collections. */
    async listCollectionIds(docPath) {
      const ids = [];
      let pageToken = '';
      do {
        const parent = docPath ? `${base}/${encodePath(docPath)}` : base;
        const page = await request('POST', `${parent}:listCollectionIds`, {
          pageSize: 100,
          ...(pageToken ? { pageToken } : {}),
        });
        ids.push(...(page?.collectionIds ?? []));
        pageToken = page?.nextPageToken ?? '';
      } while (pageToken);
      return ids;
    },

    /**
     * Apply writes in one atomic commit: `{op: 'set', path, data}` replaces the whole document,
     * `{op: 'delete', path}` removes it, and `{op: 'patch', path, data}` changes only the top-level
     * fields in `data` of a document that must already exist (nothing else is touched or created).
     * Any write may carry `precondition` (`{ exists: boolean }` or `{ updateTime }`, from
     * `getDocMeta` / `listAllDocs`): the whole commit then fails with an error whose `status` is
     * 409 (or 400) when it no longer holds. Without one, `patch` requires the document to exist.
     * Callers keep each commit under 500 writes.
     */
    async commit(writes) {
      if (writes.length === 0) return;
      const body = {
        writes: writes.map((w) => {
          if (w.op === 'delete') return { delete: `${root}/${w.path}` };
          if (w.op === 'update') {
            // Field-path update of an existing document: `set` is `{ 'values.col': value }`,
            // `remove` lists dotted paths to delete, `increment` is `{ field: n }`.
            const fields = {};
            const fieldPaths = [];
            for (const [path, value] of Object.entries(w.set ?? {})) {
              setNestedField(fields, path, encodeValue(value));
              fieldPaths.push(maskPath(path));
            }
            for (const path of w.remove ?? []) fieldPaths.push(maskPath(path));
            const increments = Object.entries(w.increment ?? {});
            // `serverTimestamp` lists dotted paths set to the commit's server time.
            const transforms = [
              ...increments.map(([field, by]) => ({
                fieldPath: maskPath(field),
                increment: { integerValue: String(by) },
              })),
              ...(w.serverTimestamp ?? []).map((field) => ({
                fieldPath: maskPath(field),
                setToServerValue: 'REQUEST_TIME',
              })),
            ];
            return {
              update: { name: `${root}/${w.path}`, fields },
              updateMask: { fieldPaths },
              ...(transforms.length > 0 ? { updateTransforms: transforms } : {}),
              currentDocument: w.precondition ?? { exists: true },
            };
          }
          if (w.op === 'patch') {
            return {
              update: { name: `${root}/${w.path}`, fields: encodeFields(w.data) },
              updateMask: { fieldPaths: Object.keys(w.data) },
              currentDocument: w.precondition ?? { exists: true },
            };
          }
          return {
            update: { name: `${root}/${w.path}`, fields: encodeFields(w.data) },
            ...(w.precondition ? { currentDocument: w.precondition } : {}),
          };
        }),
      };
      const result = await request('POST', `${origin}/v1/${root}:commit`, body);
      if (result === null)
        throw new Error(`Firestore commit failed: project "${project}" not found`);
    },
  };
}
