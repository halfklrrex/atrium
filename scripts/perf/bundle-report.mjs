// PERF-1: a bundle report for the Vite build output, with no extra dependency (node:zlib only).
//
//   pnpm --filter @atrium/web exec vite build --outDir dist/perf   (or the normal `pnpm build`)
//   pnpm perf:bundle                         reads apps/web/dist/perf, else apps/web/dist
//   pnpm perf:bundle --dir <path> --top 20 --markdown
//
// It prints the biggest chunks (raw and gzip), the total, and which chunks the entry HTML loads up
// front ("initial": script, modulepreload and stylesheet links of index.html) versus lazy ones.
// Chunk names come from the file names, which Vite derives from the first module that created the chunk.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { repoRoot } from '../env.mjs';

const ASSET = /\.(js|css|mjs)$/;

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

/** Asset paths (relative to the dist folder) that index.html pulls in before the app starts. */
export function initialAssets(html) {
  const found = new Set();
  const attr = /<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]+)"[^>]*>/g;
  for (const match of html.matchAll(attr)) {
    const tag = match[0];
    const url = match[1];
    if (!ASSET.test(url.split('?')[0])) continue;
    const isLazy = /rel="prefetch"/.test(tag);
    if (!isLazy) found.add(url.replace(/^\//, ''));
  }
  return found;
}

/** Measures every js and css file of a build output. */
export function analyzeDist(dist) {
  const indexPath = join(dist, 'index.html');
  const initial = existsSync(indexPath)
    ? initialAssets(readFileSync(indexPath, 'utf8'))
    : new Set();
  const files = walk(dist)
    .filter((file) => ASSET.test(file))
    .map((file) => {
      const body = readFileSync(file);
      const rel = file
        .slice(dist.length + 1)
        .split('\\')
        .join('/');
      return {
        file: rel,
        name: basename(rel),
        kind: rel.endsWith('.css') ? 'css' : 'js',
        raw: statSync(file).size,
        gzip: gzipSync(body, { level: 9 }).length,
        initial: initial.has(rel),
      };
    })
    .sort((a, b) => b.gzip - a.gzip);
  const sum = (list, key) => list.reduce((total, f) => total + f[key], 0);
  const totals = (list) => ({ files: list.length, raw: sum(list, 'raw'), gzip: sum(list, 'gzip') });
  return {
    dist,
    files,
    total: totals(files),
    js: totals(files.filter((f) => f.kind === 'js')),
    css: totals(files.filter((f) => f.kind === 'css')),
    initial: totals(files.filter((f) => f.initial)),
  };
}

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

export function formatReport(report, { top = 15, markdown = false } = {}) {
  const lines = [];
  const head = ['file', 'type', 'initial', 'raw', 'gzip'];
  const rows = report.files
    .slice(0, top)
    .map((f) => [f.file, f.kind, f.initial ? 'yes' : 'lazy', kb(f.raw), kb(f.gzip)]);
  if (markdown) {
    lines.push(`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`);
    for (const row of rows) lines.push(`| ${row.join(' | ')} |`);
  } else {
    const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
    const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ');
    lines.push(line(head), line(widths.map((w) => '-'.repeat(w))));
    for (const row of rows) lines.push(line(row));
  }
  lines.push(
    '',
    `Total: ${report.total.files} files, ${kb(report.total.raw)} raw, ${kb(report.total.gzip)} gzip`,
    `JS: ${report.js.files} files, ${kb(report.js.raw)} raw, ${kb(report.js.gzip)} gzip`,
    `CSS: ${report.css.files} files, ${kb(report.css.raw)} raw, ${kb(report.css.gzip)} gzip`,
    `Loaded up front (index.html): ${report.initial.files} files, ${kb(report.initial.gzip)} gzip`,
  );
  return lines.join('\n');
}

function main() {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string' },
      top: { type: 'string', default: '15' },
      markdown: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
    },
  });
  const candidates = values.dir
    ? [resolve(values.dir)]
    : [resolve(repoRoot, 'apps/web/dist/perf'), resolve(repoRoot, 'apps/web/dist')];
  const dist = candidates.find((dir) => existsSync(join(dir, 'index.html')));
  if (!dist) {
    console.error(`No build output found (looked in ${candidates.join(', ')}). Run a build first.`);
    process.exit(1);
  }
  const report = analyzeDist(dist);
  if (values.json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatReport(report, { top: Number(values.top), markdown: values.markdown }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
