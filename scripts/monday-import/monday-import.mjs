// One-off import of monday.com boards into an existing Atrium workspace (spec:
// docs/specs/IMPORT-2-monday-api-one-off.md). Reads monday through its GraphQL API (queries only,
// cached under .private/), writes Atrium with admin rights through the Firestore and Storage REST
// APIs (rules bypassed, like the Admin SDK), exactly in the shape the app writes.
//
//   Fetch only (monday API, cached):   pnpm monday:import --fetch-only
//   Dry run (default, writes nothing): pnpm monday:import --workspace <id> --owner <uid> [--ai-uid <uid>]
//   Write:                             ... --yes
//   Scratch boards:                    ... --scratch <label>      (own ids, "Scratch <label>: " names)
//   Remove what a run created:         ... [--scratch <label>] --remove [--yes]
//   Production:                        add --project atrium-board (gcloud token); emulator otherwise
//
// No real ids, names or board content belong in the repo: pass ids on the command line; the token,
// the cache, the manifests and the reports stay in the gitignored .private/ folder.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { FIRESTORE_DATABASE_ID } from '@atrium/shared';
import { portOffset, ports, repoRoot } from '../env.mjs';
import { createClient, emulatorHost, gcloudAccessToken } from '../showcase/seed-showcase.mjs';
import { applyPlan, applyRemoval, newManifest, planRemoval, verifyImport } from './apply.mjs';
import { docId } from './map.mjs';
import { ImportError, createMondayClient, fetchSnapshot, readMondayToken } from './monday-api.mjs';
import { buildPlan, formatReport } from './plan.mjs';
import { createStorageRest } from './storage-rest.mjs';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const LABEL = /^[A-Za-z0-9_-]{1,40}$/;
const CREATE_BOARD_ROLES = ['owner', 'admin', 'member'];
export const CANONICAL_ORIGIN = 'https://atrium-workboards.web.app';

const HELP = `Import monday.com boards into an Atrium workspace. Dry run unless --yes is given.

Source (monday.com, read only):
  --boards <id,id>           monday board ids (default: the Roadmap and Decisions & Questions ids
                             in .private/project-ids.md)
  --fetch-only               Fetch (or reuse the cache), print the source counts, stop
  --refetch                  Ignore the cache and fetch again (uses API calls)
  --max-api-calls <n>        Budget for this run (default 30)
  --page-size <n>            Items per monday page (default 50)
  --monday-api-version <v>   Sent as API-Version (default: monday's current version)
  --snapshot <file>          Use this snapshot JSON instead of monday (tests, emulator demos)
  Token: MONDAY_API_TOKEN, or the gitignored file .private/monday-token. Never printed.

Target (Atrium):
  --emulator                 Local emulators (default; this copy's ports from ATRIUM_PORT_OFFSET)
  --project <id>             Production, with \`gcloud auth print-access-token\`
  --database <id>            Firestore database (default ${FIRESTORE_DATABASE_ID})
  --bucket <name>            Storage bucket (default <project>.firebasestorage.app)
  --workspace <id>           The workspace the boards go into (required)
  --owner <uid>              Owner of the boards and author of the posts (required)
  --ai-uid <uid>             Author of the posts signed "Ophelia" or "Ava" (default: the owner)
  --scratch <label>          Scratch copy: other ids and board names starting "Scratch <label>: "
  --app-origin <url>         Origin of the rewritten item links (default ${CANONICAL_ORIGIN})

Actions:
  --yes                      Write (without it: dry run with the verification report)
  --remove                   Remove what this target's import created (dry run unless --yes)
  --include-later-changes    With --remove: also delete documents added under the boards later
  --verbose                  List every refused cell and unresolved link
  --no-quota-project         Do not send x-goog-user-project (production only)
  --help
`;

