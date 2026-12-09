import type { PersonInfo } from '../../data/members-store';
import type { BoardPresence } from '../../data/presence';

/**
 * Presence documents carry the Google name and photo (the rules force them to match the sign-in
 * token), so a name or picture chosen in Settings is not in them. Resolve through the members store
 * by uid first and fall back to the presence values.
 */
export function resolveViewers(
  viewers: BoardPresence[],
  lookup: (uid: string) => PersonInfo | undefined,
): BoardPresence[] {
  return viewers.map((viewer) => {
    const person = lookup(viewer.uid);
    if (!person) return viewer;
    return { ...viewer, displayName: person.name, photoURL: person.photoURL };
  });
}

/**
 * Formats a list of active viewers into a human-readable string for tooltips.
 */
export function formatViewingNow(
  viewers: BoardPresence[],
  currentUid?: string,
  label = 'Viewing now',
): string {
  if (viewers.length === 0) return 'No active viewers';
  const names = viewers.map((v) => {
    const isMe = v.uid === currentUid;
    const name = v.displayName || 'Anonymous';
    return isMe ? `${name} (You)` : name;
  });
  return `${label}: ${names.join(', ')}`;
}
