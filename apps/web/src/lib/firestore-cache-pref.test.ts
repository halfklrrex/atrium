import { describe, expect, it } from 'vitest';
import { FIRESTORE_CACHE_PREF_KEY, prefersMemoryCache } from './firestore-cache-pref';

describe('prefersMemoryCache', () => {
  it('is off by default', () => {
    expect(prefersMemoryCache(undefined)).toBe(false);
    expect(prefersMemoryCache({ getItem: () => null })).toBe(false);
    expect(prefersMemoryCache({ getItem: () => 'persistent' })).toBe(false);
  });

  it('is on only for the exact value "memory" under its key', () => {
    const seen: string[] = [];
    const storage = {
      getItem: (key: string) => {
        seen.push(key);
        return 'memory';
      },
    };
    expect(prefersMemoryCache(storage)).toBe(true);
    expect(seen).toEqual([FIRESTORE_CACHE_PREF_KEY]);
  });

  it('survives a storage that throws (private windows)', () => {
    expect(
      prefersMemoryCache({
        getItem: () => {
          throw new Error('blocked');
        },
      }),
    ).toBe(false);
  });
});
