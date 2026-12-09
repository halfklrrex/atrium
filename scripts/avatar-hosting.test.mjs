// Guard for the Hosting rewrite of the public avatar function (PROFILE-1): `/avatar/**` must reach the
// `avatar` function in europe-west1, come before the SPA catch-all, keep Hosting from overriding the
// function's Cache-Control, and not collide with a route or file of the web app. Storage stays deny-all: pictures are served only
// by the function.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoRoot } from './env.mjs';

const config = JSON.parse(readFileSync(join(repoRoot, 'firebase.json'), 'utf8'));
const app = config.hosting.find((site) => site.target === 'app');
const rewrites = app.rewrites;

test('/avatar/** is rewritten to the avatar function in europe-west1', () => {
  const rewrite = rewrites.find((entry) => entry.source === '/avatar/**');
  assert.ok(rewrite, 'no rewrite for /avatar/**');
  assert.deepEqual(rewrite.function, { functionId: 'avatar', region: 'europe-west1' });
});

test('the avatar rewrite precedes the catch-all', () => {
  const catchAll = rewrites.findIndex((entry) => entry.source === '**');
  assert.ok(catchAll >= 0, 'the app target lost its ** -> /index.html catch-all');
  const index = rewrites.findIndex((entry) => entry.source === '/avatar/**');
  assert.ok(index >= 0 && index < catchAll, '/avatar/** must come before the catch-all');
});

// Hosting header rules override the function's own Cache-Control, so no rule may match /avatar/**:
// the function sets `immutable` on a picture and `no-store` on an error, and Hosting must not change
// either. Firebase header regexes are RE2 (no lookahead), hence the long catch-all expression.
const rule = app.headers.find((entry) => entry.regex && entry.regex.startsWith('^/($'));

/** Whether Hosting would apply a header rule to a request path. */
function matches(entry, path) {
  if (entry.regex) return new RegExp(entry.regex).test(path);
  // The only globs in the file are `**`, `**/*.@(a|b|c)`, `/x` and `/x/**`.
  let re = '';
  for (const token of entry.source.match(/\*\*\/|\*\*|\*|@\([^)]*\)|./g)) {
    if (token === '**/') re += '(?:.*/)?';
    else if (token === '**') re += '.*';
    else if (token === '*') re += '[^/]*';
    else if (token.startsWith('@(')) re += `(?:${token.slice(2, -1)})`;
    else re += token.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`).test(path);
}

test('no header rule matches /avatar/**, so the function sets its own Cache-Control', () => {
  assert.equal(
    app.headers.some((entry) => entry.source === '/avatar/**'),
    false,
    'a /avatar/** header rule would override the function (no-store on errors)',
  );
  assert.ok(rule, 'the catch-all no-cache rule must be the regex form');
  for (const path of ['/avatar/u1', '/avatar/', '/avatar/abc_DEF-1', '/avatar/u1/x']) {
    for (const entry of app.headers) {
      assert.equal(matches(entry, path), false, `${JSON.stringify(entry)} matches ${path}`);
    }
  }
});

test('the catch-all no-cache rule still covers everything else', () => {
  assert.deepEqual(rule.headers, [{ key: 'Cache-Control', value: 'no-cache' }]);
  for (const path of [
    '/',
    '/index.html',
    '/b/123',
    '/settings',
    '/avatar',
    '/avatars/u1',
    '/avatar-x/u1',
    '/a',
    '/av',
    '/ava',
    '/avat',
    '/avata',
    '/assets/index.js',
    '/mcp',
    '/api/x',
  ]) {
    assert.equal(matches(rule, path), true, path);
  }
});

test('the web app has no route or static file under /avatar', () => {
  const publicDir = join(repoRoot, 'apps/web/public');
  let names = [];
  try {
    names = readdirSync(publicDir);
  } catch {
    // no public folder: nothing can collide
  }
  assert.ok(!names.includes('avatar'), 'apps/web/public/avatar would be shadowed by the rewrite');
  const routes = readFileSync(join(repoRoot, 'apps/web/src/App.tsx'), 'utf8');
  assert.ok(
    !/path=["']\/?avatar(\/|["'])/.test(routes),
    'a web route under /avatar would be shadowed',
  );
});

test('Storage rules stay deny-all', () => {
  const rules = readFileSync(join(repoRoot, 'storage.rules'), 'utf8');
  assert.ok(/allow read, write: if false;/.test(rules), 'storage.rules must deny everything');
});
