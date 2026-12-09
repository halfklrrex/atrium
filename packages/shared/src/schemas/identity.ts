import { z } from 'zod';
import { uidSchema } from './common';

/**
 * PROFILE-1 (docs/specs/PROFILE-1-display-name-and-picture.md): a person's own display name and
 * picture. Shared by the `updateMyIdentity` callable, the web form and the tests so none can drift.
 */

/** Name of the callable that changes the name and picture. */
export const UPDATE_MY_IDENTITY_CALLABLE = 'updateMyIdentity';

export const IDENTITY_LIMITS = {
  /** Display name length after trimming. */
  nameMax: 60,
  /** Decoded picture size. */
  pictureMaxBytes: 64 * 1024,
  /** The picture is exactly this many pixels wide and high (the browser shrinks it first). */
  pictureSize: 256,
  /** Changes of the name or picture per person per hour. */
  changesPerHour: 10,
} as const;

/** Base64 length of the largest allowed picture (4 characters per 3 bytes, padded). */
const PICTURE_BASE64_MAX = Math.ceil(IDENTITY_LIMITS.pictureMaxBytes / 3) * 4;

/** Public URL of a person's picture; `v` is `photoVersion`, so a changed picture is never stale. */
export const AVATAR_BASE_URL = 'https://atrium-workboards.web.app/avatar/';
export const AVATAR_STORAGE_PREFIX = 'avatars/';

/** Firebase uids are at most 128 characters of letters, digits, `_` and `-`. */
const SAFE_UID = /^[A-Za-z0-9_-]{1,128}$/;

/** True for a plain uid that is safe to put in a Storage path (upload, serve and delete all use it). */
export const isSafeUid = (uid: unknown): uid is string =>
  typeof uid === 'string' && SAFE_UID.test(uid);

/** Folder of all of a person's picture objects; removal and account deletion delete by this prefix. */
export const avatarStoragePrefix = (uid: string): string => `${AVATAR_STORAGE_PREFIX}${uid}/`;

/**
 * Cloud Storage object of one version of a person's picture. The name carries `photoVersion`, so a
 * new picture never overwrites the object an older URL points at.
 */
export const avatarStoragePath = (uid: string, photoVersion: number | string): string =>
  `${avatarStoragePrefix(uid)}${photoVersion}.webp`;

/** The stable public URL stored in member docs and shown as the person's photo. */
export const avatarUrl = (uid: string, photoVersion: number): string =>
  `${AVATAR_BASE_URL}${encodeURIComponent(uid)}?v=${photoVersion}`;

/**
 * Control (Cc) and format (Cf) characters: invisible, they would let two names look the same or
 * hide text (zero-width spaces, right-to-left overrides). The joiner U+200D and variation selector
 * U+FE0F stay, because emoji such as family and flag sequences need them.
 */
const HIDDEN_CHARACTER = /(?![\u200D\uFE0F])[\p{Cc}\p{Cf}]/u;
/** At least one letter, number or symbol, so a name is never only marks or punctuation. */
const VISIBLE_CHARACTER = /[\p{L}\p{N}\p{So}]/u;

/** 1 to 60 characters after trimming, on one line, with at least one visible character. */
export const identityNameSchema = z
  .string()
  .max(IDENTITY_LIMITS.nameMax * 4) // generous pre-trim bound; the exact limit applies after trimming
  .transform((v) => v.trim())
  .pipe(
    z
      .string()
      .min(1, 'Enter a name.')
      .max(IDENTITY_LIMITS.nameMax)
      .refine((v) => !/[\r\n\u2028\u2029\u0085]/.test(v), 'The name must be on one line.')
      .refine((v) => !HIDDEN_CHARACTER.test(v), "The name has a character that can't be shown.")
      .refine((v) => VISIBLE_CHARACTER.test(v), 'Use at least one letter, number or symbol.'),
  );

/** Standard base64 (with padding), as `FileReader` or `btoa` produce it. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const identityPictureSchema = z
  .object({
    dataBase64: z.string().min(8).max(PICTURE_BASE64_MAX).regex(BASE64, 'Not valid base64.'),
  })
  .strict();
export type IdentityPicture = z.infer<typeof identityPictureSchema>;

/**
 * Request of `updateMyIdentity`. A missing key means "leave as is"; `null` means "go back to the
 * Google value". `targetUid` is for a Site Admin changing the AI account only.
 */
export const updateMyIdentityRequestSchema = z
  .object({
    displayName: identityNameSchema.nullable().optional(),
    picture: identityPictureSchema.nullable().optional(),
    targetUid: uidSchema.optional(),
  })
  .strict()
  .refine((r) => r.displayName !== undefined || r.picture !== undefined, {
    message: 'Nothing to change.',
  });
export type UpdateMyIdentityRequest = z.output<typeof updateMyIdentityRequestSchema>;
export type UpdateMyIdentityRequestInput = z.input<typeof updateMyIdentityRequestSchema>;

/** What the person's identity is after the change (`null` means the Google value is used). */
export const updateMyIdentityResultSchema = z
  .object({
    displayNameOverride: z.string().max(IDENTITY_LIMITS.nameMax).nullable(),
    photoVersion: z.number().int().nonnegative().nullable(),
    photoURL: z.string().max(2048).nullable(),
  })
  .strict();
export type UpdateMyIdentityResult = z.infer<typeof updateMyIdentityResultSchema>;

/** The fields of `users/{uid}` that only the callable writes. */
export interface IdentityOverride {
  displayNameOverride: string | null;
  photoVersion: number | null;
}

/** Reads the two server-written fields of a `users/{uid}` document, tolerating anything stored. */
export function identityOverrideOf(
  data: Record<string, unknown> | null | undefined,
): IdentityOverride {
  const name = data?.displayNameOverride;
  const version = data?.photoVersion;
  return {
    displayNameOverride: typeof name === 'string' && name.trim() ? name : null,
    photoVersion:
      typeof version === 'number' && Number.isInteger(version) && version >= 0 ? version : null,
  };
}

/** The picture that wins: the Atrium one when a version is set, otherwise the Google one. */
export function effectivePhotoUrl(
  uid: string,
  override: IdentityOverride | null | undefined,
  googlePhotoUrl: string | null,
): string | null {
  return override?.photoVersion != null ? avatarUrl(uid, override.photoVersion) : googlePhotoUrl;
}
