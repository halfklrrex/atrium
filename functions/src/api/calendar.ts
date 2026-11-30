import { timingSafeEqual } from 'node:crypto';
import {
  CALENDAR_FEED_CALLS_PER_MINUTE,
  CALENDAR_FEED_LAST_FETCHED_WRITE_MS,
  CALENDAR_FEED_SECRET_LENGTH,
  buildFeedEvents,
  buildIcsCalendar,
  type FeedBoard,
  type FeedItem,
} from '@atrium/shared';
import { McpUserError, type McpService } from '@atrium/mcp-core';
import { Router, type Request, type Response } from 'express';
import { logger } from 'firebase-functions/v2';
import { MinuteLimiter, usageDay, type UsageStore } from '../mcp/limits';
import { hashCalendarFeedToken } from '../calendar/manage';
import type { CalendarFeedRecord, CalendarFeedStore } from '../calendar/store';
import { writeApiAudit, type ApiAuditEntry, type ApiAuditStore } from './audit';
import { ApiError, errorBody } from './errors';
import { secondsUntilNextUtcDay } from './limits';

/**
 * The calendar feed route, `GET /api/calendar/{feedId}.{secret}.ics` (CAL-1 D1, D6). Mounted by
 * `createApiApp` before the bearer-auth router: the secret in the path is the credential.
 *
 * - Off unless `CALENDAR_FEEDS_ENABLED=true` (503), on top of the API kill switch.
 * - The token is looked up by the SHA-256 of `feedId.secret` in `calendarFeedIndex`. Anything that is
 *   not a live feed of an approved account answers the same `404` (a wrong or reset secret, a deleted
 *   or paused feed, a blocked or pending owner, a board the owner can no longer read): no oracle.
 * - The feed acts as its owner at fetch time: the service reads through the owner's access, so a board
 *   the person lost disappears on the next refresh. Nothing is copied anywhere.
 * - 60 requests a minute (per instance) and 2,000 a day per feed, `429` with `Retry-After`.
 * - A good answer is `text/calendar; charset=utf-8` with `Cache-Control: private, max-age=300` (never
 *   a shared cache: the URL is a credential); every other answer is `no-store`. Express adds an `ETag`
 *   and answers a matching `If-None-Match` with `304`.
 * - Never logs or audits the token, the path or the URL: a failure logs the feed id and the error name
 *   only; the audit entry has the feed id, status and time.
 */

export const CALENDAR_BASE_PATH = '/api/calendar';
export const CALENDAR_AUDIT_ROUTE = '/api/calendar/:file';
export const CALENDAR_DISABLED_MESSAGE = 'Calendar feeds are not enabled.';
export const CALENDAR_NOT_FOUND_MESSAGE = 'Not found.';
export const CALENDAR_RATE_LIMIT_MESSAGE = 'Too many requests. Wait a minute and try again.';
export const CALENDAR_DAILY_LIMIT_MESSAGE = 'Daily limit reached. Try again tomorrow.';
/** Cache lifetime of a good answer, in seconds. */
export const CALENDAR_MAX_AGE_SECONDS = 300;
/** A refusal is audited at most this often per feed. */
const REFUSAL_AUDIT_INTERVAL_MS = 10 * 60 * 1000;

/** `{feedId}.{secret}.ics`: ids are letters and digits, the secret is 43 base64url characters. */
const FILE_PATTERN = new RegExp(
  `^([A-Za-z0-9]{8,40})\\.([A-Za-z0-9_-]{${CALENDAR_FEED_SECRET_LENGTH}})\\.ics$`,
);

export interface CalendarRouteDeps {
  /** `CALENDAR_FEEDS_ENABLED === 'true'`, read on every request. */
  isEnabled(): boolean;
  store: CalendarFeedStore;
  /** The service acting as the feed's owner. */
  createService(uid: string): McpService;
  /** Per feed, requests a minute. */
  limiter: MinuteLimiter;
  /** Per client IP, misses (404s) a minute: an IP over it is not served unknown URLs (no Firestore read). */
  ipMisses: MinuteLimiter;
  /** Daily counters, key `cal_<feedId>`. */
  usage: UsageStore;
  audit: ApiAuditStore;
  now: () => number;
}

export const newCalendarLimiter = (now: () => number = Date.now): MinuteLimiter =>
  new MinuteLimiter(CALENDAR_FEED_CALLS_PER_MINUTE, now);

