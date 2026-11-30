import { createHash, randomBytes } from 'node:crypto';
import {
  CALENDAR_FEED_BASE_URL,
  CALENDAR_FEED_MAX_PER_USER,
  CALENDAR_FEED_PREFIX_LENGTH,
  calendarFeedWebcalUrl,
  resolveBoardRole,
  type ManageCalendarFeedRequest,
  type ManageCalendarFeedResult,
} from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';
import { writeApiAudit, type ApiAuditStore } from '../api/audit';
import type { CalendarBoardRecord, CalendarFeedStore } from './store';

/**
 * The `manageCalendarFeed` callable (CAL-1 D8) as plain functions over the store, so it is unit
 * tested without Firebase. The kill switch is checked first. The uid comes from the signed-in
 * caller only (`actorFromRequest` in the callable file, never the request body). The URL
 * (`.../api/calendar/{feedId}.{secret}.ics`) is returned by create and reset only; just the SHA-256
 * of `feedId.secret` is stored, never the secret. Neither the secret nor the URL is logged or
 * audited.
 */

/** Calls per person: one every this many milliseconds. */
export const CALENDAR_CALL_GAP_MS = 2000;
/** One audit row per person, feed and action in this window. */
export const CALENDAR_AUDIT_WINDOW_MS = 10 * 60 * 1000;

export interface CalendarManageDeps {
  store: CalendarFeedStore;
  audit: ApiAuditStore;
  now: () => number;
  /** The `CALENDAR_FEEDS_ENABLED` flag. */
  enabled: () => boolean;
  /** One call every couple of seconds per person (per instance); absent means no limit (tests). */
  callGate?: CallGate;
  /** When each (person, feed, action) was last audited, so a loop cannot fill the audit log. */
  auditedAt?: Map<string, number>;
}

/** At most one call per `minGapMs` for each person on this instance. */
export class CallGate {
  private readonly last = new Map<string, number>();
  constructor(
    private readonly now: () => number,
    private readonly minGapMs = CALENDAR_CALL_GAP_MS,
  ) {}
  take(uid: string): boolean {
    const at = this.now();
    const previous = this.last.get(uid);
    if (previous !== undefined && at - previous < this.minGapMs) return false;
    this.last.set(uid, at);
    if (this.last.size > 5000) this.last.delete(this.last.keys().next().value as string);
    return true;
  }
}

/** `details.reason` of the kill-switch refusal, so the web app can show an "unavailable" state. */
export const CALENDAR_DISABLED_REASON = 'kill-switch';
export const CALENDAR_DISABLED_MESSAGE = 'Calendar feeds are not switched on for this site yet.';

/** A fresh secret: 32 random bytes, base64url (43 characters, no `.`). Never log it. */
export const newCalendarFeedSecret = (): string => randomBytes(32).toString('base64url');

/** The token in the URL: `{feedId}.{secret}` (the file name adds `.ics`). */
export const calendarFeedToken = (feedId: string, secret: string): string => `${feedId}.${secret}`;

/** SHA-256 hex of `feedId.secret`: the document id in `calendarFeedIndex`. */
export const hashCalendarFeedToken = (token: string): string =>
  createHash('sha256').update(token, 'utf8').digest('hex');

export const calendarFeedUrl = (feedId: string, secret: string): string =>
  `${CALENDAR_FEED_BASE_URL}${calendarFeedToken(feedId, secret)}.ics`;

const notFound = () => new HttpsError('not-found', 'No such calendar feed.');

/** The board, when the caller can read it and it is active; the same `not-found` otherwise. */
async function readableBoard(
  deps: CalendarManageDeps,
  boardId: string,
  uid: string,
): Promise<CalendarBoardRecord> {
  const record = await deps.store.getBoard(boardId);
  if (!record?.roles || record.state !== 'active') {
    throw new HttpsError('not-found', 'Board not found.');
  }
  if (!resolveBoardRole(record.board, uid, record.roles[uid])) {
    throw new HttpsError('not-found', 'Board not found.');
  }
  return record;
}

/** Every id must be a date or timeline column of the board; duplicates collapse. */
function checkColumns(board: CalendarBoardRecord, columnIds: readonly string[]): string[] {
  const allowed = new Set(
    board.columns.filter((c) => c.type === 'date' || c.type === 'timeline').map((c) => c.id),
  );
  const unique = [...new Set(columnIds)];
  if (!unique.every((id) => allowed.has(id))) {
    throw new HttpsError('invalid-argument', 'Pick date or timeline columns of this board.');
  }
  return unique;
}

const audited = (
  deps: CalendarManageDeps,
  uid: string,
  feedId: string,
  action: string,
  ok = true,
): Promise<void> => {
  if (deps.auditedAt) {
    const key = `${uid}/${feedId}/${action}`;
    const last = deps.auditedAt.get(key);
    if (last !== undefined && deps.now() - last < CALENDAR_AUDIT_WINDOW_MS)
      return Promise.resolve();
    deps.auditedAt.set(key, deps.now());
    if (deps.auditedAt.size > 5000)
      deps.auditedAt.delete(deps.auditedAt.keys().next().value as string);
  }
  return writeApiAudit(deps.audit, deps.now(), {
    kind: 'call',
    method: 'CALL',
    route: `manageCalendarFeed.${action}`,
    uid,
    feedId,
    ok,
    status: ok ? 200 : 400,
  });
};

