// A tiny Cloud Storage JSON API client (no SDK): upload, read metadata, delete. Production uses the
// `gcloud` access token like the Firestore REST client; the Storage emulator takes `Bearer owner`.

/**
 * @param {object} options
 * @param {string} options.origin  `https://storage.googleapis.com` or `http://127.0.0.1:<port>`
 * @param {string} options.bucket
 * @param {() => Promise<string>|string} options.getToken
 * @param {string} [options.quotaProject]
 * @param {typeof fetch} [options.fetch]
 */
export function createStorageRest({ origin, bucket, getToken, quotaProject, fetch: f = fetch }) {
  const object = (path) =>
    `${origin}/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(path)}`;
  const headers = async (extra = {}) => ({
    authorization: `Bearer ${await getToken()}`,
    ...(quotaProject ? { 'x-goog-user-project': quotaProject } : {}),
    ...extra,
  });

  async function call(method, url, init = {}) {
    for (let attempt = 0; ; attempt += 1) {
      const response = await f(url, { method, ...init, headers: await headers(init.headers) });
      if (response.status === 404) return null;
      if ([429, 500, 502, 503, 504].includes(response.status) && attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 400 * 2 ** attempt));
        continue;
      }
      if (!response.ok) {
        throw Object.assign(
          new Error(
            `Storage ${method} ${url.replace(origin, '')} -> ${response.status}: ${await response.text()}`,
          ),
          { status: response.status },
        );
      }
      return response.status === 204 ? {} : response.json().catch(() => ({}));
    }
  }

  return {
    describe: `${origin} (bucket ${bucket})`,
    bucket,
    /** `{ size, contentType }` of an object, or null when it does not exist. */
    async stat(path) {
      const meta = await call('GET', object(path));
      return meta ? { size: Number(meta.size), contentType: meta.contentType } : null;
    },
    /** Uploads `bytes`; with `ifAbsent` an existing object is left alone (412 is not an error). */
    async upload(path, bytes, contentType, { ifAbsent = true } = {}) {
      const query = new URLSearchParams({ uploadType: 'media', name: path });
      if (ifAbsent) query.set('ifGenerationMatch', '0');
      try {
        await call(
          'POST',
          `${origin}/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?${query}`,
          {
            headers: { 'content-type': contentType },
            body: bytes,
          },
        );
        return true;
      } catch (error) {
        if (error.status === 412) return false;
        throw error;
      }
    },
    async remove(path) {
      return (await call('DELETE', object(path))) !== null;
    },
  };
}
