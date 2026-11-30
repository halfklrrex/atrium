// PERF-1: builds the web app as a production bundle that talks to the local emulators, then serves
// it with `vite preview`, so the performance spec measures what users run (minified, no dev-mode
// React, no HMR client) and not the Vite dev server.
//
// The bundle goes to apps/web/dist/perf (dist/ is gitignored) and never overwrites a normal build.
// Set PERF_SKIP_BUILD=1 to reuse the last one. The port is the dev server's port plus 1000.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { portOffset, ports, repoRoot } from '../env.mjs';

const webDir = resolve(repoRoot, 'apps/web');
const require = createRequire(resolve(webDir, 'package.json'));
const vitePkgPath = require.resolve('vite/package.json');
const vitePkg = JSON.parse(readFileSync(vitePkgPath, 'utf8'));
const viteBin = resolve(
  dirname(vitePkgPath),
  typeof vitePkg.bin === 'string' ? vitePkg.bin : vitePkg.bin.vite,
);

const p = ports();
const port = p.vite + 1000;
const outDir = 'dist/perf';
const env = {
  ...process.env,
  VITE_USE_EMULATORS: 'true',
  VITE_EMULATOR_AUTH_PORT: String(p.auth),
  VITE_EMULATOR_FIRESTORE_PORT: String(p.firestore),
  VITE_EMULATOR_FUNCTIONS_PORT: String(p.functions),
  VITE_EMULATOR_STORAGE_PORT: String(p.storage),
};

console.log(`[perf-build] ATRIUM_PORT_OFFSET=${portOffset()}  preview:${port}`);
const skip =
  process.env.PERF_SKIP_BUILD === '1' && existsSync(resolve(webDir, outDir, 'index.html'));
if (!skip) {
  const build = spawnSync(
    process.execPath,
    [viteBin, 'build', '--outDir', outDir, '--emptyOutDir'],
    { stdio: 'inherit', cwd: webDir, env },
  );
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const args = [viteBin, 'preview', '--outDir', outDir, '--port', String(port), '--strictPort'];
const child = spawn(process.execPath, args, { stdio: 'inherit', cwd: webDir, env });
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
