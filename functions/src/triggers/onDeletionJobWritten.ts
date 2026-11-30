import { FIRESTORE_DATABASE_ID } from '@atrium/shared';
import * as logger from 'firebase-functions/logger';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { db } from '../lib/admin';
import { adminDeletionStore } from '../lib/admin-deletion';
import { runDeletionSlice } from '../lib/deletion-jobs';

/**
 * The deletion worker (GDPR-2 G2, D2): every write to `deletionJobs/{jobId}` runs one bounded slice of
 * that job and writes the progress back, which triggers the next slice. All the logic is in
 * `lib/deletion-jobs.ts`.
 *
 * The event is only a doorbell: the job is read from the database, never from the event payload, so a
 * stale or duplicated event cannot make the worker act on old data. Nothing can create a job yet (the
 * callables come in the next PR), so until then this never does anything.
 *
 * 512MiB and half a vCPU like the other functions that run long (the regional CPU quota, see
 * docs/specs/BUG-deploy-cpu-quota.md); a slice stops after 240 seconds, well inside the 540 limit.
 */
export const onDeletionJobWritten = onDocumentWritten(
  {
    // `database` is required: a trigger without it listens to the project's default database only.
    document: 'deletionJobs/{jobId}',
    database: FIRESTORE_DATABASE_ID,
    region: 'europe-west1',
    retry: true,
    timeoutSeconds: 540,
    memory: '512MiB',
  },
  async (event) => {
    await runDeletionSlice(
      {
        store: adminDeletionStore(db()),
        now: () => Date.now(),
        logger,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      },
      event.params.jobId,
    );
  },
);
