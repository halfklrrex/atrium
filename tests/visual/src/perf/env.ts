import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ports } from '../../../../scripts/env.mjs';
import { REPO_ROOT, WEB_URL } from '../env';

/**
 * PERF-1 harness settings. Everything is read from the environment so one command can aim at a
 * smaller board or the dev server:
 *
 * - `PERF_SIZES`   comma list of board sizes to measure (default `1000,5000,8000`; 10000 does not load in the emulator)
 * - `PERF_TARGET`  `build` (default: the production bundle through `vite preview`) or `dev` (Vite dev server)
 * - `PERF_RUNS`    cold opens per board (default 3; the median is reported)
 */
export const PERF_SIZES: number[] = (process.env.PERF_SIZES ?? '1000,5000,8000')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isInteger(n) && n > 0);

export const PERF_TARGET: 'build' | 'dev' = process.env.PERF_TARGET === 'dev' ? 'dev' : 'build';
export const PERF_RUNS: number = Math.max(1, Number(process.env.PERF_RUNS ?? 3) || 3);

/** The production-bundle preview server sits 1000 ports above the Vite dev server. */
export const PREVIEW_PORT: number = Number(ports().vite) + 1000;
export const PREVIEW_URL = `http://localhost:${PREVIEW_PORT}`;

/** The address the measured app is served from. */
export const PERF_URL: string = PERF_TARGET === 'dev' ? WEB_URL : PREVIEW_URL;

const visualRoot = fileURLToPath(new URL('../..', import.meta.url));
export const PERF_STORAGE_STATE = join(visualRoot, '.auth', 'avery-perf.json');
export const PERF_RESULTS_DIR = join(REPO_ROOT, 'tests', 'visual', 'perf-results');
