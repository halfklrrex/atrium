// Tests for the PERF-1 big-board seed: the emulator-only guard, the dry-run default and the shape of
// the generated data (schema-valid, deterministic, no real people).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boardSchema, boardViewSchema, columnRegistry, itemSchema } from '@atrium/shared';
import { BOARD_SIZES, buildBigBoard, perfBoardId } from './big-board-data.mjs';
import { assertEmulatorTarget, parseHostPort } from './emulator-guard.mjs';
import { seedBigBoards } from './seed-big-board.mjs';

const OWNER = 'visual-avery';
// A Date that also quacks like a Firestore Timestamp, which is what the shared schemas expect.
const NOW = Object.assign(new Date('2026-11-30T09:00:00Z'), {
  toDate() {
    return this;
  },
  toMillis() {
    return this.getTime();
  },
});

test('guard: accepts loopback emulator hosts', () => {
  for (const host of ['127.0.0.1:8080', 'localhost:8090', '[::1]:8080']) {
    assert.doesNotThrow(() =>
      assertEmulatorTarget({ host, project: 'atrium-board', origin: `http://${host}` }),
    );
  }
  assert.doesNotThrow(() => assertEmulatorTarget({ host: '127.0.0.1:8080', project: 'demo-perf' }));
});

test('guard: refuses an unset host, remote hosts and production addresses', () => {
  const project = 'atrium-board';
  assert.throws(() => assertEmulatorTarget({ host: undefined, project }), /not set/);
  assert.throws(() => assertEmulatorTarget({ host: '', project }), /not set/);
  for (const host of [
    'firestore.googleapis.com:443',
    '10.0.0.5:8080',
    '192.168.1.2:8080',
    'example.com:8080',
    '0.0.0.0:8080',
    'localhost.example.com:8080',
    '127.0.0.1.evil.test:8080',
    '127.0.0.1',
  ]) {
    assert.throws(() => assertEmulatorTarget({ host, project }), /Refusing/, host);
  }
});

test('guard: refuses other projects and non-local origins', () => {
  const host = '127.0.0.1:8080';
  for (const project of ['other-prod', 'atrium-board-2', 'demo', '', undefined]) {
    assert.throws(() => assertEmulatorTarget({ host, project }), /project/, String(project));
  }
  for (const origin of [
    'https://firestore.googleapis.com',
    'https://127.0.0.1:8080',
    'http://example.com:8080',
    'not a url',
  ]) {
    assert.throws(
      () => assertEmulatorTarget({ host, project: 'atrium-board', origin }),
      /Refusing/,
      origin,
    );
  }
});

test('parseHostPort splits host and port', () => {
  assert.deepEqual(parseHostPort('127.0.0.1:8080'), { hostname: '127.0.0.1', port: 8080 });
  assert.deepEqual(parseHostPort('[::1]:9'), { hostname: '[::1]', port: 9 });
  assert.throws(() => parseHostPort('nope'));
});

test('seed: dry-run writes nothing and never calls fetch', async () => {
  const lines = [];
  let fetched = 0;
  const plans = await seedBigBoards({
    sizes: [1000],
    host: '127.0.0.1:8080',
    log: (line) => lines.push(line),
    fetchImpl: async () => {
      fetched += 1;
      throw new Error('dry-run must not touch the network');
    },
  });
  assert.equal(fetched, 0);
  assert.equal(plans.length, 1);
  assert.match(lines.join('\n'), /dry-run: nothing written/);
});

test('seed: refuses a remote host in dry-run and in apply mode, before any request', async () => {
  for (const apply of [false, true]) {
    let fetched = 0;
    await assert.rejects(
      seedBigBoards({
        sizes: [1000],
        host: 'firestore.googleapis.com:443',
        apply,
        log: () => undefined,
        fetchImpl: async () => {
          fetched += 1;
          return new Response('Ok');
        },
      }),
      /Refusing/,
    );
    assert.equal(fetched, 0);
  }
});

test('seed: refuses a port that does not answer like an emulator', async () => {
  await assert.rejects(
    seedBigBoards({
      sizes: [1000],
      host: '127.0.0.1:8080',
      apply: true,
      log: () => undefined,
      fetchImpl: async () => new Response('<html>nope</html>', { status: 200 }),
    }),
    /emulator/,
  );
});

test('seed: rejects an unknown board size', async () => {
  await assert.rejects(
    seedBigBoards({ sizes: [42], host: '127.0.0.1:8080', log: () => undefined }),
    /Size must be one of/,
  );
});

for (const size of BOARD_SIZES) {
  test(`data: the ${size}-item board is schema-valid and has the right counts`, () => {
    const plan = buildBigBoard({ size, ownerUid: OWNER, workspaceId: 'wsPersonal', now: NOW });
    assert.equal(plan.boardId, perfBoardId(size));
    assert.equal(boardSchema.safeParse(plan.board).success, true, 'board');
    for (const view of plan.views) {
      const parsed = boardViewSchema.safeParse(view.data);
      assert.equal(parsed.success, true, `view ${view.id}`);
    }
    const top = plan.items.filter((i) => i.data.parentItemId === null);
    const subs = plan.items.filter((i) => i.data.parentItemId !== null);
    assert.equal(top.length, size);
    assert.equal(subs.length, (size / 10) * 2);
    assert.equal(plan.counts.documents, 1 + plan.items.length + plan.views.length);
    // Every document id is unique, and every item parses.
    assert.equal(new Set(plan.items.map((i) => i.id)).size, plan.items.length);
    for (const item of plan.items.slice(0, 200)) {
      assert.equal(itemSchema.safeParse(item.data).success, true, item.id);
    }
    // Positions are unique within a group among top-level items.
    const seen = new Set(top.map((i) => `${i.data.groupId}:${i.data.position}`));
    assert.equal(seen.size, top.length);
    assert.deepEqual(plan.board.derivedColumnIds, ['double']);
    assert.ok(columnRegistry.derivedColumnIds(plan.board.columns).includes('double'));
  });
}

test('data: deterministic, and only fictional people', () => {
  const a = buildBigBoard({ size: 1000, ownerUid: OWNER, workspaceId: 'wsPersonal', now: NOW });
  const b = buildBigBoard({ size: 1000, ownerUid: OWNER, workspaceId: 'wsPersonal', now: NOW });
  assert.deepEqual(a.items.slice(0, 50), b.items.slice(0, 50));
  const text = JSON.stringify(a);
  assert.doesNotMatch(text, /@(?!example\.com)[a-z0-9-]+\.[a-z]+/i);
  const people = new Set(
    a.items.flatMap((i) => (i.data.values.person?.personsAndTeams ?? []).map((p) => p.id)),
  );
  for (const id of people) assert.match(id, /^(visual-avery|perf-user-\d)$/);
});
