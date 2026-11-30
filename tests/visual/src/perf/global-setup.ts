import { readFileSync, writeFileSync } from 'node:fs';
import { seedBigBoards } from '../../../../scripts/perf/seed-big-board.mjs';
import { FIRESTORE_HOST, HUB_URL, PROJECT_ID, STORAGE_STATE, WEB_URL } from '../env';
import visualGlobalSetup from '../global-setup';
import { AVERY, IDS } from '../seed';
import { PERF_SIZES, PERF_STORAGE_STATE, PERF_URL } from './env';

/**
 * Turns the Functions emulator's background triggers off, then seeds the big boards, then does what
 * the visual suite does (seed the signed-in user, wait for the callable functions, sign in once
 * through the dev server).
 *
 * Triggers stay off for the whole run, on purpose: with them on, every seeded item would run the
 * index and activity functions (about a second each), which takes hours for 10,000 items and would
 * compete with the browser for the CPU while it is measured. Callable functions still work, so the
 * app signs in and bootstraps as usual. (Exporting the seeded data instead does not work: the
 * emulator's export leaves out the named database `atrium-1`.)
 *
 * The saved session belongs to the dev server's origin, so its origin is rewritten to the address
 * the measured app is served from.
 */
export default async function perfGlobalSetup(): Promise<void> {
  // The hub answers before the Functions emulator has registered, so ask until it takes the request.
  const deadline = Date.now() + 120_000;
  for (;;) {
    const disable = await fetch(`${HUB_URL}functions/disableBackgroundTriggers`, {
      method: 'PUT',
    }).catch(() => null);
    if (disable?.ok) break;
    if (Date.now() > deadline) {
      throw new Error(`Could not disable the emulator triggers (last status ${disable?.status})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  await seedBigBoards({
    sizes: PERF_SIZES,
    workspace: IDS.personalWorkspace,
    owner: AVERY.uid,
    project: PROJECT_ID,
    host: FIRESTORE_HOST,
    apply: true,
  });

  await visualGlobalSetup();
  const state = readFileSync(STORAGE_STATE, 'utf8').split(WEB_URL).join(PERF_URL);
  writeFileSync(PERF_STORAGE_STATE, state);
}
