import { readFileSync, writeFileSync } from 'node:fs';
import { seedBigBoards } from '../../../../scripts/perf/seed-big-board.mjs';
import { FIRESTORE_HOST, PROJECT_ID, STORAGE_STATE, WEB_URL } from '../env';
import visualGlobalSetup from '../global-setup';
import { AVERY, IDS } from '../seed';
import { PERF_SIZES, PERF_STORAGE_STATE, PERF_URL } from './env';

/**
 * Same start as the visual suite (seed Avery, wait for the functions, sign in once through the dev
 * server), then the big boards. The saved session belongs to the dev server's origin, so its origin
 * is rewritten to the address the measured app is served from.
 */
export default async function perfGlobalSetup(): Promise<void> {
  await visualGlobalSetup();
  await seedBigBoards({
    sizes: PERF_SIZES,
    workspace: IDS.personalWorkspace,
    owner: AVERY.uid,
    project: PROJECT_ID,
    host: FIRESTORE_HOST,
    apply: true,
  });

  const state = readFileSync(STORAGE_STATE, 'utf8').split(WEB_URL).join(PERF_URL);
  writeFileSync(PERF_STORAGE_STATE, state);
}
