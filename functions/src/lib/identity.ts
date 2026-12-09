import {
  IDENTITY_LIMITS,
  effectivePhotoUrl,
  type IdentityOverride,
  type UpdateMyIdentityRequest,
  type UpdateMyIdentityResult,
} from '@atrium/shared';
import { logger } from 'firebase-functions/v2';
import { HttpsError } from 'firebase-functions/v2/https';
import type { Actor } from './membership';

/**
 * PROFILE-1: change a person's own display name and picture (docs/specs/PROFILE-1-display-name-and-
 * picture.md). Pure logic over a small store so the rules can be unit tested with an in-memory fake;
 * `admin-identity.ts` adapts Firestore, Auth and Cloud Storage.
 */

export const IDENTITY_WINDOW_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------
// WebP validation (no image library: the header says what the file is)
// ---------------------------------------------------------------------------------------------

export interface WebpInfo {
  width: number;
  height: number;
}

const ascii = (b: Uint8Array, at: number, text: string): boolean =>
  b.length >= at + text.length && [...text].every((c, i) => b[at + i] === c.charCodeAt(0));

/**
 * Reads the size from a WebP header, or returns `null` when the bytes are not a still WebP (RIFF
 * container, `WEBP` form, the declared RIFF size matches, and one of the lossy, lossless or extended
 * formats with a plausible header). Animated files are refused.
 */
