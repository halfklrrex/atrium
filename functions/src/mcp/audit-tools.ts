import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { writeMcpAudit } from './oauth/audit';
import type { McpStore } from './oauth/store';

/**
 * One `tool_call` audit entry per tool call (OPS4 section 5): which tool, on which board, whether
 * it worked and how long it took. Never the arguments, the result, a token or any text of the
 * person's. `error` is a short code, not a message.
 */
export type ToolCallErrorCode =
  'user_error' | 'read_only' | 'writes_paused' | 'rate_limited' | 'daily_limit' | 'unexpected';

/** The id fields a tool call may name, in the order the first one found becomes the audit target (a file tool's target is the file; its board is recorded as `boardId`). */
const TARGET_KEYS = ['fileId', 'boardId', 'docId', 'dashboardId', 'teamId', 'viewId'] as const;

/**
 * The first of `fileId`, `boardId`, `docId`, `dashboardId`, `teamId`, `viewId` in a call's arguments, as the
 * entry's `targetKind` (`board`, `doc`, ...) and `targetId` (cut to 64 characters). Only an id is ever
 * recorded, never any other argument.
 */
export function auditTarget(args: unknown): { targetKind: string; targetId: string } | undefined {
  if (!args || typeof args !== 'object') return undefined;
  for (const key of TARGET_KEYS) {
    const value = (args as Record<string, unknown>)[key];
    if (typeof value === 'string' && value !== '') {
      return { targetKind: key.slice(0, -'Id'.length), targetId: value.slice(0, 64) };
    }
  }
  return undefined;
}

/**
 * Refusals that cost nothing to repeat (a read-only connection or paused writes) would let a
 * misbehaving agent write one audit row per call. This keeps one row per user, tool and reason per
 * window and counts the rows it left out, which the next written row reports as `suppressed`.
 */
export class RefusalAuditLimiter {
  private readonly seen = new Map<string, { at: number; suppressed: number }>();

  constructor(private readonly windowMs: number = 60_000) {}

  /** `write: false` means skip the row; otherwise `suppressed` rows were skipped since the last one. */
  check(key: string, now: number): { write: boolean; suppressed: number } {
    const entry = this.seen.get(key);
    if (entry && now - entry.at < this.windowMs) {
      entry.suppressed += 1;
      return { write: false, suppressed: 0 };
    }
    this.seen.set(key, { at: now, suppressed: 0 });
    if (this.seen.size > 5000) this.prune(now);
    return { write: true, suppressed: entry?.suppressed ?? 0 };
  }

  private prune(now: number): void {
    for (const [key, entry] of this.seen) {
      if (now - entry.at >= this.windowMs) this.seen.delete(key);
    }
  }
}

/** An id the audit may keep (a string cut to 64 characters), or `undefined`. */
const idOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value.slice(0, 64) : undefined;

/**
 * The item a call acted on, and how many rows it created: `itemId` from the arguments (an update,
 * a move, a comment), else the first id the result lists under `created` (a create call has no id
 * until it has run). Only ids and a count; never a name or a value.
 */
export function auditItem(args: unknown, result: unknown): { itemId?: string; count?: number } {
  const fromArgs =
    args && typeof args === 'object' ? idOf((args as Record<string, unknown>).itemId) : undefined;
  const created =
    result && typeof result === 'object' ? (result as { created?: unknown }).created : undefined;
  const rows = Array.isArray(created) ? created : [];
  const first = rows[0] as { id?: unknown } | undefined;
  const itemId = fromArgs ?? idOf(first?.id);
  return {
    ...(itemId ? { itemId } : {}),
    ...(rows.length > 0 ? { count: rows.length } : {}),
  };
}

export async function auditToolCall(
  store: Pick<McpStore, 'appendAudit'>,
  now: number,
  auth: AuthInfo,
  call: {
    tool: string;
    args: unknown;
    ms: number;
    error?: ToolCallErrorCode;
    /** What the tool returned; only ids and a count are read from it. */
    result?: unknown;
    /** The short reference of an unexpected error, also in the server log. */
    errorId?: string;
    /** The call returned the stored result of an earlier one (same requestId): nothing was created. */
    replayed?: boolean;
    /** Refusal rows left out since the last written one (see `RefusalAuditLimiter`). */
    suppressed?: number;
  },
): Promise<void> {
  const target = auditTarget(call.args);
  const boardId =
    call.args && typeof call.args === 'object' && 'boardId' in call.args
      ? (call.args as { boardId?: unknown }).boardId
      : undefined;
  const grantId = auth.extra?.grantId;
  await writeMcpAudit(store, now, {
    kind: 'tool_call',
    uid: String(auth.extra?.uid ?? ''),
    clientId: auth.clientId,
    ...(typeof grantId === 'string' ? { grantId } : {}),
    tool: call.tool,
    ...(typeof boardId === 'string' ? { boardId: boardId.slice(0, 64) } : {}),
    ...(target ?? {}),
    // A replay created nothing: it keeps the itemId argument, but not the original ids or count.
    ...auditItem(call.args, call.replayed ? undefined : call.result),
    ...(call.replayed ? { replayed: true } : {}),
    ok: call.error === undefined,
    ...(call.error ? { error: call.error } : {}),
    ...(call.errorId ? { errorId: call.errorId } : {}),
    ...(call.suppressed ? { suppressed: call.suppressed } : {}),
    ms: call.ms,
  });
}
