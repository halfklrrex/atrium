// A read-only monday.com GraphQL client for the one-off import, and the cached fetch of the boards.
//
// - Queries only: a document that contains a `mutation` or `subscription` operation is refused before
//   anything is sent, so this script can never change monday.
// - The token comes from MONDAY_API_TOKEN or the gitignored `.private/monday-token`. It is only ever
//   put in the Authorization header: never printed, logged, cached or put in an error message.
// - Every call counts against a budget (monday's free plan allows as few as 200 calls a day). The
//   fetch caches each response under `.private/monday-import/cache/`, so a re-run sends nothing.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const MONDAY_API_URL = 'https://api.monday.com/v2';

/** A problem the operator can fix. Printed without a stack. */
export class ImportError extends Error {}

/** The token from the environment or the gitignored file, or an ImportError naming both places. */
export function readMondayToken({ env = process.env, privateDir }) {
  const fromEnv = env.MONDAY_API_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const file = join(privateDir, 'monday-token');
  if (existsSync(file)) {
    const token = readFileSync(file, 'utf8').trim();
    if (token) return token;
  }
  throw new ImportError(
    'No monday API token: set MONDAY_API_TOKEN or put the token in .private/monday-token (gitignored).',
  );
}

/** True when a GraphQL document holds only queries (no mutation or subscription operation). */
export function isReadOnlyQuery(document) {
  const withoutStrings = String(document)
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/#[^\n]*/g, '');
  return !/(^|[\s{}])(mutation|subscription)\b/i.test(withoutStrings);
}

/** Removes the token from a text that might echo it (defense in depth for error messages). */
function scrub(text, token) {
  return token ? String(text).split(token).join('<token>') : String(text);
}

/**
 * @param {object} options
 * @param {string} options.token
 * @param {number} [options.maxCalls]  budget for this run (each HTTP request counts, retries too)
 * @param {string} [options.apiVersion]  sent as `API-Version` when given
 * @param {typeof fetch} [options.fetch]
 * @param {(ms: number) => Promise<void>} [options.sleep]
 */
export function createMondayClient({
  token,
  maxCalls = 30,
  apiVersion,
  fetch: f = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    async query(document, variables = {}) {
      if (!isReadOnlyQuery(document)) {
        throw new ImportError('Refusing to send a monday mutation: this script only reads monday.');
      }
      for (let attempt = 0; ; attempt += 1) {
        if (calls >= maxCalls) {
          throw new ImportError(
            `The monday API call budget (${maxCalls}) is used up. What was fetched is cached; ` +
              'run again later or raise --max-api-calls.',
          );
        }
        calls += 1;
        let response;
        try {
          response = await f(MONDAY_API_URL, {
            method: 'POST',
            headers: {
              authorization: token,
              'content-type': 'application/json',
              ...(apiVersion ? { 'API-Version': apiVersion } : {}),
            },
            body: JSON.stringify({ query: document, variables }),
          });
        } catch (error) {
          throw new ImportError(`monday API request failed: ${scrub(error?.message, token)}`);
        }
        const retryable = response.status === 429 || response.status >= 500;
        if (retryable && attempt < 2) {
          const wait = Number(response.headers?.get?.('retry-after'));
          await sleep(Number.isFinite(wait) && wait > 0 ? Math.min(wait, 60) * 1000 : 5000);
          continue;
        }
        const text = await response.text();
        let body;
        try {
          body = JSON.parse(text);
        } catch {
          throw new ImportError(`monday API answered ${response.status} without JSON.`);
        }
        const errors = body.errors ?? (body.error_message ? [{ message: body.error_message }] : []);
        if (!response.ok || errors.length) {
          const message = errors.map((e) => e.message).join('; ') || `HTTP ${response.status}`;
          throw new ImportError(`monday API error: ${scrub(message, token)}`);
        }
        return body.data;
      }
    },
  };
}

// ---- the fetch ----------------------------------------------------------------------------------

const POST_FIELDS = `id body text_body created_at updated_at creator_id creator { id name }
  assets { id name file_extension file_size public_url }`;
const UPDATE_FIELDS = `${POST_FIELDS} replies { ${POST_FIELDS} }`;
const CELL_FIELDS = 'column_values { id type text value }';
const ITEM_FIELDS = `id name state created_at updated_at creator_id group { id } ${CELL_FIELDS}
  updates(limit: 100) { ${UPDATE_FIELDS} }
  subitems { id name state created_at updated_at creator_id ${CELL_FIELDS} updates(limit: 100) { ${UPDATE_FIELDS} } }`;
