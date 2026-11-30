// The optional `requestId` of the create tools (MCP audit gap G17), against the in-memory Firestore
// and the in-memory idempotency store. Nothing touches production.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { createFakeClient } from './fake-client.mjs';
import { createService } from './service.mjs';
import { memoryIdempotencyStore, REQUEST_ID_PATTERN } from './service/idempotency.mjs';
import { REQUEST_ID_TOOLS, defineTools } from './tools.mjs';

const WS = 'w1';
const ME = 'user-me';
let clock = new Date('2026-11-01T10:00:00Z').getTime();
const now = () => new Date(clock);

function setup({ store = memoryIdempotencyStore(), uid = ME } = {}) {
  const client = createFakeClient({
    [`workspaces/${WS}`]: {
      name: 'Home',
      ownerId: ME,
      roles: { [ME]: 'owner' },
      memberIds: [ME],
    },
    [`users/${ME}`]: { displayName: 'Avery Quinn' },
    'boards/b1': {
      workspaceId: WS,
      state: 'active',
      kind: 'private',
      access: { [ME]: 'owner' },
      accessUids: [ME],
      position: 'a0',
      folderId: null,
      name: 'Plan',
      description: '',
      columns: [{ id: 'note', type: 'text', title: 'Note', position: 'a0', settings: {} }],
      subitemColumns: [],
      groups: [{ id: 'g1', title: 'Todo', color: '#579bfc', position: 'a0' }],
    },
  });
  const service = createService({
    client,
    actor: { uid, workspaceFilter: null },
    now,
    ...(store ? { idempotency: store } : {}),
  });
  const tools = Object.fromEntries(defineTools(service).map((t) => [t.name, t]));
  return { client, store, tools, call: (name, args) => tools[name].run(args) };
}

const itemCount = (client) =>
  [...client.docs.keys()].filter((k) => k.startsWith('boards/b1/items/')).length;

test('create tools accept a requestId and say so in their description', () => {
  const { tools } = setup();
  for (const name of REQUEST_ID_TOOLS) {
    assert.ok(tools[name], `${name} is registered`);
    const field = tools[name].inputSchema.requestId;
    assert.ok(field instanceof z.ZodType, name);
    assert.equal(field.safeParse('short').success, false, name);
    assert.equal(field.safeParse('has space!!').success, false, name);
    assert.equal(field.safeParse('abc_DEF-123').success, true, name);
    assert.equal(field.safeParse(undefined).success, true, name);
    assert.match(tools[name].description, /requestId/, name);
  }
  assert.match('abc_DEF-123', REQUEST_ID_PATTERN);
  // Other tools are untouched.
  assert.equal('requestId' in tools.atrium_update_item.inputSchema, false);
});

test('a repeat with the same requestId returns the first result and writes once', async () => {
  const { client, call } = setup();
  const args = { boardId: 'b1', items: [{ name: 'Write spec' }], requestId: 'req-create-1' };
  const first = await call('atrium_create_items', args);
  assert.equal(first.replayed, undefined);
  assert.equal(itemCount(client), 1);
  const second = await call('atrium_create_items', args);
  assert.equal(second.replayed, true);
  assert.deepEqual({ ...second, replayed: undefined }, { ...first, replayed: undefined });
  assert.equal(itemCount(client), 1);
});

test('the same requestId with different arguments is refused and writes nothing', async () => {
  const { client, call } = setup();
  await call('atrium_create_items', {
    boardId: 'b1',
    items: [{ name: 'One' }],
    requestId: 'req-create-2',
  });
  await assert.rejects(
    call('atrium_create_items', {
      boardId: 'b1',
      items: [{ name: 'Two' }],
      requestId: 'req-create-2',
    }),
    /different arguments/,
  );
  // The same id on another tool is a different request too.
  await assert.rejects(
    call('atrium_add_group', { boardId: 'b1', title: 'X', requestId: 'req-create-2' }),
    /different arguments/,
  );
  assert.equal(itemCount(client), 1);
});

test('argument key order does not matter, and requestId is not part of the hash', async () => {
  const { client, call } = setup();
  const a = await call('atrium_create_items', {
    boardId: 'b1',
    items: [{ name: 'Same', group: 'g1' }],
    requestId: 'req-order-1',
  });
  const b = await call('atrium_create_items', {
    requestId: 'req-order-1',
    items: [{ group: 'g1', name: 'Same' }],
    boardId: 'b1',
  });
  assert.equal(b.replayed, true);
  assert.equal(a.replayed, undefined);
  assert.equal(itemCount(client), 1);
});

