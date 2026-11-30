// PERF-1: the big-board seed writes tens of thousands of documents, so it must never be able to
// reach production. This guard runs before anything else and refuses every target that is not a
// local Firestore emulator.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const ALLOWED_PROJECT = /^(atrium-board|demo-[a-z0-9-]+)$/;

/** Splits `host:port` (also `[::1]:8080`); throws on anything that is not that shape. */
export function parseHostPort(value) {
  const match = /^(\[[^\]]+\]|[^:\s/]+):(\d{1,5})$/.exec(value ?? '');
  if (!match) throw new Error(`Not a host:port pair: "${value ?? ''}"`);
  return { hostname: match[1], port: Number(match[2]) };
}

/**
 * Throws unless the target is a Firestore emulator on this machine.
 *
 * - `host` is `FIRESTORE_EMULATOR_HOST` (`127.0.0.1:8080`). It must be set, and its host must be
 *   loopback. Real Firestore is reached through `firestore.googleapis.com`, never through this variable.
 * - `project` must be the app's project id (the emulator uses the same one) or a `demo-*` id. The
 *   project id alone cannot prove "emulator" (production shares it), so the host check is the real guard.
 * - `origin` is the full URL the REST client would call; it must be `http://` on a loopback host.
 */
export function assertEmulatorTarget({ host, project, origin }) {
  if (!host) {
    throw new Error(
      'Refusing to run: FIRESTORE_EMULATOR_HOST is not set. This script only writes to a local Firestore emulator.',
    );
  }
  let parsed;
  try {
    parsed = parseHostPort(host);
  } catch {
    throw new Error(`Refusing to run: FIRESTORE_EMULATOR_HOST "${host}" is not a host:port pair.`);
  }
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Refusing to run: "${parsed.hostname}" is not a local host. Only localhost, 127.0.0.1 and ::1 are allowed.`,
    );
  }
  if (!ALLOWED_PROJECT.test(project ?? '')) {
    throw new Error(
      `Refusing to run: project "${project ?? ''}" is not allowed (use atrium-board or demo-*).`,
    );
  }
  if (origin !== undefined) {
    let url;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`Refusing to run: "${origin}" is not a URL.`);
    }
    if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.hostname)) {
      throw new Error(`Refusing to run: origin "${origin}" is not a local http emulator address.`);
    }
  }
  return { hostname: parsed.hostname, port: parsed.port };
}