export function parseCliArgs(argv) {
  return parseArgs({
    args: argv[0] === '--' ? argv.slice(1) : argv,
    options: {
      boards: { type: 'string' },
      'fetch-only': { type: 'boolean', default: false },
      refetch: { type: 'boolean', default: false },
      'max-api-calls': { type: 'string' },
      'page-size': { type: 'string' },
      'monday-api-version': { type: 'string' },
      snapshot: { type: 'string' },
      emulator: { type: 'boolean', default: false },
      project: { type: 'string' },
      database: { type: 'string' },
      bucket: { type: 'string' },
      workspace: { type: 'string' },
      owner: { type: 'string' },
      'ai-uid': { type: 'string' },
      scratch: { type: 'string' },
      'app-origin': { type: 'string' },
      yes: { type: 'boolean', default: false },
      remove: { type: 'boolean', default: false },
      'include-later-changes': { type: 'boolean', default: false },
      verbose: { type: 'boolean', default: false },
      'no-quota-project': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  }).values;
}

/** The monday board ids named in .private/project-ids.md (Roadmap, then Decisions & Questions). */
export function boardIdsFromPrivateNotes(text) {
  const find = (label) => new RegExp(`${label}[^\\n]*?board id:\\s*(\\d+)`, 'i').exec(text)?.[1];
  return [find('Roadmap'), find('Decisions')].filter(Boolean);
}

const positiveInt = (value, flag, fallback) => {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 1000)
    throw new ImportError(`${flag} must be a whole number from 1 to 1000.`);
  return n;
};

/** Validates the arguments; returns the options (throws an ImportError). */
export function resolveOptions(values, { privateDir = join(repoRoot, '.private') } = {}) {
  if (values.emulator && values.project)
    throw new ImportError('Pass --emulator or --project, not both.');
  if (values.project && !/^[a-z][a-z0-9-]{4,29}$/.test(values.project)) {
    throw new ImportError(`"${values.project}" is not a valid Firebase project id.`);
  }
  if (values.database !== undefined && !/^[a-z][a-z0-9-]{2,61}[a-z0-9]$/.test(values.database)) {
    throw new ImportError(`"${values.database}" is not a valid Firestore database id.`);
  }
  for (const flag of ['workspace', 'owner', 'ai-uid']) {
    if (values[flag] !== undefined && !ID.test(values[flag])) {
      throw new ImportError(`--${flag} must be a plain id (letters, digits, "-" or "_").`);
    }
  }
  if (values.scratch !== undefined && !LABEL.test(values.scratch)) {
    throw new ImportError('--scratch must be a short label (letters, digits, "-" or "_").');
  }
  // "live" names the real import's ids and manifest, so a scratch removal would delete it.
  if (values.scratch?.toLowerCase() === 'live') {
    throw new ImportError('--scratch cannot be "live": that name belongs to the real import.');
  }
  if (!values['fetch-only'] && (!values.workspace || !values.owner)) {
    throw new ImportError('Pass --workspace <id> and --owner <uid> (see .private/project-ids.md).');
  }
  if (values['ai-uid'] && values['ai-uid'] === values.owner) {
    throw new ImportError('--ai-uid is the same as --owner; leave it out instead.');
  }
  let boardIds;
  if (values.boards) {
    boardIds = values.boards.split(',').map((s) => s.trim());
  } else if (!values.snapshot) {
    const notes = join(privateDir, 'project-ids.md');
    boardIds = existsSync(notes) ? boardIdsFromPrivateNotes(readFileSync(notes, 'utf8')) : [];
    if (boardIds.length === 0) {
      throw new ImportError(
        'Pass --boards <id,id>: no monday board ids found in .private/project-ids.md.',
      );
    }
  }
  if (boardIds?.some((id) => !/^\d{1,20}$/.test(id)))
    throw new ImportError('--boards takes numeric monday board ids.');
  const production = Boolean(values.project);
  const project = values.project ?? 'atrium-board';
  const database = values.database ?? FIRESTORE_DATABASE_ID;
  const appOrigin = values['app-origin'] ?? CANONICAL_ORIGIN;
  if (!/^https?:\/\/[^\s/]+$/.test(appOrigin))
    throw new ImportError('--app-origin must look like https://host.');
  return {
    target: production ? 'production' : 'emulator',
    project,
    database,
    bucket: values.bucket ?? `${project}.firebasestorage.app`,
    workspaceId: values.workspace,
    ownerUid: values.owner,
    aiUid: values['ai-uid'],
    label: values.scratch ?? null,
    boardIds,
    snapshot: values.snapshot ? resolve(values.snapshot) : null,
    fetchOnly: values['fetch-only'],
    refetch: values.refetch,
    maxCalls: positiveInt(values['max-api-calls'], '--max-api-calls', 30),
    pageSize: positiveInt(values['page-size'], '--page-size', 50),
    apiVersion: values['monday-api-version'],
    appOrigin,
    write: values.yes,
    remove: values.remove,
    includeForeign: values['include-later-changes'],
    verbose: values.verbose,
    quotaProject: production && !values['no-quota-project'] ? project : undefined,
    privateDir,
  };
}

