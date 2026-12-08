import { logger } from 'firebase-functions/v2';

/**
 * The connector's second kill switch (MCP audit E11). The first is the `MCP_CONNECTOR_ENABLED`
 * environment variable, fixed at deploy time. This one is a Firestore document the owner edits in
 * the console, read at most every 30 seconds per instance, so a stop needs no deploy.
 *
 * Fields of `system/mcpConfig` (Functions-only: the `system/**` rules refuse every client):
 * - `enabled: false` turns the whole connector off (503, like the environment variable);
 * - `writesEnabled: false` keeps reads working and refuses every write tool.
 * - `aiUid` (read by the OAuth store, not here) names the one account allowed on `/mcp-ai`.
 *
 * Anything else, a missing document, a missing field or a failed read is permissive: the flag can
 * only stop the connector, never start it (the environment variable still has to be on).
 */
export const MCP_CONFIG_PATH = 'system/mcpConfig';
export const FLAG_CACHE_TTL_MS = 30_000;

export interface McpConfigDoc {
  enabled?: unknown;
  writesEnabled?: unknown;
}

export interface ConnectorFlags {
  /** The environment variable and the Firestore flag both allow the connector. */
  isEnabled(): Promise<boolean>;
  /** Writes are not paused by the Firestore flag. */
  writesEnabled(): Promise<boolean>;
}

export function createConnectorFlags(options: {
  /** The environment switch, read on every request. */
  envEnabled(): boolean;
  /** Reads `system/mcpConfig`; `undefined` when the document does not exist. */
  readConfig(): Promise<McpConfigDoc | undefined>;
  now?: () => number;
  ttlMs?: number;
}): ConnectorFlags {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs ?? FLAG_CACHE_TTL_MS;
  let cached: { at: number; config: McpConfigDoc } | undefined;
  let inflight: Promise<McpConfigDoc> | undefined;

  const load = async (): Promise<McpConfigDoc> => {
    if (cached && now() - cached.at < ttlMs) return cached.config;
    inflight ??= options
      .readConfig()
      .then((doc) => ({ ...(doc ?? {}) }))
      .catch((error: unknown) => {
        // Keep the last known value (permissive when there is none) and look again next time.
        logger.warn('Could not read the MCP config flag', { error });
        return cached?.config ?? {};
      })
      .then((config) => {
        cached = { at: now(), config };
        return config;
      })
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  };

  return {
    async isEnabled() {
      // While the environment switch is off nothing else runs: no Firestore read.
      if (!options.envEnabled()) return false;
      return (await load()).enabled !== false;
    },
    async writesEnabled() {
      return (await load()).writesEnabled !== false;
    },
  };
}
