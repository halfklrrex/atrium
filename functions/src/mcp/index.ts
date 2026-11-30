import { onRequest } from 'firebase-functions/v2/https';
import { db } from '../lib/admin';
import { adminMcpIdempotencyStore } from './idempotency';
import { createAdminClient } from './admin-client';
import { connectorEnabled, createMcpApp } from './app';
import { RefusalAuditLimiter } from './audit-tools';
import { createConnectorFlags, MCP_CONFIG_PATH } from './kill-switch';
import { MinuteLimiter, adminUsageStore } from './limits';
import { adminMcpStore } from './oauth/admin-store';
import type { McpStore } from './oauth/store';
import { adminServerOps } from './server-ops';
import { createService } from '@atrium/mcp-core';

/**
 * The hosted MCP connector (OPS4): one public HTTPS function behind Hosting rewrites. It ships
 * disabled; `MCP_CONNECTOR_ENABLED=true` in `functions/.env.atrium-board` switches it on. To stop
 * it without a deploy, set `enabled: false` (everything) or `writesEnabled: false` (reads only) on
 * the Firestore document `system/mcpConfig` (cached about 30 seconds; see `docs/mcp-connector.md`).
 * To stop it instantly, remove the `allUsers` `roles/run.invoker` binding from the `mcp` Cloud Run service.
 *
 * Firestore is touched lazily, on the first request that passes the kill switch.
 */
function lazy<T extends object>(factory: () => T): T {
  let value: T | undefined;
  const get = () => (value ??= factory());
  return new Proxy({} as T, {
    get: (_target, key) => {
      const target = get();
      const member = Reflect.get(target, key) as unknown;
      return typeof member === 'function' ? member.bind(target) : member;
    },
  });
}

const store = lazy<McpStore>(() => adminMcpStore(db()));
const usage = lazy(() => adminUsageStore(db()));
// Cloud Storage work for the hosted-only tools (files); the stdio server has none.
const serverOps = lazy(() => adminServerOps());
// Replay records for the `requestId` of the create tools: the public API's `apiIdempotency` store
// (24-hour TTL, `{uid}_` ids), with `mcp:`-prefixed keys so the two never share a record.
const idempotency = lazy(() => adminMcpIdempotencyStore(db()));

// The environment switch plus the cached Firestore flag; Firestore is read only while the
// environment switch is on, and a missing document or a failed read is permissive.
const flags = createConnectorFlags({
  envEnabled: connectorEnabled,
  readConfig: async () => (await db().doc(MCP_CONFIG_PATH).get()).data(),
});

const app = createMcpApp({
  store,
  isEnabled: () => flags.isEnabled(),
  server: {
    createService: (uid) =>
      createService({
        client: createAdminClient(db()),
        actor: { uid, workspaceFilter: null, source: 'mcp' },
        serverOps,
        idempotency,
      }),
    usage,
    limiter: new MinuteLimiter(),
    audit: store,
    now: Date.now,
    writesEnabled: () => flags.writesEnabled(),
    refusalAudit: new RefusalAuditLimiter(),
  },
});

export const mcp = onRequest(
  {
    invoker: 'public',
    cors: false,
    timeoutSeconds: 55,
    memory: '512MiB',
    maxInstances: 3,
    minInstances: 0,
  },
  app,
);
