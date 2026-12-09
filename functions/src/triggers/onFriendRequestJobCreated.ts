import { FIRESTORE_DATABASE_ID } from '@atrium/shared';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { db } from '../lib/admin';
import { adminFriendsStore } from '../lib/admin-friends';
import { processFriendRequestJob } from '../lib/friends';

/**
 * Delivers a queued friend request (FRIENDS-1). `sendFriendRequest` only writes the sender's outbox
 * row and one job per email and returns at once, so how long it takes never depends on whether the
 * email has an account. This trigger does the part that does: the account lookup, the decline
 * cooldown, the request document and the bell. It always deletes the job; unknown and non-approved
 * emails end right there.
 *
 * The event is only a doorbell: the job is read from the database, not from the payload. No retry:
 * the work is idempotent but a failure is logged and the request is simply not delivered (the sender
 * sees the same Sent row either way).
 */
export const onFriendRequestJobCreated = onDocumentCreated(
  {
    // `database` is required: a trigger without it listens to the project's default database only.
    document: 'friendRequestJobs/{jobId}',
    database: FIRESTORE_DATABASE_ID,
    region: 'europe-west1',
    retry: false,
    memory: '256MiB',
  },
  async (event) => {
    await processFriendRequestJob(adminFriendsStore(db()), event.params.jobId, Date.now());
  },
);
