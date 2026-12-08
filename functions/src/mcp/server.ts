import {
  McpUserError,
  defineTools,
  imageContentOf,
  userErrorText,
  type McpService,
  type ToolDefinition,
} from '@atrium/mcp-core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { logger } from 'firebase-functions/v2';
import { auditToolCall, type RefusalAuditLimiter, type ToolCallErrorCode } from './audit-tools';
import { randomBytes } from 'node:crypto';
import { KEY_HELD_HINT } from '@atrium/mcp-core';
import {
  MCP_CALLS_PER_MINUTE,
  MCP_DAILY_CALLS,
  MCP_DAILY_WRITES,
  nextUsageReset,
  type MinuteLimiter,
  type UsageVerdict,
  usageDay,
  type WriteBudgetStore,
} from './limits';
import type { McpStore } from './oauth/store';

/**
 * The per-request MCP server of the hosted connector (OPS4 section 6, "PR E wiring"). Every tool of
 * `@atrium/mcp-core` is registered with the same description, schema and annotations as the stdio
 * server, wrapped with: the scope check, the usage limits, control-character stripping, error
 * mapping and one audit entry. The wrapper never logs arguments, results or tokens.
 */

export const WRITE_SCOPE = 'atrium:write';
export const READ_ONLY_MESSAGE =
  'This connection is read-only. Reconnect in Atrium and allow Write.';
export const WRITES_PAUSED_MESSAGE =
  'Writes are paused by the Atrium owner. Reads still work; try the write again later.';
export const UNEXPECTED_MESSAGE = 'Something went wrong on our side';

/** The wait a client is told about, rounded up to whole seconds (at least one). */
export function rateLimitMessage(retryAfterMs: number): string {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return `Too many requests (${MCP_CALLS_PER_MINUTE} a minute). Wait about ${seconds} seconds and try again.`;
}

/** Says which daily cap was hit and when the UTC day, and so the count, starts over. */
export function dailyLimitMessage(verdict: Exclude<UsageVerdict, 'ok'>, now: number): string {
  const minutes = Math.max(1, Math.ceil((nextUsageReset(now) - now) / 60_000));
  const wait =
    minutes >= 120
      ? `${Math.round(minutes / 60)} hours`
      : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const reset = `The count starts over at 00:00 UTC, in about ${wait}.`;
  return verdict === 'writes'
    ? `Daily limit reached: ${MCP_DAILY_WRITES} writes a day. Reads still work. ${reset}`
    : `Daily limit reached: ${MCP_DAILY_CALLS} calls a day. ${reset}`;
}

/** What an agent sees for an unexpected error: what to do next, and a reference for the owner. */
export const unexpectedMessage = (errorId: string, keyHeld = false): string =>
  `${UNEXPECTED_MESSAGE} (error ${errorId}). It is safe to retry a read; for a write, check with atrium_find_items before repeating it. If it keeps happening, tell the Atrium owner the error reference.${keyHeld ? ` ${KEY_HELD_HINT}` : ''}`;

export interface ServerDeps {
  /** The tool logic for one signed-in user, over all their memberships. */
  createService(uid: string): McpService;
  usage: WriteBudgetStore;
  limiter: MinuteLimiter;
  audit: Pick<McpStore, 'appendAudit'>;
  now: () => number;
  /** False while the Firestore flag pauses writes (reads keep working). Missing means never paused. */
  writesEnabled?: () => Promise<boolean>;
  /** Limits the audit rows of repeated cost-free refusals (read-only, paused). Missing means none. */
  refusalAudit?: RefusalAuditLimiter;
}

// C0 control characters except tab and line feed (OPS4 section 5, untrusted content).
// eslint-disable-next-line no-control-regex -- the point is to remove control characters
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F]/g;

/** Returns `value` with control characters removed from every string in it (keys included). */
export function stripControlChars<T>(value: T): T {
  if (typeof value === 'string') return value.replace(CONTROL_CHARS, '') as T;
  if (Array.isArray(value)) return value.map(stripControlChars) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key.replace(CONTROL_CHARS, '')] = stripControlChars(entry);
    }
    return out as T;
  }
  return value;
}

const errorResult = (text: string): CallToolResult => ({
  isError: true,
  content: [{ type: 'text', text: stripControlChars(text) }],
});

