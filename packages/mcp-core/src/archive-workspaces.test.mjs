// WS-archive-1 chunk 4: archived workspaces in the connector (list shape, auto-pick, the write guard
// and the two tools), against the in-memory Firestore and a fake `serverOps`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeClient } from './fake-client.mjs';
import { McpUserError } from './errors.mjs';
import { createService } from './service.mjs';
import { defineTools } from './tools.mjs';
import { ARCHIVED_MESSAGE, OPEN_METHODS, WRITE_GUARDS } from './service/archive-guard.mjs';

const ME = 'user-me';
const OTHER = 'user-other';
const NOW = new Date('2026-12-18T10:00:00Z');
const ARCH = 'ws-arch';
const LIVE = 'ws-live';

const wsDoc = (name, roles, archived = false) => ({
  name,
  ownerId: ME,
  roles,
  memberIds: Object.keys(roles),
  ...(archived ? { archivedAt: new Date('2026-12-17T10:00:00Z'), archivedBy: ME } : {}),
});

const boardDoc = (workspaceId) => ({
  workspaceId,
  state: 'active',
  kind: 'main',
  access: { [ME]: 'owner' },
  name: 'Plan',
  position: 'a0',
  folderId: null,
  groups: [{ id: 'g1', title: 'To do', position: 'a0', color: '#579bfc' }],
  columns: [{ id: 't1', type: 'text', title: 'Note', position: 'a0', settings: {} }],
  subitemColumns: [],
  columnLocks: [],
});

const baseDocs = () => ({
  [`workspaces/${ARCH}`]: wsDoc('Attic', { [ME]: 'owner', [OTHER]: 'member' }, true),
  [`workspaces/${LIVE}`]: wsDoc('Active', { [ME]: 'owner' }),
  'workspaces/ws-foreign': wsDoc('Foreign', { [OTHER]: 'owner' }, true),
  'boards/b-arch': boardDoc(ARCH),
  'boards/b-arch/items/i1': { name: 'Row', state: 'active', groupId: 'g1', values: {} },
  'boards/b-live': boardDoc(LIVE),
  'boards/b-live/items/i1': { name: 'Row', state: 'active', groupId: 'g1', values: {} },
  'boards/b-foreign': { ...boardDoc('ws-foreign'), access: { [OTHER]: 'owner' } },
  'docs/d-arch': { workspaceId: ARCH, state: 'active', kind: 'main', access: {}, name: 'Doc' },
  'dashboards/x-arch': {
    workspaceId: ARCH,
    state: 'active',
    kind: 'main',
    access: {},
    name: 'Dash',
  },
});

function fakeOps() {
  const calls = [];
  return {
    calls,
    async setWorkspaceArchived(args) {
      calls.push(args);
      if (args.workspaceId === 'owned-by-someone-else') {
        throw new McpUserError('Only the owner can archive or restore a workspace.');
      }
      return { archived: args.archived };
    },
  };
}

function setup({ extra = {}, actor = { uid: ME }, serverOps = fakeOps() } = {}) {
  const client = createFakeClient({ ...baseDocs(), ...extra });
  const service = createService({ client, actor, now: () => NOW, serverOps });
  return { client, service, serverOps };
}