/** The id seed and the manifest folder of a target: one per project, database, workspace and label. */
export function targetOf(options) {
  const label = options.label ?? 'live';
  const key = [options.target, options.project, options.database, options.workspaceId, label].join(
    '_',
  );
  return {
    seed: `monday-import/v1/${options.project}/${options.database}/${options.workspaceId}/${label}`,
    dir: join(options.privateDir, 'monday-import', 'targets', key),
    namePrefix: options.label ? `Scratch ${options.label}: ` : '',
  };
}

function storageClient(options) {
  if (options.target === 'emulator') {
    const host =
      process.env.FIREBASE_STORAGE_EMULATOR_HOST || `127.0.0.1:${ports(portOffset()).storage}`;
    emulatorHost({ FIRESTORE_EMULATOR_HOST: host }); // the same "local only" check
    return createStorageRest({
      origin: `http://${host}`,
      bucket: options.bucket,
      getToken: () => 'owner',
    });
  }
  let token;
  return createStorageRest({
    origin: 'https://storage.googleapis.com',
    bucket: options.bucket,
    quotaProject: options.quotaProject,
    getToken: () => (token ??= gcloudAccessToken()),
  });
}

const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
const writePrivate = (file, text) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, text, { mode: 0o600 });
};

async function loadSnapshot(options, log) {
  if (options.snapshot) {
    const snapshot = readJson(options.snapshot);
    if (!snapshot) throw new ImportError(`No snapshot at ${options.snapshot}.`);
    return { snapshot, assetsDir: dirname(options.snapshot), apiCalls: 0 };
  }
  const cacheDir = join(options.privateDir, 'monday-import', 'cache');
  const client = createMondayClient({
    token: readMondayToken({ privateDir: options.privateDir }),
    maxCalls: options.maxCalls,
    apiVersion: options.apiVersion,
  });
  try {
    const snapshot = await fetchSnapshot({
      client,
      boardIds: options.boardIds,
      cacheDir,
      pageSize: options.pageSize,
      refetch: options.refetch,
      log,
    });
    return { snapshot, assetsDir: cacheDir, apiCalls: snapshot.apiCalls };
  } finally {
    log(`monday API calls this run: ${client.calls}`);
  }
}

function sourceCounts(snapshot) {
  const lines = [];
  for (const b of snapshot.boards) {
    const posts = b.items
      .flatMap((i) => [i, ...(i.subitems ?? [])])
      .flatMap((i) => i.updates ?? []);
    lines.push(
      `  monday board ${b.id}: ${b.items.length} items (+${b.items.reduce((n, i) => n + (i.subitems?.length ?? 0), 0)} subitems), ` +
        `${b.groups.length} groups, ${b.columns.length} columns, ${posts.length} updates, ` +
        `${posts.reduce((n, u) => n + (u.replies?.length ?? 0), 0)} replies`,
    );
  }
  const pictures = Object.values(snapshot.assets ?? {});
  lines.push(
    `  pictures downloaded: ${pictures.filter((a) => a.file).length}, failed: ${pictures.filter((a) => !a.file).length}`,
  );
  return lines;
}

