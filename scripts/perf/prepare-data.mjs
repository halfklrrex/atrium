// PERF-1: builds the emulator data the performance spec runs against.
//
// Seeding 1,000 to 10,000 items into a running emulator with Cloud Functions loaded would fire the
// item triggers (index, activity log) for every document, which takes hours and also skews every
// measurement. So the boards are written once into a Firestore-only emulator (no Functions), which
// is exported to tests/visual/.perf-data, and the performance run imports that folder: an import
// does not fire triggers.
//
//   node scripts/perf/prepare-data.mjs            reuses the export when it matches PERF_SIZES
//   PERF_RESEED=1 node scripts/perf/prepare-data.mjs
//
// `pnpm test:perf` runs it first. It needs Java for the emulator, like every emulator command here.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { writeEmulatorConfig } from '../emulator-config.mjs';
import { ports, repoRoot } from '../env.mjs';
import { firebaseCli } from '../firebase-cli.mjs';

export const PERF_DATA_DIR = resolve(repoRoot, 'tests/visual/.perf-data');
const MARKER = resolve(PERF_DATA_DIR, 'perf-sizes.json');

/** The sizes the spec will measure, in the same format and default as the spec's environment. */
export function requestedSizes(env = process.env) {
  return (env.PERF_SIZES ?? '1000,5000,10000')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** True when the export on disk was made for exactly these sizes (and still has its data). */
export function exportMatches(sizes, dataDir = PERF_DATA_DIR) {
  const marker = resolve(dataDir, 'perf-sizes.json');
  if (!existsSync(marker) || !existsSync(resolve(dataDir, 'firebase-export-metadata.json'))) {
    return false;
  }
  try {
    const saved = JSON.parse(readFileSync(marker, 'utf8')).sizes;
    return JSON.stringify(saved) === JSON.stringify(sizes);
  } catch {
    return false;
  }
}

function main() {
  const sizes = requestedSizes();
  if (process.env.PERF_RESEED !== '1' && exportMatches(sizes)) {
    console.log(`[perf-prepare] reusing ${PERF_DATA_DIR} (sizes ${sizes.join(', ')})`);
    return;
  }
  rmSync(PERF_DATA_DIR, { recursive: true, force: true });
  mkdirSync(PERF_DATA_DIR, { recursive: true });

  const configFile = writeEmulatorConfig(ports());
  const seed = `${JSON.stringify(process.execPath)} --import tsx ${JSON.stringify(
    resolve(repoRoot, 'scripts/perf/seed-big-board.mjs'),
  )} --apply --sizes ${sizes.join(',')}`;
  console.log(`[perf-prepare] seeding ${sizes.join(', ')} into a Firestore-only emulator ...`);
  const run = spawnSync(
    process.execPath,
    [
      firebaseCli,
      'emulators:exec',
      '--config',
      configFile,
      '--project',
      'atrium-board',
      '--only',
      'firestore',
      `--export-on-exit=${PERF_DATA_DIR}`,
      seed,
    ],
    { stdio: 'inherit', cwd: repoRoot },
  );
  if (run.status !== 0) {
    rmSync(PERF_DATA_DIR, { recursive: true, force: true });
    console.error('[perf-prepare] seeding failed (is Java installed and on the PATH?)');
    process.exit(run.status ?? 1);
  }
  writeFileSync(MARKER, JSON.stringify({ sizes }));
  console.log(`[perf-prepare] exported to ${PERF_DATA_DIR}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) main();
