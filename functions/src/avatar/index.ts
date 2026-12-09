import { avatarStoragePath } from '@atrium/shared';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { AVATAR_MAX_BYTES, serveAvatar, type AvatarStore } from '../lib/avatar-http';

/** Reads `avatars/{uid}.webp`; an object over the size cap counts as missing. */
const storage: AvatarStore = {
  async getAvatar(uid) {
    const file = getStorage().bucket().file(avatarStoragePath(uid));
    const [exists] = await file.exists();
    if (!exists) return null;
    const [metadata] = await file.getMetadata();
    if (Number(metadata.size ?? 0) > AVATAR_MAX_BYTES) return null;
    const [bytes] = await file.download();
    return new Uint8Array(bytes);
  },
};

/**
 * Public by design (PROFILE-1): members' pictures load in plain `<img>` tags with no sign-in. Served
 * through the Hosting rewrite `/avatar/**`; the object is always a 256 x 256 WebP, and every other
 * request is a 404.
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
      const out = await serveAvatar(storage, { method: req.method, path: req.path, query });
      res.status(out.status);
      for (const [name, value] of Object.entries(out.headers)) res.setHeader(name, value);
      res.end(out.body ? Buffer.from(out.body) : undefined);
    } catch (error) {
      logger.error('Avatar request failed', error);
      res.status(404).setHeader('Cache-Control', 'no-store');
      res.end('Not found.');
    }
  },
);
