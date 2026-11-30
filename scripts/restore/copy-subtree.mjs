// Copies one board, one doc or one workspace, with everything below it, from one Firestore database
// to another (OPS5). It is how a part of a restored scratch database is brought back into the live
// one. Restores never go in place: the source is the restored copy, the target the live database.
//
// Safety:
//   - A dry run unless --apply is given: nothing is written, the plan is printed.
//   - A document that is newer in the target is skipped (and listed), unless --overwrite is given.
//     "Newer" compares `updatedAt` when both documents have it, otherwise Firestore's update time.
//   - The source and the target must be different databases, and the project's legacy database is
//     refused on either side.
//   - Every write carries a precondition (create: the document must not exist; update: it must still
//     be the version that was read), so a concurrent change fails the commit instead of being lost.
//   - Every log line names the target database.
//
//   --board <id>      boards/<id> with its items, updates, replies, views, automations, activity, counters...
//   --doc <id>        docs/<id> with its content parts and everything below
//   --workspace <id>  workspaces/<id> (folders, members, teams, ...) plus the boards, docs and dashboards of it
//
//   Emulator:    pnpm exec tsx scripts/restore/copy-subtree.mjs --source atrium-restore-test --board <id>
//   Production:  pnpm exec tsx scripts/restore/copy-subtree.mjs --project atrium-board --source atrium-restore-20261201 --board <id> [--apply] [--overwrite]
//   (--target defaults to the live database, FIRESTORE_DATABASE_ID in @atrium/shared.)
//
// Known limit: values go through the REST client's decoder, so timestamps keep millisecond precision
// and bytes, geo points and references would come back as plain strings or maps. Atrium's documents
// use none of those; the verify script (verify-restore.mjs) compares the result.
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { FIRESTORE_DATABASE_ID } from '@atrium/shared';
import {
  SeedError,
  checkDatabaseId,
  checkProjectId,
  hashDocument,
  label,
  openDatabase,
} from './lib.mjs';

/** Writes per commit; well under the Firestore limit of 500. */
export const CHUNK_SIZE = 400;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const KINDS = ['board', 'doc', 'workspace'];

const HELP = `Copy a board, doc or workspace (with everything below it) from one Firestore database to another. Dry run unless --apply is given.

Usage: copy-subtree.mjs --source <database> (--board <id> | --doc <id> | --workspace <id>) [options]

  --project <id>        Production project (omit for the Firestore emulator)
  --source <database>   The database to copy from, e.g. the restored scratch database (required)
  --target <database>   The database to copy into (default: ${FIRESTORE_DATABASE_ID}, the live one)
  --apply               Write. Without it nothing is written.
  --overwrite           Also replace documents that are newer in the target (they are skipped otherwise)
  --help
`;

export function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: 'string' },
      source: { type: 'string' },
      target: { type: 'string' },
      board: { type: 'string' },
      doc: { type: 'string' },
      workspace: { type: 'string' },
      apply: { type: 'boolean', default: false },
      overwrite: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  return values;
}

export function resolveOptions(values) {
  if (!values.source) throw new SeedError('--source <database> is required.');
  const source = checkDatabaseId(values.source, { flag: '--source' });
  const target = checkDatabaseId(values.target ?? FIRESTORE_DATABASE_ID, { flag: '--target' });
  if (source === target) {
    throw new SeedError('--source and --target are the same database. Refusing to copy.');
  }
  const given = KINDS.filter((kind) => values[kind] !== undefined);
  if (given.length !== 1) {
    throw new SeedError('Pass exactly one of --board <id>, --doc <id> or --workspace <id>.');
  }
  const kind = given[0];
  if (!ID_PATTERN.test(values[kind])) {
    throw new SeedError(`--${kind} must be a plain id (letters, digits, "-" or "_").`);
  }
  return {
    project: values.project ? checkProjectId(values.project) : undefined,
    source,
    target,
    kind,
    id: values[kind],
    apply: values.apply,
    overwrite: values.overwrite,
  };
}

/**
 * Every existing document at `rootPath` and below, with its data and update time. Sub-collections
 * are discovered, not assumed; "missing" documents (only sub-documents below) are walked into.
 */
export async function readSubtree(client, rootPath) {
  const entries = [];
  const root = await client.getDocMeta(rootPath);
  if (root) entries.push({ path: rootPath, data: root.data, updateTime: root.updateTime });

  async function walkDocument(docPath) {
    for (const collection of await client.listCollectionIds(docPath)) {
      const collectionPath = `${docPath}/${collection}`;
      const real = new Map((await client.listAllDocs(collectionPath)).map((doc) => [doc.id, doc]));
      for (const id of await client.listDocIds(collectionPath)) {
        const path = `${collectionPath}/${id}`;
        const doc = real.get(id);
        if (doc) entries.push({ path, data: doc.data, updateTime: doc.updateTime });
        await walkDocument(path);
      }
    }
  }
  await walkDocument(rootPath);
  return { entries, rootExists: root !== null };
}

