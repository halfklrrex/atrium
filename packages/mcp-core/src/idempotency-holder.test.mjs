// The run token of the `requestId` records: only the call that holds the pending marker may complete
// or release it. Fakes only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpUserError } from './errors.mjs';
import { createFakeClient } from './fake-client.mjs';
import { createService } from './service.mjs';
import {
  MAX_STORED_RESULT_BYTES,
  idempotencyService,
  memoryIdempotencyStore,
} from './service/idempotency.mjs';

const WS = 'w1';
const ME = 'user-me';
let clock = new Date('2026-11-01T10:00:00Z').getTime();
const now = () => new Date(clock);

function bareService(store, uid = ME) {
  return createService({
    client: createFakeClient({
      [`workspaces/${WS}`]: {
        name: 'Home',
        ownerId: ME,
        roles: { [ME]: 'owner' },
        memberIds: [ME],
      },
      [`users/${ME}`]: { displayName: 'Avery Quinn' },
    }),
    actor: { uid, workspaceFilter: null },
    now,
    idempotency: store,
  });
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test('a late first call cannot overwrite the record of the retry that took over', async () => {
  const service = bareService(memoryIdempotencyStore());
  let finishA;
  const gateA = new Promise((resolve) => (finishA = resolve));
  const args = { name: 'x' };
  // Call A starts and hangs; its lease runs out; call B takes the key and finishes.
  const a = service.runIdempotent('atrium_create_board', 'req-stale-001', args, async () => {
    await gateA;
    return { who: 'A' };
  });
  await tick();
  clock += 61_000;
  const b = await service.runIdempotent('atrium_create_board', 'req-stale-001', args, async () => ({
    who: 'B',
  }));
  assert.deepEqual(b, { who: 'B' });
  finishA();
  assert.deepEqual(await a, { who: 'A' });
  const replay = await service.runIdempotent('atrium_create_board', 'req-stale-001', args, () => {
    throw new Error('must not run');
  });
  assert.deepEqual(replay, { who: 'B', replayed: true });
});

test('a late first call that fails cannot delete the pending marker of the retry', async () => {
  const service = bareService(memoryIdempotencyStore());
  let failA;
  const gateA = new Promise((_, reject) => (failA = reject));
  const args = { name: 'y' };
  const a = service.runIdempotent('atrium_create_board', 'req-stale-002', args, () => gateA);
  await tick();
  clock += 61_000;
  let finishB;
  const gateB = new Promise((resolve) => (finishB = resolve));
  const b = service.runIdempotent('atrium_create_board', 'req-stale-002', args, async () => {
    await gateB;
    return { who: 'B' };
  });
  await tick();
  failA(new McpUserError('A failed late.'));
  await assert.rejects(a, /A failed late/);
  // B's marker is still there: a third call is told B is running and may not run.
  await assert.rejects(
    service.runIdempotent('atrium_create_board', 'req-stale-002', args, async () => ({
      who: 'C',
    })),
    /still running/,
  );
  finishB();
  assert.deepEqual(await b, { who: 'B' });
});

test('an unexpected error keeps the marker until the lease runs out and tags the error', async () => {
  const store = memoryIdempotencyStore();
  const service = bareService(store);
  const args = { name: 'z' };
  const boom = new Error('deadline exceeded');
  await assert.rejects(
    service.runIdempotent('atrium_create_board', 'req-held-0001', args, () => {
      throw boom;
    }),
    (error) => error === boom && error.requestIdHeld === true,
  );
  // The key is held: the same call is turned away instead of running (and maybe duplicating).
  await assert.rejects(
    service.runIdempotent('atrium_create_board', 'req-held-0001', args, async () => ({ ok: 1 })),
    /still running/,
  );
  // After the lease the same call may run again.
  clock += 61_000;
  const again = await service.runIdempotent(
    'atrium_create_board',
    'req-held-0001',
    args,
    async () => ({
      ok: 2,
    }),
  );
  assert.deepEqual(again, { ok: 2 });
});

test('a user error that may have written keeps the marker and tells the agent to check first', async () => {
  const store = memoryIdempotencyStore();
  const service = bareService(store);
  const error = new McpUserError('Partly done.', undefined, 'Call atrium_get_board.');
  error.mayHaveWritten = true;
  await assert.rejects(
    service.runIdempotent('atrium_create_board', 'req-held-0002', { name: 'q' }, () => {
      throw error;
    }),
    (caught) =>
      caught === error &&
      /Call atrium_get_board\./.test(caught.hint) &&
      /NEW requestId/.test(caught.hint),
  );
  assert.equal([...store.records.values()][0].state, 'pending');
});

test('a failed store of the result is logged, and the caller still gets the result', async () => {
  const store = memoryIdempotencyStore();
  const broken = {
    ...store,
    complete: async () => {
      throw new Error('unavailable');
    },
  };
  const service = bareService(broken);
  const result = await service.runIdempotent(
    'atrium_create_board',
    'req-log-00001',
    {},
    async () => ({
      ok: 1,
    }),
  );
  assert.deepEqual(result, { ok: 1 });
  assert.equal(store.logs.length, 1);
  assert.match(store.logs[0].message, /Could not store/);
});

test('a result over the size limit is not stored and the log says so', async () => {
  const store = memoryIdempotencyStore();
  const service = bareService(store);
  const big = { text: 'x'.repeat(MAX_STORED_RESULT_BYTES + 10) };
  const result = await service.runIdempotent(
    'atrium_create_doc',
    'req-log-00002',
    {},
    async () => big,
  );
  assert.equal(result, big);
  assert.equal(store.records.size, 0);
  assert.match(store.logs[0].message, /too large/);
  assert.equal(store.logs[0].meta.tool, 'atrium_create_doc');
});

test('requestId fails closed without a user id', async () => {
  const store = memoryIdempotencyStore();
  const hook = idempotencyService('', store, now);
  let ran = false;
  await assert.rejects(
    hook.runIdempotent('atrium_create_board', 'req-nouid-0001', {}, async () => {
      ran = true;
      return {};
    }),
    /without a signed-in user/,
  );
  assert.equal(ran, false);
  assert.equal(store.records.size, 0);
});

test('a plain user error that wrote nothing frees the key', async () => {
  const store = memoryIdempotencyStore();
  const service = bareService(store);
  await assert.rejects(
    service.runIdempotent('atrium_create_board', 'req-held-0003', { name: 'r' }, () => {
      throw new McpUserError('Bad name.');
    }),
    /Bad name/,
  );
  assert.equal(store.records.size, 0);
});
