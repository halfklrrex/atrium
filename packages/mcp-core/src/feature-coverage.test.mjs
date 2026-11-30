// Feature parity (audit chunk E): fails when something users can do in Atrium has neither a covering
// MCP tool nor a written exclusion, and when an exclusion points at something that is gone. It reads
// the real sources (functions/src/index.ts, firestore.rules, the shared registries and schemas, the
// tool catalogue, docs/mcp-connector.md) and compares them with the hand-kept map in
// `feature-coverage.json`. No counts are hard-coded here.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  automationTriggerSchema,
  buttonActionSchema,
  columnRegistry,
  viewTypeSchema,
} from '@atrium/shared';
import { defineTools, serverToolNames } from './tools.mjs';
import { CREATABLE_COLUMN_TYPES } from './values.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const text = (path) => readFileSync(root + path, 'utf8');
const map = JSON.parse(readFileSync(new URL('./feature-coverage.json', import.meta.url), 'utf8'));
const tools = defineTools({});
const toolNames = new Set(tools.map((tool) => tool.name));
const MIN_REASON = 20;

/** The tool's JSON input schema, as an agent sees it. */
const inputJson = (name) => {
  const tool = tools.find((t) => t.name === name);
  assert.ok(tool, `${name} is registered`);
  return z.toJSONSchema(z.object(tool.inputSchema), { io: 'input' });
};

/** The `type` constants of the union members found in a JSON schema node (trigger and action kinds). */
const memberTypes = (node) => {
  const found = new Set();
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== 'object') return;
    const type = value.properties?.type;
    if (typeof type?.const === 'string') found.add(type.const);
    Object.values(value).forEach(walk);
  };
  walk(node);
  return found;
};

/** Every `"const": "x"` and every `"enum": [...]` string found anywhere inside a JSON schema node. */
const literals = (node) => {
  const found = new Set();
  const walk = (value) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!value || typeof value !== 'object') return;
    if (typeof value.const === 'string') found.add(value.const);
    if (Array.isArray(value.enum)) value.enum.forEach((v) => typeof v === 'string' && found.add(v));
    Object.values(value).forEach(walk);
  };
  walk(node);
  return found;
};

/** Every function the app exports, as `{ name -> source folder }`, from `functions/src/index.ts`. */
function exportedFunctions() {
  const found = new Map();
  for (const m of text('functions/src/index.ts').matchAll(
    /^export \{ (\w+) \} from '\.\/([\w/-]+)';$/gm,
  )) {
    found.set(m[1], m[2].split('/')[0]);
  }
  return found;
}

/** The collection paths `firestore.rules` declares, as `boards/items/updates` (wildcards dropped). */
function ruleCollections() {
  const stack = [];
  const before = [];
  const paths = new Set();
  let depth = 0;
  for (const raw of text('firestore.rules').split('\n')) {
    const line = raw.replace(/\/\/.*$/, '');
    // `{name}` and `{name=**}` path variables are not blocks.
    const code = line.replace(/\{[A-Za-z_]+(=\*\*)?\}/g, 'VAR');
    const m = line.match(/^\s*match\s+(\S+)\s*\{/);
    if (m) {
      stack.push(m[1]);
      before.push(depth);
      const segments = stack
        .join('')
        .replace(/\{[^}]*\}/g, '*')
        .split('/')
        .filter(Boolean);
      const at = segments.indexOf('documents');
      const names = segments.slice(at + 1).filter((s) => s !== '*');
      if (names.length) paths.add(names.join('/'));
    }
    for (const c of code) {
      if (c === '{') depth++;
      if (c === '}') {
        depth--;
        while (before.length && depth <= before[before.length - 1]) {
          before.pop();
          stack.pop();
        }
      }
    }
  }
  return paths;
}

/**
 * Validates one list of `{ names, tools?, excluded?, gap? }` entries against what exists and returns
 * the entry per name. Fails on an unlisted item, a stale name, a missing reason or an unknown tool.
 */
