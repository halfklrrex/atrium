import { readFileSync, writeFileSync } from 'node:fs';
import { STORAGE_STATE, WEB_URL } from '../env';
import visualGlobalSetup from '../global-setup';
import { PERF_STORAGE_STATE, PERF_URL } from './env';

/**
 * Same start as the visual suite (seed the signed-in user, wait for the functions, sign in once
 * through the dev server). The big boards are not seeded here: `scripts/perf/prepare-data.mjs`
 * wrote them into an export that the emulators import, because writing thousands of items while the
 * Functions emulator runs would fire every item trigger. The saved session belongs to the dev
 * server's origin, so its origin is rewritten to the address the measured app is served from.
 */
export default async function perfGlobalSetup(): Promise<void> {
  await visualGlobalSetup();
  const state = readFileSync(STORAGE_STATE, 'utf8').split(WEB_URL).join(PERF_URL);
  writeFileSync(PERF_STORAGE_STATE, state);
}
