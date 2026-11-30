import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyzeDist, formatReport, initialAssets } from './bundle-report.mjs';

test('initialAssets: scripts, modulepreload and stylesheets count, prefetch does not', () => {
  const html = `<html><head>
    <script type="module" crossorigin src="/assets/index-a.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-b.js">
    <link rel="stylesheet" crossorigin href="/assets/index-c.css">
    <link rel="prefetch" href="/assets/lazy-d.js">
    <link rel="icon" href="/favicon.svg">
  </head></html>`;
  assert.deepEqual([...initialAssets(html)].sort(), [
    'assets/index-a.js',
    'assets/index-c.css',
    'assets/vendor-b.js',
  ]);
});

test('analyzeDist: sizes, ordering by gzip and the initial split', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-report-'));
  try {
    mkdirSync(join(dir, 'assets'));
    writeFileSync(
      join(dir, 'index.html'),
      '<script type="module" src="/assets/index-a.js"></script>',
    );
    writeFileSync(join(dir, 'assets', 'index-a.js'), 'x'.repeat(1000));
    // Incompressible-ish content so the lazy chunk is bigger than the entry after gzip.
    const noise = Array.from({ length: 4000 }, (_, i) => (i * 2654435761) % 997).join(',');
    writeFileSync(join(dir, 'assets', 'lazy-b.js'), noise);
    writeFileSync(join(dir, 'assets', 'style-c.css'), 'a{color:red}');
    writeFileSync(join(dir, 'assets', 'logo.png'), 'not counted');

    const report = analyzeDist(dir);
    assert.equal(report.files.length, 3);
    assert.equal(report.files[0].file, 'assets/lazy-b.js');
    assert.equal(report.files.find((f) => f.file === 'assets/index-a.js').initial, true);
    assert.equal(report.files.find((f) => f.file === 'assets/lazy-b.js').initial, false);
    assert.equal(report.css.files, 1);
    assert.equal(report.initial.files, 1);
    assert.ok(report.total.gzip < report.total.raw);

    const text = formatReport(report, { top: 1 });
    assert.match(text, /assets\/lazy-b\.js/);
    assert.doesNotMatch(text, /index-a\.js/);
    assert.match(text, /Total: 3 files/);
    assert.match(formatReport(report, { markdown: true }), /^\| file \| type/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
