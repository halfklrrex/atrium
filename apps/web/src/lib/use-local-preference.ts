import { useCallback, useState } from 'react';

/** Reads a boolean stored on this device; a missing, broken or unreadable value is `fallback`. */
export function readLocalBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return fallback;
  } catch {
    // Safari private mode and disabled storage throw on access.
    return fallback;
  }
}

/** Stores a boolean on this device; a failed write (quota, private mode) is ignored. */
export function writeLocalBoolean(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    // Keep the in-memory choice only.
  }
}

/**
 * A boolean preference remembered on this device (localStorage). It is read once on mount, so
 * another tab picks up a change on its next mount only.
 */
export function useLocalPreference(
  key: string,
  fallback: boolean,
): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => readLocalBoolean(key, fallback));
  const set = useCallback(
    (next: boolean) => {
      setValue(next);
      writeLocalBoolean(key, next);
    },
    [key],
  );
  return [value, set];
}
