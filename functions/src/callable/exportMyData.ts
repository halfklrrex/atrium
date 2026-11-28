import { exportMyDataRequestSchema, personalDataExportSchema } from '@atrium/shared';
import { onCall } from 'firebase-functions/v2/https';
import { actorFromRequest, parseInput } from '../lib/actor';
import { db } from '../lib/admin';
import { adminExportStore } from '../lib/admin-data-export';
import { exportMyData as run } from '../lib/data-export';

/**
 * Settings -> Privacy and data -> Download my data (GDPR-2 G1): returns the caller's personal data as
 * one JSON object. Approved accounts only (the default of `actorFromRequest`); one export per five
 * minutes, enforced in a transaction on `users/{uid}`.
 */
export const exportMyData = onCall({ memory: '512MiB', timeoutSeconds: 120 }, async (request) => {
  const actor = actorFromRequest(request);
  parseInput(exportMyDataRequestSchema, request.data, 'exportMyData');
  const result = await run(adminExportStore(db()), actor, Date.now());
  return personalDataExportSchema.parse(result);
});
