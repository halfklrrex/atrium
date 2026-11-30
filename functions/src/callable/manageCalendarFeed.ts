import { manageCalendarFeedRequestSchema, manageCalendarFeedResultSchema } from '@atrium/shared';
import { onCall } from 'firebase-functions/v2/https';
import { adminApiAuditStore } from '../api/audit';
import { adminCalendarFeedStore } from '../calendar/admin-store';
import { calendarFeedsEnabled } from '../calendar/flag';
import { manageCalendarFeed as run } from '../calendar/manage';
import { actorFromRequest, parseInput } from '../lib/actor';
import { db } from '../lib/admin';

/**
 * Creates, resets, updates and deletes the caller's calendar subscription feeds (CAL-1). Approved
 * accounts only; the uid is the signed-in caller's, never a request field. The secret URL comes back
 * from `create` and `reset` once and is never stored or logged. Answers `failed-precondition` while
 * `CALENDAR_FEEDS_ENABLED` is not `true`.
 */
export const manageCalendarFeed = onCall(async (request) => {
  const actor = actorFromRequest(request);
  const input = parseInput(manageCalendarFeedRequestSchema, request.data, 'manageCalendarFeed');
  const firestore = db();
  const result = await run(
    {
      store: adminCalendarFeedStore(firestore),
      audit: adminApiAuditStore(firestore),
      now: Date.now,
      enabled: calendarFeedsEnabled,
    },
    actor.uid,
    input,
  );
  return manageCalendarFeedResultSchema.parse(result);
});
