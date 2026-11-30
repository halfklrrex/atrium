// Chunk A of the MCP audit: next-step error messages, the item index in a multi-item call, and the
// `mcp` marker on created items. In-memory Firestore only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeClient } from './fake-client.mjs';
import { userErrorText } from './errors.mjs';
import { createService } from './service.mjs';

const ME = 'user-me';
const OTHER = 'user-other';
const seed = () => ({
  'workspaces/w1': {
    name: 'Home',
    ownerId: ME,
    roles: { [ME]: 'owner', [OTHER]: 'member' },
    memberIds: [ME, OTHER],
  },
  'users/user-me': { displayName: 'Avery Quinn' },
  'boards/b1': {
    workspaceId: 'w1',
    state: 'active',
    kind: 'main',
    access: {},
    accessUids: [],
    position: 'a0',
    folderId: null,
    name: 'Board',
    description: '',
    columns: [{ id: 'n', type: 'numbers', title: 'Count', position: 'a0', settings: {} }],
    subitemColumns: [],
    columnLocks: [],
    groups: [{ id: 'g1', title: 'Todo', color: '#579bfc', position: 'a0' }],
  },
  'boards/b2': {
    workspaceId: 'w1',
    state: 'archived',
    kind: 'main',
    access: {},
    accessUids: [],
    position: 'a1',
    folderId: null,
    name: 'Old',
    description: '',
    columns: [],
    subitemColumns: [],
    columnLocks: [],
    groups: [{ id: 'g1', title: 'Todo', color: '#579bfc', position: 'a0' }],
  },
});
const svc = (client, actor = { uid: ME }) => createService({ client, actor });
/** Rejects with an error whose message has no MCP tool name and whose shown text matches `shown`. */
const rejectsWithHint = (promise, plain, shown) =>
  assert.rejects(promise, (error) => {
    assert.match(error.message, plain);
    assert.doesNotMatch(error.message, /atrium_/);
    assert.match(userErrorText(error), shown);
    return true;
  });
const itemPaths = (client) =>
  [...client.docs.keys()].filter((path) => path.startsWith('boards/b1/items/'));

test('a missing board says how to find the boards', async () => {
  await rejectsWithHint(
    svc(createFakeClient(seed())).getBoard({ boardId: 'nope' }),
    /not found in your workspaces\.$/,
    /not found in your workspaces\. Call atrium_list_boards/,
  );
});

test('an archived board says how to bring it back', async () => {
  await rejectsWithHint(
    svc(createFakeClient(seed())).getBoard({ boardId: 'b2' }),
    /is archived, not active\.$/,
    /is archived, not active\. Use atrium_restore_board/,
  );
});

test('an owner-only change names where the owners are listed', async () => {
  await rejectsWithHint(
    svc(createFakeClient(seed()), { uid: OTHER }).addGroup({ boardId: 'b1', title: 'X' }),
    /board owner role\.$/,
    /board owner role\. The board owners are listed by atrium_get_board/,
  );
});

test('an archived item says to restore it', async () => {
  const client = createFakeClient(seed());
  const { created } = await svc(client).createItems({ boardId: 'b1', items: [{ name: 'A' }] });
  await svc(client).setItemState({ boardId: 'b1', itemId: created[0].id, state: 'archived' });
  await rejectsWithHint(
    svc(client).updateItem({ boardId: 'b1', itemId: created[0].id, name: 'B' }),
    /is archived\.$/,
    /is archived\. Use atrium_restore_item with this id/,
  );
});

test('a bad entry in a multi-item create names its index and writes nothing', async () => {
  const client = createFakeClient(seed());
  const items = Array.from({ length: 12 }, (_, i) => ({
    name: `Row ${i + 1}`,
    ...(i === 11 ? { values: { Count: 'not a number' } } : {}),
  }));
  await assert.rejects(svc(client).createItems({ boardId: 'b1', items }), (error) => {
    assert.match(error.message, /^Item 12 \("Row 12"\): /);
    assert.equal(error.name, 'McpUserError');
    return true;
  });
  assert.equal(itemPaths(client).length, 0);
});

test('a single-entry create keeps the plain message', async () => {
  await assert.rejects(
    svc(createFakeClient(seed())).createItems({
      boardId: 'b1',
      items: [{ name: 'Only', values: { Count: 'x' } }],
    }),
    (error) => !/^Item 1/.test(error.message),
  );
});

test('a bad subitem names its index', async () => {
  const client = createFakeClient(seed());
  const { created } = await svc(client).createItems({ boardId: 'b1', items: [{ name: 'P' }] });
  await assert.rejects(
    svc(client).createSubitems({
      boardId: 'b1',
      itemId: created[0].id,
      subitems: [{ name: 'ok' }, { name: 'bad', values: { Count: 'x' } }],
    }),
    /Item 2 \("bad"\): Column/,
  );
});

test('actor.source "mcp" marks created items and subitems, and a hand-made item stays clean', async () => {
  const client = createFakeClient(seed());
  const agent = svc(client, { uid: ME, source: 'mcp' });
  const { created } = await agent.createItems({ boardId: 'b1', items: [{ name: 'By agent' }] });
  const id = created[0].id;
  assert.equal(client.docs.get(`boards/b1/items/${id}`).data.updatedVia, 'mcp');
  const sub = await agent.createSubitems({ boardId: 'b1', itemId: id, subitems: [{ name: 's' }] });
  assert.equal(client.docs.get(`boards/b1/items/${sub.created[0].id}`).data.updatedVia, 'mcp');
  const person = svc(client);
  const own = await person.createItems({ boardId: 'b1', items: [{ name: 'By hand' }] });
  assert.equal('updatedVia' in client.docs.get(`boards/b1/items/${own.created[0].id}`).data, false);
});

test('updates by an mcp actor do not stamp updatedVia (a client could never clear it)', async () => {
  const client = createFakeClient(seed());
  const { created } = await svc(client).createItems({ boardId: 'b1', items: [{ name: 'P' }] });
  await svc(client, { uid: ME, source: 'mcp' }).updateItem({
    boardId: 'b1',
    itemId: created[0].id,
    name: 'Renamed',
  });
  assert.equal('updatedVia' in client.docs.get(`boards/b1/items/${created[0].id}`).data, false);
});

test('an unknown source is refused, and a webhook marker keeps its own value', async () => {
  const client = createFakeClient(seed());
  assert.throws(() => svc(client, { uid: ME, source: 'x' }), /actor\.source/);
  const both = svc(client, { uid: ME, via: 'webhook:h1', source: 'mcp' });
  const { created } = await both.createItems({ boardId: 'b1', items: [{ name: 'H' }] });
  assert.equal(client.docs.get(`boards/b1/items/${created[0].id}`).data.updatedVia, 'webhook:h1');
});