/** The roots to copy for what was asked for, and the entries below them (a root may repeat in none). */
export async function collectSource(client, { kind, id }) {
  const seen = new Map();
  const add = (entries) => {
    for (const entry of entries) seen.set(entry.path, entry);
  };
  const read = async (path) => {
    const { entries, rootExists } = await readSubtree(client, path);
    add(entries);
    return rootExists;
  };

  if (kind === 'board') {
    if (!(await read(`boards/${id}`)))
      throw new SeedError(`boards/${id} does not exist in ${label(client)}.`);
  } else if (kind === 'doc') {
    if (!(await read(`docs/${id}`)))
      throw new SeedError(`docs/${id} does not exist in ${label(client)}.`);
  } else {
    if (!(await read(`workspaces/${id}`))) {
      throw new SeedError(`workspaces/${id} does not exist in ${label(client)}.`);
    }
    for (const collection of ['boards', 'docs', 'dashboards']) {
      for (const row of await client.runQuery(collection, { workspaceId: id })) {
        await read(`${collection}/${row.id}`);
      }
    }
  }
  return [...seen.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Milliseconds for "which one is newer": `updatedAt` when both have it, else the update times. */
export function versionOf(entry) {
  const value = entry.data?.updatedAt;
  return value instanceof Date ? value.getTime() : null;
}

/** Decides what to do with one document. Pure. */
export function planEntry(source, target, { overwrite }) {
  if (!target) return { action: 'create' };
  if (hashDocument(source.data) === hashDocument(target.data)) return { action: 'unchanged' };
  const a = versionOf(source);
  const b = versionOf(target);
  const targetMs = a !== null && b !== null ? b : Date.parse(target.updateTime);
  const sourceMs = a !== null && b !== null ? a : Date.parse(source.updateTime);
  if (targetMs > sourceMs) {
    return overwrite
      ? { action: 'overwrite', reason: 'newer in target, replaced because of --overwrite' }
      : { action: 'skip', reason: 'newer in target' };
  }
  return { action: 'update' };
}

/**
 * Read the source, compare with the target and (with `apply`) write. Returns the plan and counts.
 * `source` and `target` are clients; nothing is written unless `apply` is true.
 */
export async function copySubtree({
  source,
  target,
  kind,
  id,
  apply = false,
  overwrite = false,
  log = console.log,
}) {
  if (source.project === target.project && source.database === target.database) {
    throw new SeedError('The source and the target are the same database. Refusing to copy.');
  }
  const where = `-> ${label(target)}`;
  const say = (line) => log(`${apply ? '' : '[dry run] '}${line} ${where}`);
  say(`copy ${kind} ${id} from ${label(source)}`);

  const entries = await collectSource(source, { kind, id });
  const plan = [];
  for (const entry of entries) {
    const existing = await target.getDocMeta(entry.path);
    plan.push({ entry, existing, ...planEntry(entry, existing, { overwrite }) });
  }

  const counts = { create: 0, update: 0, overwrite: 0, unchanged: 0, skip: 0 };
  for (const item of plan) counts[item.action] += 1;
  const skipped = plan.filter((item) => item.action === 'skip').map((item) => item.entry.path);

  for (const item of plan) {
    if (item.action === 'unchanged') continue;
    say(`  ${item.action.padEnd(9)} ${item.entry.path}${item.reason ? ` (${item.reason})` : ''}`);
  }
  say(
    `${entries.length} documents read: ${counts.create} to create, ${counts.update} to update, ${counts.overwrite} to overwrite, ${counts.unchanged} unchanged, ${counts.skip} skipped`,
  );
  if (skipped.length > 0) {
    say(`SKIPPED (newer in the target; use --overwrite to replace them): ${skipped.join(', ')}`);
  }

  let written = 0;
  if (!apply) {
    if (counts.create + counts.update + counts.overwrite > 0) {
      say('Nothing was written. Run again with --apply to write.');
    }
  } else {
    const writes = plan
      .filter((item) => ['create', 'update', 'overwrite'].includes(item.action))
      .map((item) => ({
        op: 'set',
        path: item.entry.path,
        data: item.entry.data,
        precondition: item.existing ? { updateTime: item.existing.updateTime } : { exists: false },
      }));
    for (let start = 0; start < writes.length; start += CHUNK_SIZE) {
      const chunk = writes.slice(start, start + CHUNK_SIZE);
      await target.commit(chunk);
      written += chunk.length;
    }
    say(written === 0 ? 'Nothing to write.' : `Done: wrote ${written} documents.`);
  }
  return {
    applied: apply,
    counts,
    skipped,
    written,
    plan: plan.map((p) => [p.action, p.entry.path]),
  };
}

export async function main(argv = process.argv.slice(2)) {
  const values = parseCliArgs(argv[0] === '--' ? argv.slice(1) : argv);
  if (values.help) {
    console.log(HELP);
    return;
  }
  const options = resolveOptions(values);
  await copySubtree({
    source: openDatabase({ project: options.project, database: options.source }),
    target: openDatabase({ project: options.project, database: options.target }),
    kind: options.kind,
    id: options.id,
    apply: options.apply,
    overwrite: options.overwrite,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    if (error instanceof SeedError) console.error(error.message);
    else console.error(error);
    process.exit(1);
  });
}