export function buildServerFor(authInfo: AuthInfo, deps: ServerDeps): McpServer {
  const uid = String(authInfo.extra?.uid ?? '');
  const service = deps.createService(uid);
  const server = new McpServer({ name: 'atrium', version: '1.0.0' });

  const runTool = async (tool: ToolDefinition, args: unknown): Promise<CallToolResult> => {
    const started = deps.now();
    const finish = async (
      result: CallToolResult,
      extra: {
        error?: ToolCallErrorCode;
        data?: unknown;
        errorId?: string;
        replayed?: boolean;
      } = {},
    ) => {
      let suppressed = 0;
      if (deps.refusalAudit && (extra.error === 'read_only' || extra.error === 'writes_paused')) {
        const verdict = deps.refusalAudit.check(`${uid}|${tool.name}|${extra.error}`, deps.now());
        if (!verdict.write) return result;
        suppressed = verdict.suppressed;
      }
      await auditToolCall(deps.audit, deps.now(), authInfo, {
        tool: tool.name,
        args,
        ms: deps.now() - started,
        ...(extra.error ? { error: extra.error } : {}),
        ...(extra.data !== undefined ? { result: extra.data } : {}),
        ...(extra.errorId ? { errorId: extra.errorId } : {}),
        ...(extra.replayed ? { replayed: true } : {}),
        ...(suppressed ? { suppressed } : {}),
      });
      return result;
    };
    const write = tool.scope === 'write';
    const day = usageDay(deps.now());
    // `begin` reserved the write. A call refused before it wrote anything gives it back; anything
    // that may have written (success, an unexpected error, an error mapped from a callable that
    // can fail halfway) keeps it.
    const refundWrite = async () => {
      try {
        await deps.usage.refundWrite(uid, day);
      } catch (error) {
        logger.error('Could not refund an MCP write', { tool: tool.name, error });
      }
    };
    try {
      if (write && !authInfo.scopes.includes(WRITE_SCOPE)) {
        return await finish(errorResult(READ_ONLY_MESSAGE), { error: 'read_only' });
      }
      if (write && deps.writesEnabled && !(await deps.writesEnabled())) {
        return await finish(errorResult(WRITES_PAUSED_MESSAGE), { error: 'writes_paused' });
      }
      if (!deps.limiter.take(uid)) {
        return await finish(errorResult(rateLimitMessage(deps.limiter.retryAfterMs(uid))), {
          error: 'rate_limited',
        });
      }
      const verdict = await deps.usage.begin(uid, day, write);
      if (verdict !== 'ok') {
        return await finish(errorResult(dailyLimitMessage(verdict, deps.now())), {
          error: 'daily_limit',
        });
      }
      try {
        const result = await tool.run((args ?? {}) as Record<string, unknown>);
        // A replay of a create (same `requestId`, same arguments) wrote nothing: it does not spend
        // the daily write budget.
        const replayed = (result as { replayed?: unknown } | null)?.replayed === true;
        if (write && replayed) await refundWrite();
        const text = JSON.stringify(stripControlChars(result)) ?? 'null';
        // A picture (atrium_get_image) rides under a non-enumerable key: it goes into an image block
        // and nowhere else (the text, the audit entry and the logs never see the bytes).
        const image = imageContentOf(result);
        return await finish(
          {
            content: [
              { type: 'text', text },
              ...(image
                ? [{ type: 'image' as const, data: image.data, mimeType: image.mimeType }]
                : []),
            ],
          },
          { data: result, ...(replayed ? { replayed: true } : {}) },
        );
      } catch (error) {
        if (error instanceof McpUserError) {
          if (write && !error.mayHaveWritten) await refundWrite();
          return await finish(errorResult(userErrorText(error)), { error: 'user_error' });
        }
        // An unexpected failure may have written something: it keeps the reserved write.
        throw error;
      }
    } catch (error) {
      const errorId = randomBytes(4).toString('hex');
      // Log the error object only: no arguments, no headers, no token.
      logger.error('MCP tool failed', { tool: tool.name, errorId, error });
      return await finish(
        errorResult(
          unexpectedMessage(
            errorId,
            Boolean((error as { requestIdHeld?: unknown } | null)?.requestIdHeld),
          ),
        ),
        {
          error: 'unexpected',
          errorId,
        },
      );
    }
  };

  for (const tool of defineTools(service)) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      },
      (args: unknown) => runTool(tool, args),
    );
  }
  return server;
}
