import { IDENTITY_LIMITS } from '@atrium/shared';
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
  status: 200 | 404 | 405;
  headers: Record<string, string>;
  body: Uint8Array | null;
}

export interface AvatarStore {
  /** The bytes of `avatars/{uid}.webp`, or null when there is none. */
  getAvatar(uid: string): Promise<Uint8Array | null>;
}

/** Firebase uids are at most 128 characters of letters, digits, `_` and `-`. */
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const PATH = /^\/avatar\/([^/]+)\/?$/;
const VERSION = /^[0-9]{1,16}$/;

/** Headers on every answer: the picture is a plain image, never a page. */
const SAFE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'cross-origin',
} as const;

const notFound = (status: 404 | 405 = 404): AvatarResponse => ({
  status,
  headers: {
    ...SAFE_HEADERS,
    'Cache-Control': 'no-store',
    'Content-Type': 'text/plain; charset=utf-8',
    ...(status === 405 ? { Allow: 'GET, HEAD' } : {}),
  },
  body: new TextEncoder().encode(status === 405 ? 'Method not allowed.' : 'Not found.'),
});

/** The `v` query parameter when it is a plain non-negative integer; otherwise null. */
function versionOf(query: string): string | null {
  const values = new URLSearchParams(query).getAll('v');
  return values.length === 1 && VERSION.test(values[0] ?? '') ? (values[0] as string) : null;
}

export async function serveAvatar(
  store: AvatarStore,
  request: AvatarRequest,
): Promise<AvatarResponse> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return notFound(405);
  const uid = PATH.exec(request.path)?.[1];
  // A URL without a version could be cached forever with stale bytes, so it is not served.
  if (!uid || !UID.test(uid) || versionOf(request.query) === null) return notFound();
  const bytes = await store.getAvatar(uid);
  // Never serve anything but a 256 x 256 WebP, even if the object were replaced by something else.
  if (!bytes || !isValidAvatar(bytes)) return notFound();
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