test('requestIds are per user', async () => {
  const store = memoryIdempotencyStore();
  const mine = setup({ store });
  await mine.call('atrium_add_group', { boardId: 'b1', title: 'Later', requestId: 'shared-key-1' });
  assert.deepEqual([...store.records.keys()], [`${ME}_mcp:shared-key-1`]);
  // Another user with the same key has their own record (here the call itself is refused, and the
  // refused call leaves no record behind).
  const other = setup({ store, uid: 'user-other' });
  await assert.rejects(
    other.call('atrium_add_group', { boardId: 'b1', title: 'Later', requestId: 'shared-key-1' }),
  );
  assert.deepEqual([...store.records.keys()], [`${ME}_mcp:shared-key-1`]);
});

test('a failed call is not stored, so the same requestId may retry', async () => {
  const { store, client, call } = setup();
  await assert.rejects(
    call('atrium_create_items', {
      boardId: 'nope',
      items: [{ name: 'A' }],
      requestId: 'req-fail-1',
    }),
  );
  assert.equal(store.records.size, 0);
  const ok = await call('atrium_create_items', {
    boardId: 'b1',
    items: [{ name: 'A' }],
    requestId: 'req-fail-1',
  });
  assert.equal(ok.replayed, undefined);
  assert.equal(itemCount(client), 1);
});

test('a twin still running is turned away; the first call finishes once', async () => {
  const { client, call, store } = setup();
  const args = { boardId: 'b1', items: [{ name: 'Slow' }], requestId: 'req-race-001' };
  const results = await Promise.allSettled([
    call('atrium_create_items', args),
    call('atrium_create_items', args),
  ]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  const refused = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1);
  assert.equal(refused.length, 1);
  assert.match(refused[0].reason.message, /still running/);
  assert.equal(itemCount(client), 1);
  assert.equal([...store.records.values()][0].state, 'done');
});

test('records expire: after the TTL the same requestId runs again', async () => {
  const { client, call } = setup();
  const args = { boardId: 'b1', items: [{ name: 'Daily' }], requestId: 'req-expire-1' };
  await call('atrium_create_items', args);
  clock += 24 * 60 * 60 * 1000 + 1;
  const again = await call('atrium_create_items', args);
  assert.equal(again.replayed, undefined);
  assert.equal(itemCount(client), 2);
});

test('a pending marker whose lease ran out (a crashed call) lets the retry run', async () => {
  const store = memoryIdempotencyStore();
  assert.equal((await store.begin('u_mcp:crash-key-1', 'h', clock)).kind, 'run');
  assert.equal((await store.begin('u_mcp:crash-key-1', 'h', clock + 1000)).kind, 'running');
  assert.equal((await store.begin('u_mcp:crash-key-1', 'h', clock + 61_000)).kind, 'run');
  assert.equal((await store.begin('u_mcp:crash-key-1', 'other', clock + 62_000)).kind, 'mismatch');
});

test('without a store (stdio) requestId is accepted and ignored', async () => {
  const { client, call } = setup({ store: null });
  const args = { boardId: 'b1', items: [{ name: 'Local' }], requestId: 'req-local-01' };
  const a = await call('atrium_create_items', args);
  const b = await call('atrium_create_items', args);
  assert.equal(a.replayed, undefined);
  assert.equal(b.replayed, undefined);
  assert.equal(itemCount(client), 2);
});

test('without requestId nothing changes (no record is kept)', async () => {
  const { store, call } = setup();
  await call('atrium_create_items', { boardId: 'b1', items: [{ name: 'Plain' }] });
  assert.equal(store.records.size, 0);
});

test('other create tools replay too (group, board)', async () => {
  const { client, call } = setup();
  await call('atrium_add_group', { boardId: 'b1', title: 'Extra', requestId: 'req-group-01' });
  const g2 = await call('atrium_add_group', {
    boardId: 'b1',
    title: 'Extra',
    requestId: 'req-group-01',
  });
  assert.equal(g2.replayed, true);
  assert.equal(client.docs.get('boards/b1').data.groups.length, 2);
  const args = { name: 'New', workspaceId: WS, requestId: 'req-board-01' };
  const b1 = await call('atrium_create_board', args);
  const b2 = await call('atrium_create_board', args);
  assert.equal(b2.replayed, true);
  assert.equal(b2.boardId ?? b2.id, b1.boardId ?? b1.id);
  const boards = [...client.docs.keys()].filter((k) => /^boards\/[^/]+$/.test(k));
  assert.equal(boards.length, 2);
});