/** Updates asked for per item; an item that returns this many gets its next pages fetched. */
export const UPDATES_PAGE = 100;

export const QUERIES = {
  structure: `query ($ids: [ID!]) {
    me { id name }
    boards(ids: $ids) { id name description
      columns { id title type settings width description archived }
      groups { id title color position archived deleted } } }`,
  firstPage: `query ($ids: [ID!], $limit: Int!) {
    boards(ids: $ids) { items_page(limit: $limit) { cursor items { ${ITEM_FIELDS} } } } }`,
  nextPage: `query ($cursor: String!, $limit: Int!) {
    next_items_page(cursor: $cursor, limit: $limit) { cursor items { ${ITEM_FIELDS} } } }`,
  moreUpdates: `query ($ids: [ID!], $page: Int!) {
    items(ids: $ids) { id updates(limit: ${UPDATES_PAGE}, page: $page) { ${UPDATE_FIELDS} } } }`,
  assets: `query ($ids: [ID!]!) { assets(ids: $ids) { id name file_extension file_size public_url } }`,
};

function readJson(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}
function writeJson(file, data) {
  writeFileSync(file, `${JSON.stringify(data, null, 1)}\n`, { mode: 0o600 });
}

/** The monday asset id inside an image address (`.../resources/<id>/...`), or null. */
export function assetIdOf(src) {
  const match = /\/resources\/(\d+)\//.exec(String(src));
  return match ? match[1] : null;
}

/** Every `<img src>` of an HTML body. */
export function imageSources(html) {
  return [...String(html ?? '').matchAll(/<img\b[^>]*?\bsrc\s*=\s*("([^"]*)"|'([^']*)')/gi)].map(
    (m) => (m[2] ?? m[3] ?? '').replace(/&amp;/g, '&'),
  );
}

/** Every post (update and reply) of a fetched item, subitems included. */
export function postsOf(item) {
  const posts = [];
  for (const it of [item, ...(item.subitems ?? [])]) {
    for (const update of it.updates ?? []) posts.push(update, ...(update.replies ?? []));
  }
  return posts;
}

/**
 * Fetches the boards (cached), then downloads every inline picture right away (monday's
 * `public_url` lasts one hour). Returns the snapshot `{ fetchedAt, me, boards, assets, apiCalls }`.
 *
 * @param {object} options
 * @param {ReturnType<typeof createMondayClient>} options.client
 * @param {string[]} options.boardIds
 * @param {string} options.cacheDir
 * @param {number} [options.pageSize]
 * @param {boolean} [options.refetch]  ignore the cache
 * @param {typeof fetch} [options.download]  plain fetch for the pictures (never given the token)
 * @param {(line: string) => void} [options.log]
 */
