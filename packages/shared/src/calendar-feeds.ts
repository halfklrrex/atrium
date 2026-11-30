import { z } from 'zod';
import { idSchema, timestampSchema } from './schemas/common';

/**
 * Calendar subscription feeds (CAL-1, docs/specs/CAL-1-ics-feed.md): a secret URL that serves a
 * person's dates as an ICS calendar. `users/{uid}/calendarFeeds/{feedId}` is readable by its
 * approved owner and written only by Cloud Functions; `calendarFeedIndex/{sha256hex}` (hash of
 * `feedId.secret` to uid and feed) is Functions-only. The URL carries the secret; only its hash is
 * stored, and the settings card never shows the URL again.
 */

/** Feeds one person may have. */
export const CALENDAR_FEED_MAX_PER_USER = 10;
export const CALENDAR_FEED_NAME_MAX = 60;
/** Requests per minute and per day, per feed. */
export const CALENDAR_FEED_CALLS_PER_MINUTE = 60;
export const CALENDAR_FEED_DAILY_CALLS = 2000;
/** A feed not fetched for this many days is paused by the daily purge. */
export const CALENDAR_FEED_PAUSE_AFTER_DAYS = 180;
/** `lastFetchedAt` is written at most once in this many milliseconds. */
export const CALENDAR_FEED_LAST_FETCHED_WRITE_MS = 60 * 60 * 1000;
/** Where a feed's URL lives; `{feedId}.{secret}.ics` follows. */
export const CALENDAR_FEED_BASE_URL = 'https://atrium-workboards.web.app/api/calendar/';
/** The secret is 32 random bytes in base64url (43 characters), like an incoming hook's. */
export const CALENDAR_FEED_SECRET_LENGTH = 43;
/** Characters of the secret kept on the feed for display. */
export const CALENDAR_FEED_PREFIX_LENGTH = 6;
/** The one callable, with an `action` (create, reset, update, delete). */
export const MANAGE_CALENDAR_FEED_CALLABLE = 'manageCalendarFeed';

export const CALENDAR_FEED_KINDS = ['my_work', 'board'] as const;
export const calendarFeedKindSchema = z.enum(CALENDAR_FEED_KINDS);
export type CalendarFeedKind = z.infer<typeof calendarFeedKindSchema>;

export const calendarFeedNameSchema = z.string().trim().min(1).max(CALENDAR_FEED_NAME_MAX);

/**
 * `users/{uid}/calendarFeeds/{feedId}`. No secret, no hash, no URL. `boardId` and `columnIds`
 * only mean something for kind `board`; `workspaceId` is the board's workspace (for display), or
 * the one workspace a `my_work` feed is limited to.
 */
export const calendarFeedSchema = z
  .object({
    name: calendarFeedNameSchema,
    kind: calendarFeedKindSchema,
    boardId: idSchema.nullable(),
    workspaceId: idSchema.nullable(),
    /** The date and timeline columns to include; `null` means all of them. */
    columnIds: z.array(idSchema).max(200).nullable(),
    includeDone: z.boolean(),
    /** First characters of the secret, for the settings card. */
    prefix: z.string().length(CALENDAR_FEED_PREFIX_LENGTH),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
    /** Written at most once an hour. */
    lastFetchedAt: timestampSchema.nullable(),
    /** Set by the daily purge after 180 days without a fetch; cleared by resuming or resetting. */
    pausedAt: timestampSchema.nullable(),
    /** Set by a reset or a resume so the daily pause does not undo it. Absent on older feeds. */
    resumedAt: timestampSchema.nullable().optional(),
  })
  .refine((v) => v.kind === 'my_work' || v.boardId !== null, {
    message: 'A board feed needs a board',
    path: ['boardId'],
  });
export type CalendarFeed = z.infer<typeof calendarFeedSchema>;

/** `calendarFeedIndex/{sha256hex}`: how the route finds a feed from the presented token. Functions-only. */
export const calendarFeedIndexSchema = z.object({
  uid: z.string().min(1).max(128),
  feedId: idSchema,
  createdAt: timestampSchema,
});
export type CalendarFeedIndex = z.infer<typeof calendarFeedIndexSchema>;

/** The full secret URL. Shown once (at creation and after a reset); only its hash is kept. */
export const calendarFeedUrlSchema = z
  .string()
  .startsWith(CALENDAR_FEED_BASE_URL)
  .endsWith('.ics')
  .max(CALENDAR_FEED_BASE_URL.length + 256);

/** The same URL with the scheme swapped, for one-click subscribe on Apple devices. */
export function calendarFeedWebcalUrl(url: string): string {
  return url.replace(/^https:\/\//, 'webcal://');
}

// ---- the `manageCalendarFeed` callable ----------------------------------------------------------

const columnIdsSchema = z.array(idSchema).min(1).max(200);

/** One callable, four actions (keeps the function count down). `uid` is never in the request. */
export const manageCalendarFeedRequestSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('create'),
      name: calendarFeedNameSchema,
      kind: calendarFeedKindSchema,
      /** Kind `board`: the board. Kind `my_work`: must be absent. */
      boardId: idSchema.optional(),
      /** Kind `my_work`: limit the feed to one workspace. Kind `board`: ignored (the board's own). */
      workspaceId: idSchema.optional(),
      /** Kind `board`: the date and timeline columns to include; absent means all of them. */
      columnIds: columnIdsSchema.optional(),
      includeDone: z.boolean().default(false),
    })
    .strict()
    .refine((v) => (v.kind === 'board') === (v.boardId !== undefined), {
      message: 'A board feed needs a board, and a My work feed has none',
      path: ['boardId'],
    })
    .refine((v) => v.kind === 'board' || v.columnIds === undefined, {
      message: 'Only a board feed chooses columns',
      path: ['columnIds'],
    }),
  z.object({ action: z.literal('reset'), feedId: idSchema }).strict(),
  z
    .object({
      action: z.literal('update'),
      feedId: idSchema,
      name: calendarFeedNameSchema.optional(),
      /** `null` means all date and timeline columns again. */
      columnIds: columnIdsSchema.nullable().optional(),
      includeDone: z.boolean().optional(),
      /** Resume a paused feed. */
      resume: z.literal(true).optional(),
    })
    .strict()
    .refine(
      (v) =>
        v.name !== undefined ||
        v.columnIds !== undefined ||
        v.includeDone !== undefined ||
        v.resume !== undefined,
      'Nothing to change.',
    ),
  z.object({ action: z.literal('delete'), feedId: idSchema }).strict(),
]);
export type ManageCalendarFeedRequest = z.infer<typeof manageCalendarFeedRequestSchema>;

/** The URLs come back from `create` and `reset` only; the settings card never gets them again. */
export const manageCalendarFeedResultSchema = z.object({
  feedId: idSchema,
  url: calendarFeedUrlSchema.optional(),
  webcalUrl: z.string().startsWith('webcal://').optional(),
  deleted: z.boolean().optional(),
});
export type ManageCalendarFeedResult = z.infer<typeof manageCalendarFeedResultSchema>;
