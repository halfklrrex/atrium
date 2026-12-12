import { logger } from 'firebase-functions/v2';
import { actorProfile, type Actor } from './membership';

/**
 * Notification docs (`users/{recipient}/notifications/{id}`) copy the sender's name and picture
 * when they are sent. After an identity change those copies are refreshed here, so one person never
 * shows up under two names (PROFILE-1). Only `actorName` and `actorPhotoURL` are written.
 */

/** Docs read and written per page and per batch. */
export const NOTIFICATION_SYNC_PAGE = 400;
/** The most docs one sync looks at; a person with more has the rest left as they are (and logged). */
export const NOTIFICATION_SYNC_CAP = 5000;
/** Same limit `createNotification` applies when it stores the name. */
const ACTOR_NAME_MAX = 200;

export interface NotificationActorDoc {
  /** Full document path, the handle `updateActors` takes back. */
  path: string;
  actorName: unknown;
  actorPhotoURL: unknown;
}

export interface NotificationActorPage {
  docs: NotificationActorDoc[];
  /** Opaque cursor for the next page. */
  cursor: unknown;
}

export interface NotificationActorStore {
  /** The next page of notifications sent by `actorId`, in a stable order. `cursor` is null first. */
  listPage(actorId: string, cursor: unknown, limit: number): Promise<NotificationActorPage>;
  /** Sets only `actorName` and `actorPhotoURL` on each doc (at most `NOTIFICATION_SYNC_PAGE`). */
  updateActors(paths: string[], actorName: string, actorPhotoURL: string | null): Promise<void>;
}

/**
 * Brings every notification the person sent up to their current effective name and picture, using
 * the same helper as the member and friend docs. Docs that already match are skipped. With `dryRun`
 * nothing is written and the count says how many would be. Returns the number of docs updated.
 */
export async function syncNotificationActors(
  store: NotificationActorStore,
  actor: Actor,
  options: { dryRun?: boolean } = {},
): Promise<number> {
  const profile = actorProfile(actor);
  const name = profile.displayName.slice(0, ACTOR_NAME_MAX);
  // An empty effective name would blank the label; sending falls back to "Someone" then, so keep it.
  if (!name) return 0;
  let cursor: unknown = null;
  let scanned = 0;
  let updated = 0;
  let capped = false;
  for (;;) {
    const limit = Math.min(NOTIFICATION_SYNC_PAGE, NOTIFICATION_SYNC_CAP - scanned);
    const page = await store.listPage(actor.uid, cursor, limit);
    scanned += page.docs.length;
    const stale = page.docs
      .filter((d) => d.actorName !== name || (d.actorPhotoURL ?? null) !== profile.photoURL)
      .map((d) => d.path);
    if (stale.length > 0) {
      if (!options.dryRun) await store.updateActors(stale, name, profile.photoURL);
      updated += stale.length;
    }
    cursor = page.cursor;
    if (page.docs.length < limit) break;
    if (scanned >= NOTIFICATION_SYNC_CAP) {
      capped = true;
      break;
    }
  }
  if (capped) {
    logger.warn(
      'Notification actor sync stopped at its cap; older notifications keep the old copy',
      {
        uid: actor.uid,
        cap: NOTIFICATION_SYNC_CAP,
      },
    );
  }
  return updated;
}
