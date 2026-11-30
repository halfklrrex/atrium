// PERF-1: seeds fictional big boards (1,000, 5,000, 8,000 and 10,000 items) into a LOCAL Firestore
// emulator, for the performance harness (`pnpm test:perf`). It never touches production: the guard
// in emulator-guard.mjs refuses every target that is not a loopback emulator, in dry-run too.
//
//   pnpm perf:seed                          dry-run: prints what it would write, writes nothing
//   pnpm perf:seed --apply                  writes all three boards
//   pnpm perf:seed --apply --sizes 1000     only the 1,000-item board
//
// Options: --workspace <id> (default wsPersonal), --owner <uid> (default visual-avery, the visual
// suite's user), --project <id> (default atrium-board). Each board has a fixed id (perfBoard<size>), so
// a second run replaces the board's documents instead of adding more.
//
// Writes are whole-document sets with the server-maintained index fields filled in (no Cloud
// Functions run for these writes), the same shape the visual seed writes.
//
// Run through tsx (it imports the TypeScript in @atrium/shared).
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ports } from '../env.mjs';
import { createFirestoreRest } from '../showcase/firestore-rest.mjs';
import { BOARD_SIZES, buildBigBoard, perfBoardId } from './big-board-data.mjs';
import { assertEmulatorTarget } from './emulator-guard.mjs';

const BATCH_SIZE = 400;
const DEFAULTS = { workspace: 'wsPersonal', owner: 'visual-avery', project: 'atrium-board' };

/** Writes (or, without `apply`, only counts) the boards. `log` receives progress lines. */
export async function seedBigBoards({
  sizes = BOARD_SIZES,
  workspace = DEFAULTS.workspace,
  owner = DEFAULTS.owner,
  project = DEFAULTS.project,
  host = process.env.FIRESTORE_EMULATOR_HOST,
  apply = false,
  log = console.log,
  fetchImpl = fetch,
} = {}) {
  host ||= `127.0.0.1:${ports().firestore}`;
  assertEmulatorTarget({ host, project, origin: `http://${host}` });
  for (const size of sizes) {
    if (!BOARD_SIZES.includes(size)) {
      throw new Error(`Size must be one of ${BOARD_SIZES.join(', ')}`);
    }
  }

  const plans = sizes.map((size) =>
    buildBigBoard({ size, ownerUid: owner, workspaceId: workspace }),
  );
  for (const plan of plans) {
    log(
      `${apply ? 'write' : 'dry-run'}: ${plan.boardId}: ${plan.counts.topLevelItems} items, ` +
        `${plan.counts.subitems} subitems, ${plan.views.length} views (${plan.counts.documents} documents)`,
    );
  }
  if (!apply) {
    log(
      `dry-run: nothing written. Target would be http://${host} (project ${project}). Add --apply.`,
    );
    return plans;
  }

  // The emulator answers "Ok" on its root; anything else is not an emulator.
  const probe = await fetchImpl(`http://${host}/`).catch(() => null);
  if (!probe?.ok || !/ok/i.test(await probe.text())) {
    throw new Error(`Nothing that looks like a Firestore emulator answers on http://${host}.`);
  }

  const rest = createFirestoreRest({
    origin: `http://${host}`,
    project,
    getToken: () => 'owner', // The emulator's admin token: it bypasses security rules.
  });
  for (const plan of plans) {
    const docs = [
      { path: `boards/${plan.boardId}`, data: plan.board },
      ...plan.views.map((v) => ({ path: `boards/${plan.boardId}/views/${v.id}`, data: v.data })),
      ...plan.items.map((i) => ({ path: `boards/${plan.boardId}/items/${i.id}`, data: i.data })),
    ];
    for (let i = 0; i < docs.length; i += BATCH_SIZE) {
      await rest.commit(docs.slice(i, i + BATCH_SIZE).map((d) => ({ op: 'set', ...d })));
    }
    log(`wrote ${plan.boardId} (${docs.length} documents)`);
  }
  return plans;
}

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean', default: false },
      sizes: { type: 'string' },
      workspace: { type: 'string', default: DEFAULTS.workspace },
      owner: { type: 'string', default: DEFAULTS.owner },
      project: { type: 'string', default: DEFAULTS.project },
    },
  });
  const sizes = values.sizes ? values.sizes.split(',').map(Number) : BOARD_SIZES;
  await seedBigBoards({ ...values, sizes });
  if (values.apply) {
    for (const size of sizes) console.log(`open: /boards/${perfBoardId(size)}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
