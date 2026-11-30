import { randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import {
  IDEMPOTENCY_COLLECTION,
  IDEMPOTENCY_TTL_MS,
  decideBegin,
  fromDoc,
  toDoc,
  type IdempotencyBegin,
  type IdempotencyRecord,
} from '../api/idempotency';

/**
 * The replay store of the MCP `requestId` (`createService({ idempotency })`). It uses the public API's
 * collection, TTL, lease and `decideBegin`, and adds one thing the API does not need: a random run
 * token stored with the pending marker. `complete` and `release` check it inside a transaction, so a
 * first call that resumes after its lease ran out (and a retry took the key) can neither overwrite
 * the retry's record nor delete its marker.
 */
type NotRun = Exclude<IdempotencyBegin, { kind: 'run' }>;
export type McpBegin = NotRun | { kind: 'run'; token: string };

export interface McpIdempotencyStore {
  begin(id: string, hash: string, now: number): Promise<McpBegin>;
  /** Stores the result when `token` still holds the marker; false when it does not. */
  complete(
    id: string,
    hash: string,
    status: number,
    body: string,
    now: number,
    token: string,
  ): Promise<boolean>;
  /** Deletes the marker when `token` still holds it; false when it does not. */
  release(id: string, token: string): Promise<boolean>;
  /** Called by the service for events worth a log line (a result that could not be stored). */
  log(message: string, meta: Record<string, unknown>): void;
}

const newToken = (): string => randomBytes(12).toString('hex');

const doneRecord = (
  hash: string,
  status: number,
  body: string,
  now: number,
): IdempotencyRecord => ({
  hash,
  state: 'done',
  leaseUntil: now,
  status,
  body,
  expiresAt: now + IDEMPOTENCY_TTL_MS,
});

export function adminMcpIdempotencyStore(firestore: Firestore): McpIdempotencyStore {
  const col = firestore.collection(IDEMPOTENCY_COLLECTION);
  return {
    async begin(id, hash, now) {
      const ref = col.doc(id);
      return firestore.runTransaction(async (tx) => {
        const data = (await tx.get(ref)).data();
        const { next, result } = decideBegin(data ? fromDoc(data) : undefined, hash, now);
        if (!next) return result as NotRun;
        const token = newToken();
        tx.set(ref, { ...toDoc(next), token });
        return { kind: 'run', token } as const;
      });
    },
    async complete(id, hash, status, body, now, token) {
      const ref = col.doc(id);
      return firestore.runTransaction(async (tx) => {
        const data = (await tx.get(ref)).data();
        if (!data || data.token !== token) return false;
        tx.set(ref, { ...toDoc(doneRecord(hash, status, body, now)), token });
        return true;
      });
    },
    async release(id, token) {
      const ref = col.doc(id);
      return firestore.runTransaction(async (tx) => {
        const data = (await tx.get(ref)).data();
        if (!data || data.token !== token) return false;
        tx.delete(ref);
        return true;
      });
    },
    log: (message, meta) => logger.warn(message, meta),
  };
}

/** In-memory twin for tests: the same decisions and the same token checks. */
export class FakeMcpIdempotencyStore implements McpIdempotencyStore {
  readonly records = new Map<string, IdempotencyRecord & { token?: string }>();
  readonly logs: { message: string; meta: Record<string, unknown> }[] = [];
  /** Test hook: make the next `complete` fail the way a Firestore outage would. */
  failComplete = false;
  async begin(id: string, hash: string, now: number): Promise<McpBegin> {
    const { next, result } = decideBegin(this.records.get(id), hash, now);
    if (!next) return result as NotRun;
    const token = newToken();
    this.records.set(id, { ...next, token });
    return { kind: 'run', token };
  }
  async complete(
    id: string,
    hash: string,
    status: number,
    body: string,
    now: number,
    token: string,
  ): Promise<boolean> {
    if (this.failComplete) throw new Error('unavailable');
    if (this.records.get(id)?.token !== token) return false;
    this.records.set(id, { ...doneRecord(hash, status, body, now), token });
    return true;
  }
  async release(id: string, token: string): Promise<boolean> {
    if (this.records.get(id)?.token !== token) return false;
    this.records.delete(id);
    return true;
  }
  log(message: string, meta: Record<string, unknown>): void {
    this.logs.push({ message, meta });
  }
}