/** Misses (every 404) a client IP may cause a minute, per instance, before it is turned away. */
export const CALENDAR_MISSES_PER_IP_PER_MINUTE = 30;
export const CALENDAR_IP_LIMIT_MESSAGE = 'Too many failed attempts. Try again later.';
/** A feed URL that answered well stays "known good" this long on an instance. */
const KNOWN_GOOD_MS = 60 * 60 * 1000;

export const newCalendarMissLimiter = (now: () => number = Date.now): MinuteLimiter =>
  new MinuteLimiter(CALENDAR_MISSES_PER_IP_PER_MINUTE, now);

const sameId = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The ICS text of one feed, read through its owner's access. */
export async function renderCalendarFeed(
  deps: Pick<CalendarRouteDeps, 'createService' | 'now'>,
  uid: string,
  feed: CalendarFeedRecord,
): Promise<string> {
  const service = deps.createService(uid);
  let boards: FeedBoard[] = [];
  let items: FeedItem[] = [];
  let timezone: string | null = null;
  if (feed.kind === 'board') {
    // A board the owner lost access to throws `not_found`; the caller answers 404.
    const data = await service.calendarFeedBoard({ boardId: feed.boardId ?? '' });
    timezone = data.timeZone;
    boards = [data.board];
    items = data.items;
  } else {
    try {
      const data = await service.myWork({
        withDates: true,
        ...(feed.workspaceId ? { workspaceId: feed.workspaceId } : {}),
      });
      timezone = data.timeZone;
      boards = data.feedBoards ?? [];
      items = data.items.flatMap((row) =>
        row.feed
          ? [
              {
                id: row.itemId,
                boardId: row.boardId,
                name: row.name,
                groupTitle: row.feed.groupTitle,
                updatedAtMs: row.feed.updatedAtMs,
                values: row.feed.values,
              },
            ]
          : [],
      );
    } catch (error) {
      // A workspace the person left: a feed limited to it is gone (404, and no fetch is recorded);
      // an unrestricted feed just has fewer boards.
      if (!(error instanceof McpUserError) || feed.workspaceId) throw error;
    }
  }
  const events = buildFeedEvents({
    boards,
    items,
    timezone,
    nowMs: deps.now(),
    includeDone: feed.includeDone,
    columnIds: feed.columnIds,
    includeBoardNameInTitle: feed.kind === 'my_work',
  });
  return buildIcsCalendar({ name: feed.name, events });
}

