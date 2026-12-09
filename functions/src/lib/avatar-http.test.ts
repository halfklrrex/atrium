import { describe, expect, it } from 'vitest';
import { serveAvatar, type AvatarStore } from './avatar-http';
import { extendedWebp, lossyWebp } from './identity-webp-fixtures';

const good = lossyWebp(256, 256);
/** Objects are keyed `uid/version`, like `avatars/{uid}/{version}.webp`. */
const store = (objects: Record<string, Uint8Array>): AvatarStore => ({
  getAvatar: (uid, version) => Promise.resolve(objects[`${uid}/${version}`] ?? null),
});
const get = (path: string, query = 'v=3', method = 'GET') => ({ method, path, query });

describe('serveAvatar', () => {
  it('serves the WebP with immutable cache headers and hardening headers', async () => {
    const out = await serveAvatar(store({ 'u1/3': good }), get('/avatar/u1'));
    expect(out.status).toBe(200);
    expect(out.body).toEqual(good);
    expect(out.headers).toMatchObject({
      'Content-Type': 'image/webp',
      'Content-Length': String(good.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  it('HEAD returns the headers without a body', async () => {
    const out = await serveAvatar(store({ 'u1/3': good }), get('/avatar/u1', 'v=3', 'HEAD'));
    expect(out.status).toBe(200);
    expect(out.body).toBeNull();
    expect(out.headers['Content-Length']).toBe(String(good.length));
  });

  it('serves only the object named by ?v=, never another version', async () => {
    const other = lossyWebp(256, 256, 200);
    const s = store({ 'u1/3': good, 'u1/4': other });
    expect((await serveAvatar(s, get('/avatar/u1', 'v=3'))).body).toEqual(good);
    expect((await serveAvatar(s, get('/avatar/u1', 'v=4'))).body).toEqual(other);
    // An older URL whose object was deleted is a plain 404, not the new picture.
    expect((await serveAvatar(s, get('/avatar/u1', 'v=2'))).status).toBe(404);
  });

  it('answers 503 with no-store when Storage fails, and reports the error', async () => {
    const failing: AvatarStore = { getAvatar: () => Promise.reject(new Error('storage down')) };
    const seen: unknown[] = [];
    const out = await serveAvatar(failing, get('/avatar/u1'), (e) => seen.push(e));
    expect(out.status).toBe(503);
    expect(out.headers['Cache-Control']).toBe('no-store');
    expect(seen).toHaveLength(1);
  });

  it('answers 404 with no-store for a missing picture', async () => {
    const out = await serveAvatar(store({}), get('/avatar/nobody'));
    expect(out.status).toBe(404);
    expect(out.headers['Cache-Control']).toBe('no-store');
    expect(out.headers['Content-Type']).toMatch(/^text\/plain/);
  });

  it('answers 404 without a version, with a bad version or with a repeated one', async () => {
    const s = store({ 'u1/3': good });
    for (const query of [
      '',
      'v=',
      'v=abc',
      'v=-1',
      'v=1.5',
      'v=1&v=2',
      'v=007',
      'v=0',
      'x=1',
      `v=${'9'.repeat(17)}`,
    ]) {
      expect((await serveAvatar(s, get('/avatar/u1', query))).status, query).toBe(404);
    }
  });

  it('answers 404 for any other path, including traversal and nested paths', async () => {
    const s = store({ 'u1/3': good, '../3': good });
    for (const path of [
      '/avatar',
      '/avatar/',
      '/avatar/u1/extra',
      '/avatar/../secret',
      '/avatar/%2e%2e',
      '/avatar/u1.webp',
      '/avatar/u 1',
      '/other/u1',
      `/avatar/${'a'.repeat(129)}`,
    ]) {
      expect((await serveAvatar(s, get(path))).status, path).toBe(404);
    }
  });

  it('never serves anything that is not a 256 x 256 WebP, whatever the object holds', async () => {
    const html = new TextEncoder().encode('<script>alert(1)</script>'.padEnd(64, ' '));
    const s = store({
      'html/3': html,
      'wrong/3': lossyWebp(255, 256),
      'animated/3': extendedWebp(256, 256, true),
      'big/3': lossyWebp(256, 256, 70_000),
    });
    for (const uid of ['html', 'wrong', 'animated', 'big']) {
      expect((await serveAvatar(s, get(`/avatar/${uid}`))).status, uid).toBe(404);
    }
  });

  it('refuses other methods with 405', async () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const out = await serveAvatar(store({ 'u1/3': good }), get('/avatar/u1', 'v=3', method));
      expect(out.status, method).toBe(405);
      expect(out.headers.Allow).toBe('GET, HEAD');
    }
  });
});