export async function fetchSnapshot({
  client,
  boardIds,
  cacheDir,
  pageSize = 50,
  refetch = false,
  download = fetch,
  log = () => {},
}) {
  mkdirSync(join(cacheDir, 'assets'), { recursive: true, mode: 0o700 });
  const snapshotFile = join(cacheDir, 'snapshot.json');
  const cached = refetch ? null : readJson(snapshotFile);
  if (
    cached &&
    sameIds(
      cached.boards.map((b) => b.id),
      boardIds,
    )
  ) {
    log(`monday: using the cached fetch from ${cached.fetchedAt} (no API call).`);
    return { ...cached, apiCalls: 0 };
  }

  const cachedStep = (name, run) => async () => {
    const file = join(cacheDir, `${name}.json`);
    const hit = refetch ? null : readJson(file);
    if (hit) return hit;
    const data = await run();
    writeJson(file, data);
    return data;
  };

  const structure = await cachedStep('structure', () =>
    client.query(QUERIES.structure, { ids: boardIds }),
  )();
  const found = new Set(structure.boards.map((b) => String(b.id)));
  const missing = boardIds.filter((id) => !found.has(String(id)));
  if (missing.length) {
    throw new ImportError(`monday has no board ${missing.join(', ')} that this token can read.`);
  }

  const assets = {};
  const boards = [];
  for (const board of structure.boards) {
    const items = [];
    // Pages are cached one by one; a cursor lasts 60 minutes, so an interrupted board restarts.
    let page = refetch ? null : readJson(join(cacheDir, `items-${board.id}-0.json`));
    let n = 0;
    let fresh = !page;
    if (!page) {
      const data = await client.query(QUERIES.firstPage, { ids: [board.id], limit: pageSize });
      page = data.boards[0].items_page;
    }
    for (;;) {
      if (fresh) writeJson(join(cacheDir, `items-${board.id}-${n}.json`), page);
      await downloadPictures(page.items, { client, assets, cacheDir, download, log });
      items.push(...page.items);
      if (!page.cursor) break;
      n += 1;
      const next = refetch ? null : readJson(join(cacheDir, `items-${board.id}-${n}.json`));
      if (next) {
        page = next;
        fresh = false;
        continue;
      }
      const data = await client.query(QUERIES.nextPage, { cursor: page.cursor, limit: pageSize });
      page = data.next_items_page;
      fresh = true;
    }
    // Items with a full page of updates: fetch the rest.
    for (const item of [...items, ...items.flatMap((i) => i.subitems ?? [])]) {
      let pageNo = 1;
      while ((item.updates?.length ?? 0) === UPDATES_PAGE * pageNo) {
        pageNo += 1;
        const extra = await cachedStep(`updates-${item.id}-${pageNo}`, () =>
          client.query(QUERIES.moreUpdates, { ids: [item.id], page: pageNo }),
        )();
        const more = extra.items?.[0]?.updates ?? [];
        item.updates.push(...more);
        await downloadPictures([{ updates: more }], { client, assets, cacheDir, download, log });
        if (more.length < UPDATES_PAGE) break;
      }
    }
    boards.push({ ...board, items });
  }
  await downloadMissingAssets({ client, boards, assets, cacheDir, download, log });

  const snapshot = {
    fetchedAt: new Date().toISOString(),
    me: structure.me,
    boards,
    assets,
  };
  writeJson(snapshotFile, snapshot);
  return { ...snapshot, apiCalls: client.calls };
}

function sameIds(a, b) {
  return a.map(String).sort().join(',') === b.map(String).sort().join(',');
}

const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

async function saveAsset(asset, { assets, cacheDir, download, log }) {
  const id = String(asset.id);
  // The id becomes a file name, so nothing but digits may reach the path.
  if (!/^\d+$/.test(id)) {
    log('monday: a picture with an unexpected id was skipped.');
    return;
  }
  if (assets[id]?.file) return;
  const file = join(cacheDir, 'assets', `${id}.bin`);
  if (!existsSync(file)) {
    try {
      // The public URL is pre-signed: no monday token is sent with it.
      const response = await download(asset.public_url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      writeFileSync(file, Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
    } catch (error) {
      assets[id] = { name: asset.name, error: `download failed (${error.message})` };
      log(`monday: picture ${id} could not be downloaded (${error.message}).`);
      return;
    }
  }
  assets[id] = {
    name: String(asset.name ?? `image-${id}`),
    extension: String(asset.file_extension ?? '')
      .replace(/^\./, '')
      .toLowerCase(),
    declaredMime:
      MIME_BY_EXT[
        String(asset.file_extension ?? '')
          .replace(/^\./, '')
          .toLowerCase()
      ],
    size: readFileSync(file).length,
    file: `assets/${id}.bin`,
  };
}

/** Downloads the inline pictures of these items' posts whose assets came with the posts. */
async function downloadPictures(items, ctx) {
  for (const item of items) {
    for (const post of postsOf(item)) {
      const wanted = new Set(imageSources(post.body).map(assetIdOf).filter(Boolean));
      for (const asset of post.assets ?? []) {
        if (wanted.has(String(asset.id))) await saveAsset(asset, ctx);
      }
    }
  }
}

/** One `assets(ids:)` call per 100 pictures that no post listed (or whose download failed). */
async function downloadMissingAssets({ client, boards, assets, cacheDir, download, log }) {
  const missing = new Set();
  for (const board of boards) {
    for (const item of board.items) {
      for (const post of postsOf(item)) {
        for (const id of imageSources(post.body).map(assetIdOf).filter(Boolean)) {
          if (!assets[id]?.file) missing.add(id);
        }
      }
    }
  }
  const ids = [...missing];
  for (let i = 0; i < ids.length; i += 100) {
    const data = await client.query(QUERIES.assets, { ids: ids.slice(i, i + 100) });
    for (const asset of data.assets ?? []) {
      delete assets[String(asset.id)];
      await saveAsset(asset, { assets, cacheDir, download, log });
    }
  }
}
