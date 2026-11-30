import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { MCP_USAGE } from './oauth/constants';

/**
 * Usage limits of the hosted connector (OPS4 section 5). Two layers: a per-uid sliding window in
 * memory (60 calls a minute on each instance, so a runaway client is cut off cheaply) and a daily
 * counter per uid in `mcpUsage/{uid}` (2,000 calls, 500 of them writes). Raise the constants here.
 */
export const MCP_CALLS_PER_MINUTE = 60;
export const MCP_DAILY_CALLS = 2000;
export const MCP_DAILY_WRITES = 500;

const MINUTE_MS = 60 * 1000;

/** Sliding-window limiter, one window per key, kept in memory. */
export class MinuteLimiter {
  private readonly hits = new Map<string, number[]>();

  /** `windowMs` is a minute unless a caller (the API's per-IP failure limit) needs a longer window. */
  constructor(
    private readonly max: number = MCP_CALLS_PER_MINUTE,
    private readonly now: () => number = Date.now,
    private readonly windowMs: number = MINUTE_MS,
  ) {}

  /** True when `key` has used up its window; records nothing. */
  over(key: string): boolean {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => at > now - this.windowMs);
    return recent.length >= this.max;
  }

  /** Milliseconds until `key` has room again (0 when it has room now). */
  retryAfterMs(key: string): number {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => at > now - this.windowMs);
    if (recent.length < this.max) return 0;
    return Math.max(0, recent[0]! + this.windowMs - now);
  }

  /** Records a call and returns true, or returns false (recording nothing) when over the limit. */
  take(key: string): boolean {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => at > now - this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) this.prune(now);
    return true;
  }

  private prune(now: number): void {
    for (const [key, list] of this.hits) {
      if (list.every((at) => at <= now - this.windowMs)) this.hits.delete(key);
    }
  }
}

export type UsageVerdict = 'ok' | 'calls' | 'writes';

/** The daily counters. `consume` counts the call only when it fits under both caps. */
export interface UsageStore {
  consume(uid: string, day: string, write: boolean): Promise<UsageVerdict>;
}

/**
 * The connector's counting: `begin` reserves the call and, for a write tool, the write, in one
 * transaction (so concurrent writes cannot pass the cap). A write that is then refused before it
 * wrote anything (bad value, no permission) gives its write back with `refundWrite`.
 */
export interface WriteBudgetStore extends UsageStore {
  begin(uid: string, day: string, write: boolean): Promise<UsageVerdict>;
  /** Gives one reserved write back (never below zero; a no-op when the UTC day has rolled over). */
  refundWrite(uid: string, day: string): Promise<void>;
}

/** `YYYY-MM-DD` in UTC. */
export const usageDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** The next 00:00 UTC after `now` (when the daily counters start over). */
export const nextUsageReset = (now: number): number => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};

export function adminUsageStore(
  firestore: Firestore,
  caps: { calls: number; writes: number } = { calls: MCP_DAILY_CALLS, writes: MCP_DAILY_WRITES },
  /** The API reuses this store with its own collection and a TTL (`expiresAt`) on each counter. */
  options: { collection?: string; ttlMs?: number } = {},
): WriteBudgetStore {
  const collection = options.collection ?? MCP_USAGE;
  /**
   * One transaction. `call` adds a call, `writeDelta` adds (or, for a refund, removes) writes and
   * `checkWrite` refuses at the write cap.
   */
  const run = (
    uid: string,
    day: string,
    step: { call: boolean; writeDelta: number; checkWrite: boolean },
  ): Promise<UsageVerdict> =>
    firestore.runTransaction(async (tx) => {
      const ref = firestore.collection(collection).doc(uid);
      const snap = await tx.get(ref);
      const updatedAt = Timestamp.now();
      // Pushed out on every counted call, so a counter that is no longer used expires by TTL.
      const expiry =
        options.ttlMs === undefined
          ? {}
          : { expiresAt: Timestamp.fromMillis(updatedAt.toMillis() + options.ttlMs) };
      const sameDay = snap.exists && snap.get('day') === day;
      const calls = sameDay ? Number(snap.get('calls') ?? 0) : 0;
      const writes = sameDay ? Number(snap.get('writes') ?? 0) : 0;
      if (step.call && calls >= caps.calls) return 'calls' as const;
      if (step.checkWrite && writes >= caps.writes) return 'writes' as const;
      const addCall = step.call ? 1 : 0;
      const addWrite = step.writeDelta;
      if (addWrite < 0 && (!sameDay || writes <= 0)) return 'ok' as const;
      if (sameDay) {
        tx.update(ref, {
          calls: FieldValue.increment(addCall),
          writes: FieldValue.increment(addWrite),
          updatedAt,
          ...expiry,
        });
      } else {
        tx.set(ref, { day, calls: addCall, writes: addWrite, updatedAt, ...expiry });
      }
      return 'ok' as const;
    });
  return {
    consume: (uid, day, write) =>
      run(uid, day, { call: true, writeDelta: write ? 1 : 0, checkWrite: write }),
    begin: (uid, day, write) =>
      run(uid, day, { call: true, writeDelta: write ? 1 : 0, checkWrite: write }),
    refundWrite: async (uid, day) => {
      await run(uid, day, { call: false, writeDelta: -1, checkWrite: false });
    },
  };
}