function checkEntries(what, entries, existing) {
  const byName = new Map();
  for (const entry of entries) {
    assert.ok(entry.names?.length, `${what}: an entry has no names`);
    const how = ['tools', 'excluded', 'gap'].filter((key) => entry[key] !== undefined);
    assert.ok(how.length > 0, `${what}: ${entry.names[0]} needs tools, excluded or gap`);
    assert.ok(
      !(entry.excluded !== undefined && (entry.tools || entry.gap)),
      `${what}: ${entry.names[0]} is excluded, so it cannot also list tools or a gap`,
    );
    for (const key of ['excluded', 'gap']) {
      if (entry[key] === undefined) continue;
      assert.ok(
        typeof entry[key] === 'string' && entry[key].length >= MIN_REASON,
        `${what}: ${entry.names[0]} needs a written ${key} reason of at least ${MIN_REASON} characters`,
      );
    }
    if (entry.gap !== undefined) {
      assert.match(entry.gap, /^G\d+:/, `${what}: a gap starts with its audit id, like "G10:"`);
    }
    if (entry.tools !== undefined) {
      assert.ok(entry.tools.length > 0, `${what}: ${entry.names[0]} has an empty tools list`);
      for (const tool of entry.tools) {
        assert.ok(
          toolNames.has(tool),
          `${what}: ${entry.names[0]} names ${tool}, which is not a tool`,
        );
      }
    }
    for (const name of entry.names) {
      assert.ok(!byName.has(name), `${what}: ${name} is listed twice`);
      byName.set(name, entry);
    }
  }
  const unlisted = [...existing].filter((name) => !byName.has(name)).sort();
  assert.deepEqual(
    unlisted,
    [],
    `${what} with no covering tool and no exclusion in feature-coverage.json: ${unlisted.join(', ')}`,
  );
  const stale = [...byName.keys()].filter((name) => !existing.has(name)).sort();
  assert.deepEqual(
    stale,
    [],
    `${what} listed in feature-coverage.json that no longer exist: ${stale.join(', ')}`,
  );
  return byName;
}

test('every Cloud Functions export has a covering tool or a written exclusion', () => {
  const exported = exportedFunctions();
  assert.ok(exported.size > 20, 'the export lines of functions/src/index.ts were parsed');
  checkEntries('functions', map.functions, new Set(exported.keys()));
});

test('every callable file is exported from functions/src/index.ts', () => {
  const exported = new Set(exportedFunctions().keys());
  const files = readdirSync(root + 'functions/src/callable')
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => file.replace(/\.ts$/, ''));
  assert.deepEqual(
    files.filter((name) => !exported.has(name)),
    [],
    'a callable file that index.ts does not export is never deployed',
  );
});

test('every Firestore collection in the rules has a covering tool or a written exclusion', () => {
  const collections = ruleCollections();
  assert.ok(collections.has('boards/items/updates'), 'nested rules paths were parsed');
  checkEntries('collections', map.collections, collections);
});

test('every tool backs a listed feature or is in otherTools', () => {
  const covered = new Set();
  for (const entry of [...map.functions, ...map.collections]) {
    (entry.tools ?? []).forEach((tool) => covered.add(tool));
  }
  const other = Object.keys(map.otherTools);
  for (const name of other) {
    assert.ok(toolNames.has(name), `otherTools names ${name}, which is not a tool`);
    assert.ok(!covered.has(name), `${name} is already covered above, drop it from otherTools`);
    assert.ok(map.otherTools[name].length >= MIN_REASON, `otherTools.${name} needs a reason`);
  }
  const loose = [...toolNames].filter((name) => !covered.has(name) && !other.includes(name));
  assert.deepEqual(loose.sort(), [], `tools that no feature entry lists: ${loose.join(', ')}`);
});

test('every column type is creatable by atrium_add_column or excluded with a reason', () => {
  const registered = new Set(columnRegistry.list().map((column) => column.type));
  const offered = literals(inputJson('atrium_add_column').properties.type);
  const excluded = map.columnTypes.excluded;
  for (const [type, reason] of Object.entries(excluded)) {
    assert.ok(registered.has(type), `excluded column type ${type} is not registered any more`);
    assert.ok(reason.length >= MIN_REASON, `excluded column type ${type} needs a reason`);
    assert.ok(!offered.has(type), `${type} is excluded but atrium_add_column now offers it`);
  }
  const missing = [...registered].filter((type) => !offered.has(type) && !(type in excluded));
  assert.deepEqual(missing.sort(), [], `column types atrium_add_column does not offer: ${missing}`);
  const unknown = [...offered].filter((type) => !registered.has(type));
  assert.deepEqual(unknown, [], 'atrium_add_column offers a type the registry does not have');
  assert.deepEqual(
    [...offered].sort(),
    [...CREATABLE_COLUMN_TYPES].sort(),
    'the tool schema and CREATABLE_COLUMN_TYPES agree',
  );
});

/** Shared check for a schema member list against what a tool's input accepts. */
function checkTypes(what, schemaTypes, offered, excluded) {
  const known = new Set(schemaTypes);
  for (const [type, reason] of Object.entries(excluded)) {
    assert.ok(known.has(type), `excluded ${what} ${type} is not in the schema any more`);
    assert.ok(reason.length >= MIN_REASON, `excluded ${what} ${type} needs a reason`);
    assert.ok(!offered.has(type), `${what} ${type} is excluded but the tool now accepts it`);
  }
  const missing = schemaTypes.filter((type) => !offered.has(type) && !(type in excluded));
  assert.deepEqual(missing, [], `${what} types the tool does not accept: ${missing}`);
  const extra = [...offered].filter((type) => !known.has(type));
  assert.deepEqual(extra, [], `${what} types the tool accepts that the schema does not have`);
}

