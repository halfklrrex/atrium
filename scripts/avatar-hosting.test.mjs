// Guard for the Hosting rewrite of the public avatar function (PROFILE-1): `/avatar/**` must reach the
// `avatar` function in europe-west1, come before the SPA catch-all, carry the long-lived cache header,
// and not collide with a route or file of the web app. Storage stays deny-all: pictures are served only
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

test('/avatar/** is cached for a year and marked immutable (the URL carries ?v=)', () => {
  const rule = app.headers.find((entry) => entry.source === '/avatar/**');
  assert.ok(rule, 'no header rule for /avatar/**');
  assert.deepEqual(rule.headers, [
    { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
  ]);
  const all = app.headers.findIndex((entry) => entry.source === '**');
  assert.ok(
    app.headers.indexOf(rule) > all,
    'the avatar rule must come after the ** no-cache rule',
  );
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