const refused = (promise) =>
  assert.rejects(promise, (error) => {
    assert.ok(error instanceof McpUserError, `McpUserError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.message, ARCHIVED_MESSAGE);
    assert.match(error.hint, /atrium_restore_workspace/);
    return true;
  });

test('atrium_list_workspaces rows carry archived', async () => {
  const { service } = setup();
  const { workspaces } = await service.listWorkspaces();
  assert.deepEqual(
    workspaces,
    [
      { id: LIVE, name: 'Active', role: 'owner', archived: false },
      { id: ARCH, name: 'Attic', role: 'owner', archived: true },
    ].sort((a, b) => a.name.localeCompare(b.name)),
  );
});

test('auto-pick counts only active workspaces; an explicit archived id still reads', async () => {
  const { service } = setup();
  // Two memberships, one archived: the active one is picked without asking.
  assert.equal((await service.listBoards()).workspaceId, LIVE);
  assert.equal((await service.createBoard({ name: 'New' })).workspaceId, LIVE);
  // Naming the archived one reads fine.
  const read = await service.listBoards({ workspaceId: ARCH });
  assert.equal(read.workspaceId, ARCH);
  assert.deepEqual(
    read.boards.map((b) => b.id),
    ['b-arch'],
  );
  assert.equal((await service.getBoard({ boardId: 'b-arch' })).workspaceId, ARCH);
});

test('with two active workspaces it still asks, and with only archived ones it says so', async () => {
  const two = setup({ extra: { 'workspaces/ws-b': wsDoc('Second', { [ME]: 'owner' }) } });
  await assert.rejects(two.service.listBoards(), /Give workspaceId/);
  const allArchived = setup({
    extra: { [`workspaces/${LIVE}`]: wsDoc('Active', { [ME]: 'owner' }, true) },
  });
  await assert.rejects(allArchived.service.listBoards(), /All your workspaces are archived/);
  await assert.rejects(
    allArchived.service.createBoard({ name: 'x' }),
    /All your workspaces are archived/,
  );
  // Explicit ids keep working for reads.
  assert.equal((await allArchived.service.listBoards({ workspaceId: ARCH })).workspaceId, ARCH);
});

// ---- the guard ----

/** Arguments that point a method of each kind at the archived workspace (the guard runs first). */
const ARCHIVED_ARGS = {
  board: { boardId: 'b-arch' },
  boards: { boardId: 'b-live', targetBoardId: 'b-arch' },
  workspace: { workspaceId: ARCH },
  doc: { docId: 'd-arch' },
  dashboard: { dashboardId: 'x-arch' },
  access: { target: 'board', id: 'b-arch', kind: 'private' },
};

test('every method of the service is either guarded or deliberately open', async () => {
  const { service } = setup();
  const methods = Object.entries(service)
    .filter(([, value]) => typeof value === 'function')
    .map(([name]) => name);
  const unclassified = methods.filter((name) => !(name in WRITE_GUARDS) && !OPEN_METHODS.has(name));
  assert.deepEqual(
    unclassified,
    [],
    `add each of these to WRITE_GUARDS (writes) or OPEN_METHODS (reads) in service/archive-guard.mjs: ${unclassified}`,
  );
  const missing = Object.keys(WRITE_GUARDS).filter((name) => typeof service[name] !== 'function');
  assert.deepEqual(missing, [], 'every guarded name is a real method');
  const stale = [...OPEN_METHODS].filter((name) => typeof service[name] !== 'function');
  assert.deepEqual(stale, [], 'every open name is a real method');
  assert.deepEqual(
    Object.keys(WRITE_GUARDS).filter((name) => OPEN_METHODS.has(name)),
    [],
    'no method is both guarded and open',
  );
});

test('every guarded write is refused on an archived workspace, before it reads or writes anything', async () => {
  const { service, client } = setup();
  const before = client.commits.length;
  for (const [method, kind] of Object.entries(WRITE_GUARDS)) {
    await refused(service[method](ARCHIVED_ARGS[kind]));
  }
  assert.equal(client.commits.length, before, 'nothing was written');
});

test('moving an item between boards checks the source and the target workspace', async () => {
  const { service } = setup();
  await refused(
    service.moveItemToBoard({ boardId: 'b-live', itemId: 'i1', targetBoardId: 'b-arch' }),
  );
  await refused(
    service.moveItemToBoard({ boardId: 'b-arch', itemId: 'i1', targetBoardId: 'b-live' }),
  );
});

test('a guarded method on an active workspace is not blocked by the guard', async () => {
  const { service } = setup();
  const live = {
    board: { boardId: 'b-live' },
    boards: { boardId: 'b-live', targetBoardId: 'b-live' },
    workspace: { workspaceId: LIVE },
    doc: { docId: 'missing' },
    dashboard: { dashboardId: 'missing' },
    access: { target: 'board', id: 'b-live', kind: 'private' },
  };
  for (const [method, kind] of Object.entries(WRITE_GUARDS)) {
    await Promise.resolve(service[method](live[kind])).catch((error) => {
      assert.notEqual(
        error?.message,
        ARCHIVED_MESSAGE,
        `${method} was blocked on an active workspace`,
      );
    });
  }
});

test('real writes: refused while archived, accepted again once restored', async () => {
  const { service, client } = setup();
  await refused(service.createItems({ boardId: 'b-arch', items: [{ name: 'X' }] }));
  await refused(service.addColumn({ boardId: 'b-arch', title: 'N', type: 'text' }));
  await refused(service.createBoard({ workspaceId: ARCH, name: 'Nope', templateId: 'project' }));
  await refused(service.createDoc({ workspaceId: ARCH, name: 'D', markdown: 'x' }));
  await refused(service.createTeam({ workspaceId: ARCH, name: 'T' }));
  await refused(service.setItemState({ boardId: 'b-arch', itemId: 'i1', state: 'archived' }));
  await refused(service.addUpdate({ boardId: 'b-arch', itemId: 'i1', text: 'hi' }));
  // Restore: clear the flag and the same call goes through.
  await client.commit([
    {
      op: 'patch',
      path: `workspaces/${ARCH}`,
      data: { archivedAt: null, archivedBy: null },
    },
  ]);
  const made = await service.createItems({ boardId: 'b-arch', items: [{ name: 'X' }] });
  assert.equal(made.created.length, 1);
});

test('reads and the per-user notification state stay open on an archived workspace', async () => {
  const { service } = setup();
  await service.getBoard({ boardId: 'b-arch' });
  await service.getItem({ boardId: 'b-arch', itemId: 'i1' });
  await service.findItems({ boardId: 'b-arch' });
  await service.listMembers({ workspaceId: ARCH });
  await service.getDoc({ docId: 'd-arch' });
  await service.getDashboard({ dashboardId: 'x-arch' }).catch((error) => {
    assert.notEqual(error?.message, ARCHIVED_MESSAGE);
  });
  await service.markNotificationsRead({ all: true });
});

test('a caller outside the workspace never learns that it is archived', async () => {
  const { service } = setup();
  await assert.rejects(
    service.createItems({ boardId: 'b-foreign', items: [{ name: 'X' }] }),
    (error) => {
      assert.notEqual(error.message, ARCHIVED_MESSAGE);
      assert.match(error.message, /not found/);
      return true;
    },
  );
  await assert.rejects(service.createBoard({ workspaceId: 'ws-foreign', name: 'x' }), (error) =>
    /not found among/.test(error.message),
  );
});

test('a token restricted to another workspace is not told about the archive either', async () => {
  const { service } = setup({ actor: { uid: ME, workspaceFilter: LIVE } });
  await assert.rejects(
    service.createItems({ boardId: 'b-arch', items: [{ name: 'X' }] }),
    /not found/,
  );
});

// ---- the two tools ----

const toolsOf = (service) => Object.fromEntries(defineTools(service).map((t) => [t.name, t]));

test('atrium_archive_workspace and atrium_restore_workspace run the callable logic through serverOps', async () => {
  const { service, serverOps } = setup();
  const tools = toolsOf(service);
  const archive = tools.atrium_archive_workspace;
  const restore = tools.atrium_restore_workspace;
  assert.equal(archive.scope, 'write');
  assert.equal(restore.scope, 'write');
  assert.equal(archive.requires, 'server');
  assert.equal(archive.annotations.idempotentHint, true);
  assert.equal(archive.annotations.destructiveHint, false);

  const archived = await archive.run({ workspaceId: LIVE });
  assert.deepEqual(
    { workspaceId: archived.workspaceId, name: archived.name, archived: archived.archived },
    { workspaceId: LIVE, name: 'Active', archived: true },
  );
  const restored = await restore.run({ workspaceId: ARCH });
  assert.equal(restored.archived, false);
  // Safe to repeat: the same call again is the same answer.
  assert.equal((await archive.run({ workspaceId: LIVE })).archived, true);
  assert.deepEqual(
    serverOps.calls.map(({ uid, workspaceId, archived }) => [uid, workspaceId, archived]),
    [
      [ME, LIVE, true],
      [ME, ARCH, false],
      [ME, LIVE, true],
    ],
  );
});

test('the tools are not blocked by the archive guard and refuse non-members and bad input', async () => {
  const { service, serverOps } = setup();
  const tools = toolsOf(service);
  // Restoring an archived workspace is exactly what the guard must not stop.
  await tools.atrium_restore_workspace.run({ workspaceId: ARCH });
  // Not a member of it (or it does not exist): the usual not found, and the callable is never asked.
  await assert.rejects(
    tools.atrium_archive_workspace.run({ workspaceId: 'ws-foreign' }),
    /not found among/,
  );
  await assert.rejects(
    tools.atrium_archive_workspace.run({ workspaceId: 'nope' }),
    /not found among/,
  );
  assert.equal(serverOps.calls.length, 1);
});

test('the callable owner check reaches the caller (a member who is not the owner)', async () => {
  const { service } = setup({
    extra: {
      'workspaces/owned-by-someone-else': wsDoc('Theirs', { [ME]: 'member', [OTHER]: 'owner' }),
    },
  });
  await assert.rejects(
    service.setWorkspaceArchived({ workspaceId: 'owned-by-someone-else', archived: true }),
    /Only the owner/,
  );
});

test('without serverOps (the local server) the tools are not registered and the method says so', async () => {
  const client = createFakeClient(baseDocs());
  const local = createService({ client, actor: { uid: ME }, now: () => NOW });
  const names = defineTools(local).map((t) => t.name);
  assert.ok(!names.includes('atrium_archive_workspace'));
  assert.ok(!names.includes('atrium_restore_workspace'));
  await assert.rejects(local.setWorkspaceArchived({ workspaceId: LIVE, archived: true }), /hosted/);
});