export function createCalendarRouter(deps: CalendarRouteDeps): Router {
  const router = Router();

  const send = (res: Response, error: ApiError): void => {
    res.set('Cache-Control', 'no-store');
    for (const [name, value] of Object.entries(error.headers)) res.set(name, value);
    res.status(error.status).json(errorBody(error.code, error.message));
  };
  const notFound = () => new ApiError(404, 'not_found', CALENDAR_NOT_FOUND_MESSAGE);

  // Kill switch for this feature.
  router.use((_req, res, next) => {
    if (deps.isEnabled()) return next();
    send(res, new ApiError(503, 'api_disabled', CALENDAR_DISABLED_MESSAGE));
  });

  const lastTouch = new Map<string, number>();
  const touchLastFetched = async (uid: string, feedId: string, lastFetchedAt: number | null) => {
    const now = deps.now();
    const last = Math.max(lastFetchedAt ?? 0, lastTouch.get(feedId) ?? 0);
    if (last !== 0 && now - last < CALENDAR_FEED_LAST_FETCHED_WRITE_MS) return;
    lastTouch.set(feedId, now);
    if (lastTouch.size > 5000) lastTouch.delete(lastTouch.keys().next().value as string);
    try {
      await deps.store.touchLastFetched(uid, feedId, now);
    } catch (error) {
      logger.error('Could not record the fetch of a calendar feed', {
        feedId,
        errorName: (error as Error | undefined)?.name,
      });
    }
  };

  const knownGood = new Map<string, number>();
  const refusalAuditAt = new Map<string, number>();
  const audit = (entry: Omit<ApiAuditEntry, 'at' | 'expiresAt'>) =>
    writeApiAudit(deps.audit, deps.now(), entry);

  router.get('/:file', async (req: Request, res: Response) => {
    const started = deps.now();
    const ip = req.ip ?? 'unknown';
    let feedId: string | undefined;
    let uid: string | undefined;
    let failure: ApiError | undefined;
    let ics: string | undefined;
    try {
      // 0. An IP that keeps missing is not served URLs this instance has not seen work, so guessing
      // costs no Firestore read. A feed that answered well in the last hour still works (the brake
      // never turns a known good URL away), and a refused request is not counted again.
      const match = FILE_PATTERN.exec(String(req.params.file ?? ''));
      const hash = match ? hashCalendarFeedToken(`${match[1]}.${match[2]}`) : null;
      if (deps.ipMisses.over(ip) && !(hash && (knownGood.get(hash) ?? 0) > deps.now())) {
        throw new ApiError(429, 'rate_limited', CALENDAR_IP_LIMIT_MESSAGE, {
          'Retry-After': '60',
        });
      }

      // 1. Whose feed? Every way of failing here is the same 404.
      if (!match || !hash) throw notFound();
      const index = await deps.store.getIndex(hash);
      if (!index || !sameId(match[1]!, index.feedId)) throw notFound();
      feedId = index.feedId;
      uid = index.uid;
      const feed = await deps.store.getFeed(index.uid, index.feedId);
      if (!feed) throw notFound();
      if (feed.pausedAt !== null) throw notFound();
      if ((await deps.store.getAccountStatus(index.uid)) !== 'approved') throw notFound();

      // 2. Limits: they count only for a valid, live feed.
      const limitKey = `cal_${index.feedId}`;
      if (!deps.limiter.take(limitKey)) {
        throw new ApiError(429, 'rate_limited', CALENDAR_RATE_LIMIT_MESSAGE, {
          'Retry-After': '60',
        });
      }
      const verdict = await deps.usage.consume(limitKey, usageDay(deps.now()), true);
      if (verdict !== 'ok') {
        throw new ApiError(429, 'rate_limited', CALENDAR_DAILY_LIMIT_MESSAGE, {
          'Retry-After': String(secondsUntilNextUtcDay(deps.now())),
        });
      }

      // 3. The calendar, read as the owner.
      try {
        ics = await renderCalendarFeed(deps, index.uid, feed);
      } catch (error) {
        if (error instanceof McpUserError) throw notFound();
        throw error;
      }
      knownGood.set(hash, deps.now() + KNOWN_GOOD_MS);
      if (knownGood.size > 5000) knownGood.delete(knownGood.keys().next().value as string);
      void touchLastFetched(index.uid, index.feedId, feed.lastFetchedAt);
    } catch (error) {
      failure =
        error instanceof ApiError ? error : new ApiError(500, 'internal', 'Unexpected error');
      if (failure.status === 404) deps.ipMisses.take(ip);
      if (failure.status === 500) {
        logger.error('Calendar feed failed', {
          ...(feedId ? { feedId } : {}),
          errorName: (error as Error | undefined)?.name,
        });
      }
    }
    // A request that found a live feed and was still refused (limits, a paused or blocked owner, a lost
    // board, a bug) is audited, at most once per feed every ten minutes. A guess at an unknown URL is
    // not: nobody can fill the log by guessing or replaying a dead URL.
    if (failure && feedId && uid) {
      const last = refusalAuditAt.get(feedId);
      if (last === undefined || deps.now() - last >= REFUSAL_AUDIT_INTERVAL_MS) {
        refusalAuditAt.set(feedId, deps.now());
        if (refusalAuditAt.size > 5000) {
          refusalAuditAt.delete(refusalAuditAt.keys().next().value as string);
        }
        await audit({
          kind: 'call',
          method: 'GET',
          route: CALENDAR_AUDIT_ROUTE,
          feedId,
          uid,
          ok: false,
          status: failure.status,
          error: failure.code,
          ms: deps.now() - started,
        });
      }
    }
    if (failure) return send(res, failure);
    res.set({
      'Content-Type': 'text/calendar; charset=utf-8',
      'Cache-Control': `private, max-age=${CALENDAR_MAX_AGE_SECONDS}`,
      'Content-Disposition': 'inline; filename="atrium.ics"',
      'X-Robots-Tag': 'noindex',
      'Referrer-Policy': 'no-referrer',
    });
    res.status(200).send(ics);
  });

  // Anything else under /api/calendar is a plain 404 (no echo of the path).
  router.use((_req, res) => send(res, notFound()));
  router.use((_error: unknown, _req: Request, res: Response, next: (e?: unknown) => void) => {
    if (res.headersSent) return next(_error);
    send(res, new ApiError(500, 'internal', 'Unexpected error'));
  });

  return router;
}
