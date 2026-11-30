// Optional `requestId` on the create tools: a repeat of the same call returns the first result instead
// of writing again. The records live in a store the host provides (`createService({ idempotency })`):
// the hosted connector passes the public API's `apiIdempotency` store, so the same 24-hour TTL, the
// same pending lease and the same account-deletion sweep (`{uid}_` prefix) apply. Without a store
// (the local stdio server) `requestId` is accepted and ignored.
import { createHash, randomBytes } from 'node:crypto';
import { McpUserError } from '../errors.mjs';

export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const IDEMPOTENCY_MISMATCH_MESSAGE =
  'This requestId was already used with different arguments. Use a new requestId for a different call.';
export const IDEMPOTENCY_RUNNING_MESSAGE =
  'A call with this requestId is still running. Wait about a minute, check the result with atrium_find_items or atrium_get_board, then repeat it with the same requestId only if nothing was written.';
/** A stored result bigger than this is not kept (Firestore documents are limited to 1 MiB). */
export const MAX_STORED_RESULT_BYTES = 800_000;

/** Said to the agent after a failure that may have written something under a requestId. */
export const KEY_HELD_HINT =
  'This call may have partly run. Check with atrium_find_items or atrium_get_board before repeating it, then use a NEW requestId (or wait about a minute and repeat it with the same requestId).';

/** Tags an error so the hosted server can add {@link KEY_HELD_HINT} to what the agent sees. */
function markKeyHeld(error) {
  if (error instanceof McpUserError) {
    error.hint = error.hint ? `${error.hint} ${KEY_HELD_HINT}` : KEY_HELD_HINT;
  } else if (error !== null && typeof error === 'object') {
    error.requestIdHeld = true;
  }
}

/** JSON with sorted keys, so the same arguments hash the same whatever their key order. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * In-memory store with the same decisions as the Firestore one (`begin` / `complete` / `release`);
 * one JS thread makes `begin` atomic. For tests and for anyone who wants replay protection in-process.
 */
export function memoryIdempotencyStore({ ttlMs = 24 * 60 * 60 * 1000, leaseMs = 60_000 } = {}) {
  const records = new Map();
  const startRun = (id, hash, now) => {
    // The run token says whose pending marker this is: only its holder may complete or release it.
    const token = randomBytes(8).toString('hex');
    records.set(id, {
      hash,
      state: 'pending',
      leaseUntil: now + leaseMs,
      expiresAt: now + ttlMs,
      token,
    });
    return { kind: 'run', token };
  };
  const logs = [];
  return {
    records,
    logs,
    log: (message, meta) => logs.push({ message, meta }),
    async begin(id, hash, now) {
      const existing = records.get(id);
      if (!existing || existing.expiresAt <= now) return startRun(id, hash, now);
      if (existing.hash !== hash) return { kind: 'mismatch' };
      if (existing.state === 'done') {
        return { kind: 'replay', status: existing.status, body: existing.body };
      }
      if (existing.leaseUntil <= now) return startRun(id, hash, now);
      return { kind: 'running' };
    },
    /** Stores the result only while `token` still holds the pending marker; returns whether it did. */
    async complete(id, hash, status, body, now, token) {
      if (records.get(id)?.token !== token) return false;
      records.set(id, {
        hash,
        state: 'done',
        leaseUntil: now,
        status,
        body,
        expiresAt: now + ttlMs,
        token,
      });
      return true;
    },
    /** Deletes the marker only while `token` still holds it. */
    async release(id, token) {
      if (records.get(id)?.token !== token) return false;
      records.delete(id);
      return true;
    },
  };
}

/**
 * @param {string} uid
 * @param {{ begin: Function, complete: Function, release: Function } | undefined} store
 * @param {() => Date} now
 */
export function idempotencyService(uid, store, now) {
  return {
    hasIdempotency: Boolean(store),
    /**
     * Runs `fn` once per (user, requestId). A repeat with the same arguments returns the first result
     * with `replayed: true`; other arguments are refused; a twin still running is turned away.
     */
    async runIdempotent(toolName, requestId, args, fn) {
      if (!store) return fn();
      // Fail closed: a record id without a user (`_mcp:key`) would be shared by everyone.
      if (typeof uid !== 'string' || uid === '') {
        throw new McpUserError('requestId cannot be used without a signed-in user.');
      }
      if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) {
        throw new McpUserError(
          'requestId must be 8 to 64 characters: letters, digits, "-" or "_".',
        );
      }
      // The colon cannot appear in the API's Idempotency-Key, so the two never share a record.
      const id = `${uid}_mcp:${requestId}`;
      const hash = createHash('sha256')
        .update(`mcp ${toolName}\n${canonicalJson(args)}`)
        .digest('hex');
      const begun = await store.begin(id, hash, now().getTime());
      if (begun.kind === 'mismatch') {
        throw new McpUserError(IDEMPOTENCY_MISMATCH_MESSAGE, 'conflict');
      }
      if (begun.kind === 'running') {
        throw new McpUserError(IDEMPOTENCY_RUNNING_MESSAGE, 'conflict');
      }
      if (begun.kind === 'replay') {
        const first = JSON.parse(begun.body);
        return first !== null && typeof first === 'object' && !Array.isArray(first)
          ? { ...first, replayed: true }
          : { result: first, replayed: true };
      }
      const token = begun.token;
      let result;
      try {
        result = await fn();
      } catch (error) {
        if (error instanceof McpUserError && !error.mayHaveWritten) {
          // A plain refusal that wrote nothing: free the key so the caller may fix it and retry.
          await store.release(id, token).catch(() => undefined);
        } else {
          // Anything else (an unexpected error, a timeout, a callable that failed halfway) may have
          // written: keep the pending marker until its lease runs out and tell the agent to check.
          markKeyHeld(error);
        }
        throw error;
      }
      const body = JSON.stringify(result ?? null);
      const bytes = Buffer.byteLength(body);
      if (bytes > MAX_STORED_RESULT_BYTES) {
        // Too big to keep: a retry of this call would run again, so say so in the log.
        store.log?.('MCP requestId result too large to store; a retry would run again', {
          tool: toolName,
          bytes,
        });
        await store.release(id, token).catch(() => undefined);
      } else {
        try {
          const kept = await store.complete(id, hash, 200, body, now().getTime(), token);
          if (!kept) {
            store.log?.('MCP requestId result not stored: the run no longer holds the key', {
              tool: toolName,
            });
          }
        } catch (error) {
          // The call succeeded, so the agent still gets its result; only the replay record is lost.
          store.log?.('Could not store an MCP requestId result', { tool: toolName, error });
        }
      }
      return result;
    },
  };
}
