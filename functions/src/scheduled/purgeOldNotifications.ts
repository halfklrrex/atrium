import * as logger from 'firebase-functions/logger';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { db } from '../lib/admin';
import { adminSafetyNetStore } from '../lib/admin-deletion';
import { adminInboxAuth, adminInboxPurgeStore, adminInboxStore } from '../lib/admin-inbox';
import { adminNotificationPurgeStore } from '../lib/admin-notifications';
import { adminCalendarFeedStore } from '../calendar/admin-store';
import { pauseIdleCalendarFeeds } from '../calendar/pause';
import { runDeletionSafetyNet, runIsolatedSteps } from '../lib/deletion-safety-net';
import { purgeInbox } from '../lib/inbox-purge';
import { purgeExpiredNotifications } from '../lib/notifications';

/**
 * Daily purge: old notifications, closed Inbox threads, idle calendar feeds (paused after 180 days),
 * and the deletion safety net.
 * Bell notifications older than 180 days go first; then the Inbox purge deletes threads closed
 * more than 365 days ago (at most 200 per run) and stale `inboxLimits`; then the deletion safety net
 * (GDPR-2) starts the final sweep of account and workspace deletions whose wait is over and restarts
 * stalled or failed ones. Each step is isolated, so one failing never skips another; the run is
 * marked failed afterwards so it shows in the logs.
 */
export const purgeOldNotifications = onSchedule(
  {
    schedule: 'every day 04:00',
    timeZone: 'Etc/UTC',
    timeoutSeconds: 300,
  },
  async () => {
    const failed = await runIsolatedSteps(
      [
        {
          name: 'notifications',
          run: async () => {
            const deleted = await purgeExpiredNotifications(
              adminNotificationPurgeStore(db()),
              Date.now(),
            );
            logger.info(`Notification purge finished: deleted ${deleted} old notifications.`, {
              deleted,
            });
          },
        },
        {
          name: 'inbox',
          run: () => {
            const firestore = db();
            return purgeInbox({
              purgeStore: adminInboxPurgeStore(firestore),
              store: adminInboxStore(firestore),
              auth: adminInboxAuth(),
              now: () => new Date(),
              logger,
            });
          },
        },
        {
          name: 'calendar-feeds',
          run: async () => {
            await pauseIdleCalendarFeeds(adminCalendarFeedStore(db()), Date.now(), logger);
          },
        },
        {
          name: 'deletions',
          run: () => runDeletionSafetyNet(adminSafetyNetStore(db()), Date.now(), logger),
        },
      ],
      logger,
    );
    if (failed.length > 0) throw new Error('Daily purge finished with a failed step.');
  },
);