export async function main(argv = process.argv.slice(2), log = console.log) {
  const values = parseCliArgs(argv);
  if (values.help) {
    log(HELP);
    return;
  }
  const options = resolveOptions(values);

  if (options.fetchOnly) {
    const { snapshot } = await loadSnapshot(options, log);
    for (const line of sourceCounts(snapshot)) log(line);
    return;
  }

  const target = targetOf(options);
  const manifestFile = join(target.dir, 'manifest.json');
  const manifest = readJson(manifestFile) ?? newManifest({ ...options, privateDir: undefined });
  const save = (m) => writePrivate(manifestFile, `${JSON.stringify(m, null, 1)}\n`);
  const client = createClient(options);
  const storage = storageClient(options);
  log(
    `${options.write ? '' : 'Dry run: '}monday import -> ${client.describe}, ${storage.describe}`,
  );
  log(
    `  target ${options.label ? `scratch "${options.label}"` : 'live'}; manifest ${manifestFile}`,
  );

  if (options.remove) {
    const removal = await planRemoval({ client, manifest });
    log(
      `  remove: ${removal.documents.length} documents, ${removal.pictures.length} pictures, ${removal.boards.length} boards`,
    );
    if (removal.foreign.length) {
      log(`  ${removal.foreign.length} documents under these boards were added after the import:`);
      for (const p of removal.foreign.slice(0, 20)) log(`    ${p}`);
    }
    if (!options.write) {
      log('Dry run: nothing deleted. Add --yes to delete.');
      return;
    }
    await applyRemoval({
      client,
      storage,
      manifest,
      removal,
      includeForeign: options.includeForeign,
      save,
      log,
    });
    return;
  }

  // ---- preflight: the workspace and the people ----
  const workspace = await client.getDoc(`workspaces/${options.workspaceId}`);
  if (!workspace)
    throw new ImportError(
      `Workspace "${options.workspaceId}" does not exist in ${client.describe}.`,
    );
  const role = workspace.roles?.[options.ownerUid];
  if (
    !CREATE_BOARD_ROLES.includes(role) ||
    !(workspace.memberIds ?? []).includes(options.ownerUid)
  ) {
    throw new ImportError(
      `"${options.ownerUid}" may not create boards in workspace "${options.workspaceId}" (role: ${role ?? 'none'}).`,
    );
  }
  if (options.aiUid && !(workspace.memberIds ?? []).includes(options.aiUid)) {
    throw new ImportError(`--ai-uid "${options.aiUid}" is not a member of the workspace.`);
  }
  log(
    `  workspace "${workspace.name}"; owner role ${role}${options.aiUid ? `; AI author ${workspace.roles?.[options.aiUid] ?? 'member'}` : ''}`,
  );

  const { snapshot, assetsDir } = await loadSnapshot(options, log);
  for (const line of sourceCounts(snapshot)) log(line);

  const profiles = {};
  for (const uid of [options.ownerUid, options.aiUid].filter(Boolean)) {
    const user = await client.getDoc(`users/${uid}`);
    profiles[uid] = { displayName: user?.displayName, photoURL: user?.photoURL ?? null };
  }
  const ours = new Set(snapshot.boards.map((b) => docId(target.seed, 'board', b.id)));
  const rootPositions = (await client.runQuery('boards', { workspaceId: options.workspaceId }))
    .filter((b) => b.data.folderId === null && !ours.has(b.id))
    .map((b) => b.data.position);
  const readAsset = (asset) => {
    const file = join(assetsDir, asset.file);
    return existsSync(file) ? readFileSync(file) : null;
  };
  const { plan, report } = buildPlan(snapshot, {
    seed: target.seed,
    workspaceId: options.workspaceId,
    ownerUid: options.ownerUid,
    aiUid: options.aiUid,
    profiles,
    rootPositions,
    namePrefix: target.namePrefix,
    appOrigin: options.appOrigin,
    readAsset,
    now: new Date(),
  });
  const lines = formatReport(report, { verbose: options.verbose });
  for (const line of lines) log(line);
  writePrivate(
    join(target.dir, 'report.txt'),
    `${formatReport(report, { verbose: true }).join('\n')}\n`,
  );
  writePrivate(
    join(target.dir, 'attributions.tsv'),
    `monday post\tsigned\tauthor\tsignatures rewritten\tfirst line (as imported)\n${report.attributions.map((a) => `${a.mondayPostId}\t${a.name}\t${a.author}\t${a.rewritten}\t${a.firstLine.replace(/\t/g, ' ')}`).join('\n')}\n`,
  );
  const done = plan.boards.filter((b) => manifest.created[b.path]).length;
  log(
    `  already written by an earlier run: ${Object.keys(manifest.created).length} documents (${done} boards)`,
  );

  if (!options.write) {
    log('');
    log(
      'Dry run: nothing was written. Full report in the target folder above. Add --yes to write.',
    );
    return;
  }
  await applyPlan({
    client,
    storage,
    plan,
    manifest,
    save,
    readFile: (file) => readFileSync(join(assetsDir, file)),
    log,
  });
  const problems = await verifyImport({ client, storage, plan });
  if (problems.length) {
    log(`Verification FAILED (${problems.length}):`);
    for (const p of problems) log(`  ${p}`);
    process.exitCode = 2;
  } else {
    log(
      `Verified: ${report.totals.items + report.totals.subitems} items, ${report.totals.updates} updates, ${report.totals.replies} replies and ${report.totals.pictures} pictures are in Atrium.`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    const known =
      error instanceof ImportError || String(error?.code ?? '').startsWith('ERR_PARSE_ARGS');
    console.error(known ? `Error: ${error.message}` : error);
    process.exit(1);
  });
}
