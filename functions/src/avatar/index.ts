import { avatarStoragePath } from '@atrium/shared';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { AVATAR_MAX_BYTES, avatarError, serveAvatar, type AvatarStore } from '../lib/avatar-http';

/**
 * Reads `avatars/{uid}/{version}.webp`; an object over the size cap counts as missing. A missing
 * object is the only thing that gives null: every other Storage error propagates (and becomes 503).
 */
const storage: AvatarStore = {
  async getAvatar(uid, version) {
    const file = getStorage().bucket().file(avatarStoragePath(uid, version));
    const [exists] = await file.exists();
    if (!exists) return null;
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size ?? 0) > AVATAR_MAX_BYTES) return null;
    try {
      const [bytes] = await file.download();
      return new Uint8Array(bytes);
    } catch (error) {
      // Deleted between the check and the read (a picture was just replaced): still just missing.
      if ((error as { code?: unknown }).code === 404) return null;
      throw error;
    }
  },
};

/**
 * Public by design (PROFILE-1): members' pictures load in plain `<img>` tags with no sign-in. Served
 * through the Hosting rewrite `/avatar/**`; the object is always a 256 x 256 WebP, and every other
 * request is a 404 (or a 503 when Storage fails), never cached.
 */
export const avatar = onRequest(
  {
    invoker: 'public',
    cors: false,
    timeoutSeconds: 15,
    memory: '256MiB',
    maxInstances: 5,
    minInstances: 0,
  },
  async (req, res) => {
    try {
      const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
      const out = await serveAvatar(
        storage,
        { method: req.method, path: req.path, query },
        (error) => logger.error('Avatar read failed', error),
      );
      res.status(out.status);
      for (const [name, value] of Object.entries(out.headers)) res.setHeader(name, value);
      res.end(out.body ? Buffer.from(out.body) : undefined);
    } catch (error) {
      logger.error('Avatar request failed', error);
      const out = avatarError(503);
      res.status(out.status);
      for (const [name, value] of Object.entries(out.headers)) res.setHeader(name, value);
      res.end(Buffer.from(out.body ?? new Uint8Array()));
    }
  },
);
