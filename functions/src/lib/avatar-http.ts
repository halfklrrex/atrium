import { IDENTITY_LIMITS, isSafeUid } from '@atrium/shared';
import { isValidAvatar } from './identity';

/**
 * The public `avatar` function (PROFILE-1): `GET /avatar/{uid}?v={photoVersion}` serves one 256 x 256
 * WebP and nothing else. Pure request handling over a tiny store, so the rules can be unit tested.
 */

export interface AvatarRequest {
  method: string;
  /** The URL path, for example `/avatar/abc123`. */
  path: string;
  /** The raw query string without the `?`. */
  query: string;
}

export interface AvatarResponse {
  status: 200 | 404 | 405 | 503;
  headers: Record<string, string>;
  body: Uint8Array | null;
}

export interface AvatarStore {
  /**
   * The bytes of `avatars/{uid}/{version}.webp`, or null when there is no such object. Any other
   * failure (Storage down, permissions) must throw, so it is not mistaken for "missing".
   */
  getAvatar(uid: string, version: string): Promise<Uint8Array | null>;
}

const PATH = /^\/avatar\/([^/]+)\/?$/;
/** A plain positive integer without leading zeros (`photoVersion` is a millisecond timestamp). */
const VERSION = /^[1-9][0-9]{0,15}$/;

/** Headers on every answer: the picture is a plain image, never a page. */
const SAFE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'cross-origin',
} as const;

const MESSAGES = {
  404: 'Not found.',
  405: 'Method not allowed.',
  503: 'Temporarily unavailable.',
} as const;

/** An error answer. It is never cached: a missing or failed picture can be fine a moment later. */
export const avatarError = (status: 404 | 405 | 503 = 404): AvatarResponse => ({
  status,
  headers: {
    ...SAFE_HEADERS,
    'Cache-Control': 'no-store',
    'Content-Type': 'text/plain; charset=utf-8',
    ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
  },
  body: new TextEncoder().encode(MESSAGES[status]),
});

/** The `v` query parameter when it is a plain non-negative integer; otherwise null. */
function versionOf(query: string): string | null {
  const values = new URLSearchParams(query).getAll('v');
  return values.length === 1 && VERSION.test(values[0] ?? '') ? (values[0] as string) : null;
}

/**
 * Serves only the object named by `?v=`. 404 (no-store) for anything invalid or genuinely missing;
 * 503 (no-store) when Storage fails unexpectedly, so a hiccup is never cached as "no picture".
 */
export async function serveAvatar(
  store: AvatarStore,
  request: AvatarRequest,
  onError: (error: unknown) => void = () => undefined,
): Promise<AvatarResponse> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return avatarError(405);
  const uid = PATH.exec(request.path)?.[1];
  const version = versionOf(request.query);
  // A URL without a version could be cached forever with stale bytes, so it is not served.
  if (!uid || !isSafeUid(uid) || version === null) return avatarError(404);
  let bytes: Uint8Array | null;
  try {
    bytes = await store.getAvatar(uid, version);
  } catch (error) {
    onError(error);
    return avatarError(503);
  }
  // Never serve anything but a 256 x 256 WebP, even if the object were replaced by something else.
  if (!bytes || !isValidAvatar(bytes)) return avatarError(404);
  return {
    status: 200,
    headers: {
      ...SAFE_HEADERS,
      'Content-Type': 'image/webp',
      'Content-Length': String(bytes.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
    body: request.method === 'HEAD' ? null : bytes,
  };
}

/** Largest object the function will read into memory (the callable enforces the same cap). */
export const AVATAR_MAX_BYTES = IDENTITY_LIMITS.pictureMaxBytes;