export async function manageCalendarFeed(
  deps: CalendarManageDeps,
  uid: string,
  input: ManageCalendarFeedRequest,
): Promise<ManageCalendarFeedResult> {
  if (!deps.enabled()) {
    throw new HttpsError('failed-precondition', CALENDAR_DISABLED_MESSAGE, {
      reason: CALENDAR_DISABLED_REASON,
    });
  }
  if (deps.callGate && !deps.callGate.take(uid)) {
    throw new HttpsError('resource-exhausted', 'Too many requests. Wait a moment and try again.', {
      retryAfter: Math.ceil(CALENDAR_CALL_GAP_MS / 1000),
    });
  }
  switch (input.action) {
    case 'create':
      return create(deps, uid, input);
    case 'reset':
      return reset(deps, uid, input.feedId);
    case 'update':
      return update(deps, uid, input);
    case 'delete':
      return remove(deps, uid, input.feedId);
  }
}

async function create(
  deps: CalendarManageDeps,
  uid: string,
  input: Extract<ManageCalendarFeedRequest, { action: 'create' }>,
): Promise<ManageCalendarFeedResult> {
  let workspaceId: string | null = null;
  let columnIds: string[] | null = null;
  if (input.kind === 'board') {
    const record = await readableBoard(deps, input.boardId ?? '', uid);
    workspaceId = record.board.workspaceId;
    if (input.columnIds) columnIds = checkColumns(record, input.columnIds);
  } else if (input.workspaceId) {
    const roles = await deps.store.getWorkspaceRoles(input.workspaceId);
    if (!roles?.[uid]) throw new HttpsError('not-found', 'Workspace not found.');
    workspaceId = input.workspaceId;
  }
  const now = deps.now();
  const feedId = deps.store.newId();
  const secret = newCalendarFeedSecret();
  const created = await deps.store.createFeedIfRoom({
    uid,
    feedId,
    doc: {
      name: input.name,
      kind: input.kind,
      boardId: input.kind === 'board' ? (input.boardId ?? null) : null,
      workspaceId,
      columnIds,
      includeDone: input.includeDone,
      prefix: secret.slice(0, CALENDAR_FEED_PREFIX_LENGTH),
      createdAt: now,
      updatedAt: now,
      lastFetchedAt: null,
      pausedAt: null,
    },
    hash: hashCalendarFeedToken(calendarFeedToken(feedId, secret)),
    now,
    max: CALENDAR_FEED_MAX_PER_USER,
  });
  if (!created) {
    throw new HttpsError(
      'resource-exhausted',
      `You can have at most ${CALENDAR_FEED_MAX_PER_USER} calendar feeds. Delete one first.`,
    );
  }
  await audited(deps, uid, feedId, 'create');
  const url = calendarFeedUrl(feedId, secret);
  return { feedId, url, webcalUrl: calendarFeedWebcalUrl(url) };
}

/** A new secret. The old URL stops working at once; a paused feed is resumed. */
async function reset(
  deps: CalendarManageDeps,
  uid: string,
  feedId: string,
): Promise<ManageCalendarFeedResult> {
  if (!(await deps.store.getFeed(uid, feedId))) throw notFound();
  const secret = newCalendarFeedSecret();
  await deps.store.replaceHash({
    uid,
    feedId,
    hash: hashCalendarFeedToken(calendarFeedToken(feedId, secret)),
    prefix: secret.slice(0, CALENDAR_FEED_PREFIX_LENGTH),
    now: deps.now(),
  });
  await audited(deps, uid, feedId, 'reset');
  const url = calendarFeedUrl(feedId, secret);
  return { feedId, url, webcalUrl: calendarFeedWebcalUrl(url) };
}

/** Name, columns, the done switch and resume. Never the kind, the board or the secret. */
async function update(
  deps: CalendarManageDeps,
  uid: string,
  input: Extract<ManageCalendarFeedRequest, { action: 'update' }>,
): Promise<ManageCalendarFeedResult> {
  const feed = await deps.store.getFeed(uid, input.feedId);
  if (!feed) throw notFound();
  const patch: Parameters<CalendarFeedStore['updateFeed']>[2] = { updatedAt: deps.now() };
  if (input.name !== undefined) patch.name = input.name;
  if (input.includeDone !== undefined) patch.includeDone = input.includeDone;
  if (input.resume) {
    patch.pausedAt = null;
    patch.resumedAt = deps.now();
  }
  if (input.columnIds !== undefined) {
    if (feed.kind !== 'board' || !feed.boardId) {
      throw new HttpsError('invalid-argument', 'Only a board feed chooses columns.');
    }
    if (input.columnIds === null) {
      patch.columnIds = null;
    } else {
      patch.columnIds = checkColumns(await readableBoard(deps, feed.boardId, uid), input.columnIds);
    }
  }
  await deps.store.updateFeed(uid, input.feedId, patch);
  await audited(deps, uid, input.feedId, 'update');
  return { feedId: input.feedId };
}

async function remove(
  deps: CalendarManageDeps,
  uid: string,
  feedId: string,
): Promise<ManageCalendarFeedResult> {
  const deleted = await deps.store.deleteFeed(uid, feedId);
  if (deleted) await audited(deps, uid, feedId, 'delete');
  return { feedId, deleted };
}
