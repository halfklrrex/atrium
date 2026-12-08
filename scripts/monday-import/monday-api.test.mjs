import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ImportError,
  QUERIES,
  UPDATES_PAGE,
  assetIdOf,
  createMondayClient,
  fetchSnapshot,
  imageSources,
  isReadOnlyQuery,
  readMondayToken,
} from './monday-api.mjs';

const TOKEN = 'fake-token-abc123';
const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
});

test('only queries go out: mutations and subscriptions are refused before sending', async () => {
  assert.equal(isReadOnlyQuery(QUERIES.structure), true);
  assert.equal(isReadOnlyQuery('query { boards { name } } # mutation in a comment'), true);
  assert.equal(isReadOnlyQuery('query { items(name: "mutation") { id } }'), true);
  assert.equal(isReadOnlyQuery('mutation { delete_board(board_id: 1) { id } }'), false);
  assert.equal(isReadOnlyQuery('query A { me { id } } mutation B { x }'), false);
  assert.equal(isReadOnlyQuery('subscription { x }'), false);
  let sent = 0;
  const client = createMondayClient({
    token: TOKEN,
    fetch: async () => (sent++, json(200, { data: {} })),
  });
  await assert.rejects(
    client.query('mutation { create_item(board_id: 1, item_name: "x") { id } }'),
    ImportError,
  );
  assert.equal(sent, 0);
});

test('the token goes only into the Authorization header and never into an error', async () => {
  const seen = [];
  const client = createMondayClient({
    token: TOKEN,
    fetch: async (url, init) => {
      seen.push({ url, init });
      return json(200, { errors: [{ message: `Not authenticated: ${TOKEN}` }] });
    },
  });
  const error = await client.query(QUERIES.structure, { ids: ['1'] }).catch((e) => e);
  assert.ok(error instanceof ImportError);
  assert.ok(!error.message.includes(TOKEN));
  assert.equal(seen[0].init.headers.authorization, TOKEN);
  assert.ok(!seen[0].url.includes(TOKEN));
  assert.ok(!seen[0].init.body.includes(TOKEN));
});

test('the call budget stops the run, retries count against it', async () => {
  let n = 0;
  const client = createMondayClient({
    token: TOKEN,
    maxCalls: 2,
    sleep: async () => {},
    fetch: async () => (n++, json(429, {})),
  });
  await assert.rejects(client.query('query { me { id } }'), /budget/);
  assert.equal(n, 2);
  assert.equal(client.calls, 2);
});

