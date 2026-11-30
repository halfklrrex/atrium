// The run token of the `requestId` records: only the call that holds the pending marker may complete
// or release it. Fakes only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpUserError } from './errors.mjs';
import { createFakeClient } from './fake-client.mjs';
import { createService } from './service.mjs';
import { memoryIdempotencyStore } from './service/idempotency.mjs';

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
