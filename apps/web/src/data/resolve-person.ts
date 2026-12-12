import { useCallback } from 'react';
import { isAutomationActor } from '../lib/automation-actor';
import { useUserLookup } from './members-store';

/** A person's name and picture as shown, after resolving against the members store. */
export interface ResolvedPerson<N extends string | undefined = string | undefined> {
  name: N;
  photoURL: string | null | undefined;
}

/**
 * Resolves the name and picture of an author or actor at render time. Updates, replies, activity
 * entries and notifications keep a copy of the name they were written with; that copy goes stale
 * when someone changes their name or picture. The current members store wins, and the stored copy
 * is the fallback for people who are no longer in it (left, deleted, another workspace).
 */
export function useResolvePerson(): <N extends string | undefined>(
  uid: string,
  storedName: N,
  storedPhotoURL: string | null | undefined,
) => ResolvedPerson<string | N> {
  const lookup = useUserLookup();
  return useCallback(
    <N extends string | undefined>(
      uid: string,
      storedName: N,
      storedPhotoURL: string | null | undefined,
    ): ResolvedPerson<string | N> => {
      if (isAutomationActor(uid)) return { name: storedName, photoURL: storedPhotoURL };
      const person = lookup(uid);
      if (!person) return { name: storedName, photoURL: storedPhotoURL };
      return { name: person.name, photoURL: person.photoURL };
    },
    [lookup],
  );
}