test('the token is read from the environment or the private file, else a clear error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'monday-token-'));
  try {
    assert.equal(readMondayToken({ env: { MONDAY_API_TOKEN: ' t1 ' }, privateDir: dir }), 't1');
    assert.throws(() => readMondayToken({ env: {}, privateDir: dir }), /MONDAY_API_TOKEN/);
    writeFileSync(join(dir, 'monday-token'), 't2\n');
    assert.equal(readMondayToken({ env: {}, privateDir: dir }), 't2');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('image sources and asset ids', () => {
  assert.deepEqual(
    imageSources(
      '<p><img alt="a" src="https://x/resources/12/a.png?x=1&amp;y=2"><IMG src=\'b\'></p>',
    ),
    ['https://x/resources/12/a.png?x=1&y=2', 'b'],
  );
  assert.equal(assetIdOf('https://t.monday.com/protected_static/1/resources/345/f.png'), '345');
  assert.equal(assetIdOf('https://example.com/a.png'), null);
});

const post = (id, body = '<p>hi</p>', extra = {}) => ({
  id: String(id),
  body,
  text_body: 'hi',
  created_at: '2026-10-01T00:00:00Z',
  replies: [],
  assets: [],
  ...extra,
});
const item = (id, updates = []) => ({
  id: String(id),
  name: `Item ${id}`,
  state: 'active',
  group: { id: 'g' },
  column_values: [],
  updates,
  subitems: [],
});

function fakeMonday({ items, extraUpdates = [], assetsById = {} }) {
  const calls = [];
  const fetch = async (url, init) => {
    const { query, variables } = JSON.parse(init.body);
    calls.push(
      query.trim().split(/\s/)[0] +
        (query.includes('next_items_page')
          ? ':next'
          : query.includes('items_page')
            ? ':first'
            : query.includes('assets(ids')
              ? ':assets'
              : query.includes('items(ids')
                ? ':updates'
                : ':structure'),
    );
    if (query.includes('me {')) {
      return json(200, {
        data: {
          me: { id: '1', name: 'Avery Quinn' },
          boards: [{ id: '10', name: 'B', columns: [], groups: [] }],
        },
      });
    }
    if (query.includes('next_items_page')) {
      return json(200, {
        data: { next_items_page: { cursor: null, items: items.slice(variables.limit) } },
      });
    }
    if (query.includes('items_page')) {
      return json(200, {
        data: {
          boards: [
            {
              items_page: {
                cursor: items.length > variables.limit ? 'c1' : null,
                items: items.slice(0, variables.limit),
              },
            },
          ],
        },
      });
    }
    if (query.includes('items(ids')) {
      return json(200, { data: { items: [{ id: variables.ids[0], updates: extraUpdates }] } });
    }
    if (query.includes('assets(ids')) {
      return json(200, {
        data: { assets: variables.ids.map((id) => assetsById[id]).filter(Boolean) },
      });
    }
    throw new Error('unexpected query');
  };
  return { fetch, calls };
}

test('fetch: pages, extra update pages, pictures downloaded at once, everything cached', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'monday-cache-'));
  try {
    const many = Array.from({ length: UPDATES_PAGE }, (_, i) => post(1000 + i));
    const withPicture = post(
      5,
      '<p><img src="https://t.monday.com/protected_static/1/resources/77/p.png"></p>',
      {
        assets: [
          {
            id: '77',
            name: 'p.png',
            file_extension: 'png',
            file_size: 3,
            public_url: 'https://files.example.com/77',
          },
        ],
      },
    );
    const orphanPicture = post(
      6,
      '<p><img src="https://t.monday.com/protected_static/1/resources/88/q.png"></p>',
    );
    const items = [item(1, many), item(2, [withPicture]), item(3, [orphanPicture])];
    const monday = fakeMonday({
      items,
      extraUpdates: [post(2000)],
      assetsById: {
        88: {
          id: '88',
          name: 'q.png',
          file_extension: 'png',
          file_size: 3,
          public_url: 'https://files.example.com/88',
        },
      },
    });
    const downloads = [];
    const download = async (url, init) => {
      downloads.push({ url, init });
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
    };
    const client = createMondayClient({ token: TOKEN, fetch: monday.fetch });
    const snapshot = await fetchSnapshot({
      client,
      boardIds: ['10'],
      cacheDir: dir,
      pageSize: 2,
      download,
    });
    assert.deepEqual(monday.calls, [
      'query:structure',
      'query:first',
      'query:next',
      'query:updates',
      'query:assets',
    ]);
    assert.equal(snapshot.boards[0].items.length, 3);
    assert.equal(snapshot.boards[0].items[0].updates.length, UPDATES_PAGE + 1);
    assert.deepEqual(Object.keys(snapshot.assets).sort(), ['77', '88']);
    assert.equal(snapshot.assets['77'].size, 3);
    // Pictures are fetched from their pre-signed URL without any credentials.
    assert.ok(downloads.every((d) => !JSON.stringify(d.init ?? {}).includes(TOKEN)));
    assert.ok(
      !readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .some((f) => readFileSync(join(dir, f), 'utf8').includes(TOKEN)),
    );

    // A second run sends nothing.
    const again = createMondayClient({
      token: TOKEN,
      fetch: async () => assert.fail('no call expected'),
    });
    const cached = await fetchSnapshot({
      client: again,
      boardIds: ['10'],
      cacheDir: dir,
      download,
    });
    assert.equal(cached.apiCalls, 0);
    assert.equal(cached.boards[0].items.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fetch: a board the token cannot read is a clear error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'monday-cache-'));
  try {
    const monday = fakeMonday({ items: [] });
    const client = createMondayClient({ token: TOKEN, fetch: monday.fetch });
    await assert.rejects(
      fetchSnapshot({ client, boardIds: ['10', '11'], cacheDir: dir }),
      /no board 11/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
