import { createService } from '@atrium/mcp-core';
import { onRequest } from 'firebase-functions/v2/https';
import { db } from '../lib/admin';
import { isBoardWorkspaceArchived } from '../lib/assert-workspace-active';
import { createAdminClient } from '../mcp/admin-client';
import { MinuteLimiter } from '../mcp/limits';
import { adminMcpStore } from '../mcp/oauth/admin-store';
import { AtriumOAuthProvider } from '../mcp/oauth/provider';
import { adminApiAuditStore } from './audit';
import { adminIdempotencyStore } from './idempotency';
import { adminCalendarFeedStore } from '../calendar/admin-store';
import { calendarFeedsEnabled } from '../calendar/flag';
import { adminIncomingHookStore } from '../webhooks/incoming-admin-store';
import { webhooksEnabled } from '../webhooks/flag';
import { adminApiTokenStore } from './admin-token-store';
import { apiEnabled, createApiApp } from './app';
import { createCalendarRouter, newCalendarLimiter, newCalendarMissLimiter } from './calendar';
import { createHooksRouter, newHookLimiter } from './hooks';
import { verifyApiToken, type ApiAuthDeps } from './auth';
import {
  API_CALLS_PER_MINUTE,
  API_FAILED_AUTH_PER_HOUR,
  API_FAILED_AUTH_WINDOW_MS,
  adminApiUsageStore,
  adminCalendarUsageStore,
  adminHookUsageStore,
} from './limits';

/**
 * The public HTTP API (P8): one public HTTPS function behind the Hosting rewrite `/api/**`. It ships
 * disabled; `API_ENABLED=true` in `functions/.env.atrium-board` switches it on. To stop it
 * instantly, remove the `allUsers` `roles/run.invoker` binding from the `api` Cloud Run service.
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

const tokenStore = lazy(() => adminApiTokenStore(db()));
const oauth = lazy(() => new AtriumOAuthProvider(adminMcpStore(db())));
const usage = lazy(() => adminApiUsageStore(db()));
const audit = lazy(() => adminApiAuditStore(db()));
const idempotency = lazy(() => adminIdempotencyStore(db()));

// One deps object per instance: `verifyApiToken` keeps its caches per deps object.
const authDeps: ApiAuthDeps = {
  store: tokenStore,
  verifyOAuthToken: (token) => oauth.verifyAccessToken(token),
};

const hooks = createHooksRouter({
  isEnabled: webhooksEnabled,
  isBoardArchived: isBoardWorkspaceArchived,
  store: lazy(() => adminIncomingHookStore(db())),
  // The hook's creator is the actor; `via` marks the item as made by the webhook.
  createService: (uid, via) =>
    createService({
      client: createAdminClient(db()),
      actor: { uid, via },
      hideEmails: true,
    }),
  limiter: newHookLimiter(),
  usage: lazy(() => adminHookUsageStore(db())),
  audit,
  idempotency,
  now: Date.now,
});

const calendar = createCalendarRouter({
  isEnabled: calendarFeedsEnabled,
  store: lazy(() => adminCalendarFeedStore(db())),
  // The feed's owner is the actor, so the service enforces their access on every fetch.
  createService: (uid) =>
    createService({ client: createAdminClient(db()), actor: { uid }, hideEmails: true }),
  limiter: newCalendarLimiter(),
  ipMisses: newCalendarMissLimiter(),
  usage: lazy(() => adminCalendarUsageStore(db())),
  audit,
  now: Date.now,
});

const app = createApiApp({
  isEnabled: apiEnabled,
  isBoardArchived: isBoardWorkspaceArchived,
  verify: (header) => verifyApiToken(header, authDeps),
  createService: (auth) =>
    createService({
      client: createAdminClient(db()),
      // `null` is "no restriction"; a list (even an empty one) is exactly those workspaces.
      actor: { uid: auth.uid, workspaceFilter: auth.workspaceIds },
      // Names are display names or "A member", never an email address.
      hideEmails: true,
    }),
  usage,
  limiter: new MinuteLimiter(API_CALLS_PER_MINUTE),
  ipFailures: new MinuteLimiter(API_FAILED_AUTH_PER_HOUR, Date.now, API_FAILED_AUTH_WINDOW_MS),
  audit,
  idempotency,
  hooks,
  calendar,
  now: Date.now,
});

export const api = onRequest(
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