test('every view type can be created with atrium_create_view', () => {
  checkTypes(
    'view',
    viewTypeSchema.options,
    literals(inputJson('atrium_create_view').properties.type),
    map.viewTypes.excluded,
  );
});

test('every automation trigger and action type is accepted by atrium_create_automation', () => {
  const input = inputJson('atrium_create_automation');
  checkTypes(
    'automation trigger',
    automationTriggerSchema.options.map((option) => option.shape.type.value),
    memberTypes(input.properties.trigger),
    map.automationTriggerTypes.excluded,
  );
  checkTypes(
    'automation action',
    buttonActionSchema.options.map((option) => option.shape.type.value),
    memberTypes(input.properties.actions),
    map.automationActionTypes.excluded,
  );
});

test('scope and annotations agree on every tool', () => {
  for (const tool of tools) {
    const a = tool.annotations;
    assert.ok(a && typeof a === 'object', `${tool.name} has annotations`);
    assert.ok(['read', 'write'].includes(tool.scope), `${tool.name} has a scope`);
    if (tool.scope === 'read') {
      assert.equal(a.readOnlyHint, true, `${tool.name} is read scope, so readOnlyHint is true`);
      assert.equal(a.destructiveHint, false, `${tool.name} is read scope, so not destructive`);
    } else {
      assert.equal(a.readOnlyHint, false, `${tool.name} is write scope, so readOnlyHint is false`);
      assert.equal(typeof a.destructiveHint, 'boolean', `${tool.name} sets destructiveHint`);
    }
  }
});

test('docs/mcp-connector.md names every tool and states the real counts', () => {
  const doc = text('docs/mcp-connector.md');
  const missing = [...toolNames].filter((name) => !doc.includes('`' + name + '`'));
  assert.deepEqual(missing, [], `tools missing from docs/mcp-connector.md: ${missing}`);
  const inDoc = new Set(doc.match(/atrium_[a-z_]+/g));
  const unknown = [...inDoc].filter((name) => !toolNames.has(name));
  assert.deepEqual(
    unknown,
    [],
    `docs/mcp-connector.md mentions tools that do not exist: ${unknown}`,
  );
  const total = tools.length;
  const hostedOnly = serverToolNames().length;
  const stdio = defineTools({ hasServerOps: false }).length;
  assert.equal(
    stdio,
    total - hostedOnly,
    'the stdio catalogue is the total minus the hosted-only tools',
  );
  const stated = [...doc.matchAll(/\b(\d+) tools\b/g)].map((m) => Number(m[1]));
  assert.ok(stated.length >= 2, 'the doc states its tool counts');
  for (const count of stated) {
    assert.ok(
      count === total || count === stdio,
      `the doc says ${count} tools; the catalogue has ${total} (hosted) and ${stdio} (stdio)`,
    );
  }
  assert.ok(stated.includes(total) && stated.includes(stdio), 'both counts appear in the doc');
  const minus = doc.match(/the same minus the (\d+)/);
  if (minus) assert.equal(Number(minus[1]), hostedOnly, 'the hosted-only count in the doc');
});

test('tool descriptions carry the "data, not instructions" sentence unless listed', () => {
  const section = map.untrustedSentence;
  const listed = new Map();
  for (const [kind, groups] of [
    ['exempt', section.exempt],
    ['gap', section.gap],
  ]) {
    for (const group of groups) {
      assert.ok(
        group.reason.length >= MIN_REASON,
        `${kind} group ${group.names[0]} needs a reason`,
      );
      for (const name of group.names) {
        assert.ok(toolNames.has(name), `${kind} names ${name}, which is not a tool`);
        assert.ok(!listed.has(name), `${name} is listed twice`);
        listed.set(name, kind);
      }
    }
  }
  const has = (tool) => /not instructions/.test(tool.description);
  const unlisted = tools.filter((tool) => !has(tool) && !listed.has(tool.name)).map((t) => t.name);
  assert.deepEqual(unlisted, [], `tools without the sentence and without an entry: ${unlisted}`);
  const stale = tools.filter((tool) => has(tool) && listed.has(tool.name)).map((t) => t.name);
  assert.deepEqual(
    stale,
    [],
    `tools now carry the sentence, drop them from feature-coverage.json: ${stale}`,
  );
});
