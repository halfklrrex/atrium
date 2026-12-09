import { effectivePhotoUrl, identityOverrideOf } from '@atrium/shared';
import { useAuth } from '../auth/auth-context';
import { useMyUserDoc } from './user-settings';

export interface MyIdentity {
  /** What people see: the name you set, else the Google name, else the email. */
  name: string;
  /** What people see: the picture you set, else the Google one. */
  photoURL: string | null;
  email: string | null;
  /** The name Google gives (what "Reset to Google name" goes back to). */
  googleName: string;
  hasNameOverride: boolean;
  hasPictureOverride: boolean;
}

/**
 * The signed-in person's own name and picture. The source is the live `users/{uid}` document (the
 * `updateMyIdentity` callable writes `displayNameOverride` and `photoVersion` there), falling back to
 * the Google values on the Auth user. A change therefore shows up as soon as the callable returns,
 * without signing in again, and needs no token refresh.
 */
export function useMyIdentity(): MyIdentity {
  const { user } = useAuth();
  const { data: doc } = useMyUserDoc(user?.uid);
  const override = identityOverrideOf(doc as Record<string, unknown> | null);
  const googleName = user?.displayName ?? user?.email ?? 'Account';
  return {
    name: override.displayNameOverride ?? googleName,
    photoURL: user ? effectivePhotoUrl(user.uid, override, user.photoURL) : null,
    email: user?.email ?? null,
    googleName,
    hasNameOverride: override.displayNameOverride !== null,
    hasPictureOverride: override.photoVersion !== null,
  };
}
