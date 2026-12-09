import { identityOverrideOf } from '@atrium/shared';
import type { Firestore } from 'firebase-admin/firestore';
import type { Actor } from './membership';

/**
 * The caller with their own name and picture loaded (`users/{uid}.displayNameOverride` and
 * `.photoVersion`, written only by `updateMyIdentity`), so every member doc copy made for them uses
 * the same values. PROFILE-1.
 */
export async function withIdentity<A extends Actor>(firestore: Firestore, actor: A): Promise<A> {
  const snap = await firestore.collection('users').doc(actor.uid).get();
  return { ...actor, identity: identityOverrideOf(snap.exists ? snap.data() : null) };
}

/** Like `withIdentity`, but a read failure leaves the Google values (the next sign-in repairs it). */
export async function withIdentityBestEffort<A extends Actor>(
  firestore: Firestore,
  actor: A,
  onError: (error: unknown) => void,
): Promise<A> {
  try {
    return await withIdentity(firestore, actor);
  } catch (error) {
    onError(error);
    return actor;
  }
}
