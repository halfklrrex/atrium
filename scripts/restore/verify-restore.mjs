// Verifies a restored Firestore database against another one (OPS5). Read-only: both databases are
// only read, and the handles refuse to write.
//
// For every collection group (`boards/*/items/*/updates/*`) it reports the document count on both
// sides, every document that is on one side only, and the content of a deterministic sample of the
// documents that exist on both sides. Documents written after the backup's snapshot time make a
// small, expected difference: `--tolerance` says how many of each kind per group are accepted.
//
//   Emulator:    pnpm exec tsx scripts/restore/verify-restore.mjs --target atrium-restore-test
//   Production:  pnpm exec tsx scripts/restore/verify-restore.mjs --project atrium-board --target atrium-restore-20261201
//   (--source defaults to the live database, FIRESTORE_DATABASE_ID in @atrium/shared.)
//
// Exit code 0 when everything is within tolerance, 1 otherwise, 2 for a usage error.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { FIRESTORE_DATABASE_ID } from '@atrium/shared';
import {
  SeedError,
  checkDatabaseId,
  checkProjectId,
  groupOf,
  hashDocument,
  hashText,
  label,
  listAllDocPaths,
  openDatabase,
  readOnly,
} from './lib.mjs';

export const DEFAULT_SAMPLE = 50;

const HELP = `Compare two Firestore databases (read-only): counts per collection group, documents on one side only, and the content of a sample.

Usage: verify-restore.mjs --target <database> [options]

  --project <id>        Production project (omit for the Firestore emulator)
  --source <database>   The reference database (default: ${FIRESTORE_DATABASE_ID}, the live one)
  --target <database>   The restored database to check (required)
  --sample <n|all>      Documents per group whose content is compared (default ${DEFAULT_SAMPLE})
  --tolerance <n>       Accepted differences per group, for each of: missing, extra, changed (default 0)
  --help
`;

export function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: 'string' },
      source: { type: 'string' },
      target: { type: 'string' },
      sample: { type: 'string' },
      tolerance: { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  return values;
}

export function resolveOptions(values) {
  const source = checkDatabaseId(values.source ?? FIRESTORE_DATABASE_ID, {
    flag: '--source',
    allowLegacy: true,
  });
  if (!values.target) throw new SeedError('--target <database> is required.');
  const target = checkDatabaseId(values.target, { flag: '--target', allowLegacy: true });
  if (source === target) {
    throw new SeedError('--source and --target are the same database: nothing to compare.');
  }
  let sample = DEFAULT_SAMPLE;
  if (values.sample === 'all') sample = Infinity;
  else if (values.sample !== undefined) {
    sample = Number(values.sample);
    if (!Number.isInteger(sample) || sample < 0) {
      throw new SeedError('--sample must be a whole number or "all".');
    }
  }
  const tolerance = values.tolerance === undefined ? 0 : Number(values.tolerance);
  if (!Number.isInteger(tolerance) || tolerance < 0) {
    throw new SeedError('--tolerance must be a whole number.');
  }
  return {
    project: values.project ? checkProjectId(values.project) : undefined,
    source,
    target,
    sample,
    tolerance,
  };
}

/** Which of the shared paths to compare: the `sample` smallest by path hash, the same on every run. */
export function pickSample(paths, sample) {
  if (sample === Infinity || paths.length <= sample) return [...paths];
  return paths
    .map((path) => ({ path, key: hashText(path) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, sample)
    .map((entry) => entry.path)
    .sort();
}

/**
 * Compares two clients. Never writes. Returns
 * `{ ok, groups: { [pattern]: { source, target, missing, extra, changed, sampled, ok } } }`, where
 * `missing` are paths only in the source (not restored), `extra` only in the target and `changed`
 * sampled paths whose content differs.
 */
export async function verifyRestore({
  source,
  target,
  sample = DEFAULT_SAMPLE,
  tolerance = 0,
  log = console.log,
}) {
  const from = readOnly(source);
  const to = readOnly(target);
  log(`Comparing ${label(from)} (source) with ${label(to)} (target). Read-only.`);

  const sourcePaths = await listAllDocPaths(from);
  const targetPaths = new Set(await listAllDocPaths(to));
  const sourceSet = new Set(sourcePaths);

  const groups = {};
  const group = (pattern) =>
    (groups[pattern] ??= {
      source: 0,
      target: 0,
      missing: [],
      extra: [],
      changed: [],
      sampled: 0,
      shared: [],
    });
  for (const path of sourcePaths) {
    const g = group(groupOf(path));
    g.source += 1;
    if (targetPaths.has(path)) g.shared.push(path);
    else g.missing.push(path);
  }
  for (const path of targetPaths) {
    const g = group(groupOf(path));
    g.target += 1;
    if (!sourceSet.has(path)) g.extra.push(path);
  }

  for (const g of Object.values(groups)) {
    const picked = pickSample(g.shared, sample);
    g.sampled = picked.length;
    for (const path of picked) {
      const [a, b] = await Promise.all([from.getDoc(path), to.getDoc(path)]);
      if (a === null || b === null || hashDocument(a) !== hashDocument(b)) g.changed.push(path);
    }
    delete g.shared;
    g.ok =
      g.missing.length <= tolerance && g.extra.length <= tolerance && g.changed.length <= tolerance;
  }

  const ok = Object.values(groups).every((g) => g.ok);
  const names = Object.keys(groups).sort();
  const width = Math.max(5, ...names.map((n) => n.length));
  log(`${'group'.padEnd(width)}  source  target  missing  extra  changed  (sampled)`);
  for (const name of names) {
    const g = groups[name];
    log(
      `${name.padEnd(width)}  ${String(g.source).padStart(6)}  ${String(g.target).padStart(6)}  ${String(g.missing.length).padStart(7)}  ${String(g.extra.length).padStart(5)}  ${String(g.changed.length).padStart(7)}  (${g.sampled})${g.ok ? '' : '  <-- DIFFERS'}`,
    );
    for (const [kind, list] of [
      ['only in source', g.missing],
      ['only in target', g.extra],
      ['content differs', g.changed],
    ]) {
      for (const path of list.slice(0, 20)) log(`    ${kind}: ${path}`);
      if (list.length > 20) log(`    ... and ${list.length - 20} more (${kind})`);
    }
  }
  log(
    ok ? `OK: within tolerance ${tolerance}.` : `NOT OK: differences above tolerance ${tolerance}.`,
  );
  return { ok, groups };
}

export async function main(argv = process.argv.slice(2)) {
  const values = parseCliArgs(argv[0] === '--' ? argv.slice(1) : argv);
  if (values.help) {
    console.log(HELP);
    return true;
  }
  const options = resolveOptions(values);
  const source = openDatabase({ project: options.project, database: options.source });
  const target = openDatabase({ project: options.project, database: options.target });
  const { ok } = await verifyRestore({
    source,
    target,
    sample: options.sample,
    tolerance: options.tolerance,
  });
  return ok;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .then((ok) => process.exit(ok ? 0 : 1))
    .catch((error) => {
      if (error instanceof SeedError) console.error(error.message);
      else console.error(error);
      process.exit(2);
    });
}
