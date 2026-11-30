/**
 * Opt-in switch for the Firestore local cache (PERF-1). The persistent (IndexedDB) cache re-reads
 * every document of a listened query from IndexedDB on each local write, so one cell edit on a
 * board with thousands of items takes about a second (measured: docs/plans/2026-11-30-perf-fix-cell-edit.md).
 * `localStorage.setItem('atrium:firestore-cache', 'memory')` switches this browser to the memory
 * cache at the next load, which makes that edit about ten times faster but gives up the offline
 * queue and the warm reopen. Off by default: the app behaves as before until the owner decides.
 */
export const FIRESTORE_CACHE_PREF_KEY = 'atrium:firestore-cache';

export function prefersMemoryCache(storage: Pick<Storage, 'getItem'> | undefined): boolean {
  try {
    return storage?.getItem(FIRESTORE_CACHE_PREF_KEY) === 'memory';
  } catch {
    return false;
  }
}