export function readWebpSize(bytes: Uint8Array): WebpInfo | null {
  if (bytes.length < 30) return null;
  if (!ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WEBP')) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The RIFF size counts everything after the first eight bytes; a file may carry one pad byte.
  const riffSize = view.getUint32(4, true);
  if (riffSize + 8 !== bytes.length && riffSize + 9 !== bytes.length) return null;
  if (ascii(bytes, 12, 'VP8 ')) {
    // Lossy: frame tag (3 bytes), start code 9d 01 2a, then 14-bit width and height.
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    return {
      width: view.getUint16(26, true) & 0x3fff,
      height: view.getUint16(28, true) & 0x3fff,
    };
  }
  if (ascii(bytes, 12, 'VP8L')) {
    // Lossless: signature 0x2f, then 14 bits of width - 1 and 14 bits of height - 1.
    if (bytes[20] !== 0x2f) return null;
    const bits = view.getUint32(21, true);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (ascii(bytes, 12, 'VP8X')) {
    const flags = bytes[20] ?? 0;
    if (flags & 0x02) return null; // animation
    const w = (bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16);
    const h = (bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16);
    return { width: w + 1, height: h + 1 };
  }
  return null;
}

/** True for a still WebP of exactly 256 x 256 pixels and at most 64 KB. */
export function isValidAvatar(bytes: Uint8Array): boolean {
  if (bytes.length === 0 || bytes.length > IDENTITY_LIMITS.pictureMaxBytes) return false;
  const size = readWebpSize(bytes);
  return size?.width === IDENTITY_LIMITS.pictureSize && size.height === IDENTITY_LIMITS.pictureSize;
}

const invalid = (message: string, reason: string) =>
  new HttpsError('invalid-argument', message, { reason });

/** Decodes the base64 picture and refuses anything that is not a 256 x 256 WebP of at most 64 KB. */
export function decodeAvatar(dataBase64: string): Uint8Array {
  const bytes = new Uint8Array(Buffer.from(dataBase64, 'base64'));
  if (bytes.length > IDENTITY_LIMITS.pictureMaxBytes) {
    throw invalid('The picture is too large.', 'picture-too-large');
  }
  const size = readWebpSize(bytes);
  if (!size) throw invalid('The picture must be a WebP image.', 'picture-not-webp');
  if (size.width !== IDENTITY_LIMITS.pictureSize || size.height !== IDENTITY_LIMITS.pictureSize) {
    throw invalid(
      `The picture must be ${IDENTITY_LIMITS.pictureSize} by ${IDENTITY_LIMITS.pictureSize} pixels.`,
      'picture-wrong-size',
    );
  }
  return bytes;
}

// ---------------------------------------------------------------------------------------------
// The change
// ---------------------------------------------------------------------------------------------

/** The Auth record fields `syncMemberProfiles` needs for an account that is not the caller. */
export interface AuthProfile {
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  photoURL: string | null;
}

export type PictureChange = { kind: 'set'; bytes: Uint8Array } | { kind: 'remove' };

export interface IdentityStore {
  /** `system/mcpConfig.aiUid`, the one account a Site Admin may rename. */
  getAiUid(): Promise<string | null>;
  getAuthProfile(uid: string): Promise<AuthProfile | null>;
  /**
   * Counts one change against `uid`'s hourly limit in a transaction; returns false when the limit
   * is already used up (nothing is counted then).
   */
  claimChange(uid: string, nowMs: number, limit: number, windowMs: number): Promise<boolean>;
  putAvatar(uid: string, bytes: Uint8Array): Promise<void>;
  deleteAvatar(uid: string): Promise<void>;
  /**
   * Transaction on `users/{uid}`: writes the name (when `name` is not undefined) and, for a picture
   * change, moves `photoVersion` forward (set) or clears it (remove). The new version is always
   * greater than any earlier one, so a URL cached for an old picture is never reused. Returns the
   * stored values.
   */
  writeIdentity(
    uid: string,
    change: { name?: string | null; picture?: 'set' | 'remove' },
    nowMs: number,
  ): Promise<IdentityOverride>;
  /** Copies name and picture to the person's member docs (`syncMemberProfiles`). */
  syncMembers(actor: Actor): Promise<number>;
}

export interface IdentityCaller {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  photoURL: string | null;
  claims: Readonly<Record<string, unknown>>;
}

/** Who is being changed: the caller, or (Site Admin only) the AI account. */
async function resolveTarget(
  store: IdentityStore,
  caller: IdentityCaller,
  targetUid: string | undefined,
): Promise<Actor> {
  if (targetUid === undefined || targetUid === caller.uid) return caller;
  if (caller.claims.admin !== true) {
    throw new HttpsError('permission-denied', 'Only a site admin can change another account.');
  }
  const aiUid = await store.getAiUid();
  if (!aiUid || aiUid !== targetUid) {
    throw new HttpsError('permission-denied', 'A site admin can change only the AI account here.', {
      reason: 'not-ai-account',
    });
  }
  const profile = await store.getAuthProfile(targetUid);
  if (!profile) throw new HttpsError('not-found', 'That account was not found.');
  return { uid: targetUid, ...profile };
}

/**
 * `updateMyIdentity`. Validation first (a refused request never counts against the limit), then the
 * hourly limit, then the picture object, then `users/{uid}`, then the member doc copies.
 */
export async function updateIdentity(
  store: IdentityStore,
  caller: IdentityCaller,
  input: UpdateMyIdentityRequest,
  nowMs: number,
): Promise<UpdateMyIdentityResult> {
  const target = await resolveTarget(store, caller, input.targetUid);

  let picture: PictureChange | undefined;
  if (input.picture === null) picture = { kind: 'remove' };
  else if (input.picture) picture = { kind: 'set', bytes: decodeAvatar(input.picture.dataBase64) };

  // The limit is per person making the change (a Site Admin changing the AI account uses their own).
  const allowed = await store.claimChange(
    caller.uid,
    nowMs,
    IDENTITY_LIMITS.changesPerHour,
    IDENTITY_WINDOW_MS,
  );
  if (!allowed) {
    throw new HttpsError(
      'resource-exhausted',
      `You can change your name or picture ${IDENTITY_LIMITS.changesPerHour} times an hour. Try again later.`,
      { reason: 'identity-rate-limited' },
    );
  }

  // The object first: until `photoVersion` moves, nobody links to the new bytes.
  if (picture?.kind === 'set') await store.putAvatar(target.uid, picture.bytes);
  const stored = await store.writeIdentity(
    target.uid,
    {
      ...(input.displayName !== undefined ? { name: input.displayName } : {}),
      ...(picture ? { picture: picture.kind } : {}),
    },
    nowMs,
  );
  if (picture?.kind === 'remove') await store.deleteAvatar(target.uid);

  // The change is saved; a failed copy to the member docs is repaired by the next sign-in.
  try {
    await store.syncMembers({ ...target, identity: stored });
  } catch (error) {
    logger.warn('Member profile sync after an identity change failed', { uid: target.uid, error });
  }

  return {
    displayNameOverride: stored.displayNameOverride,
    photoVersion: stored.photoVersion,
    photoURL: effectivePhotoUrl(target.uid, stored, target.photoURL),
  };
}
