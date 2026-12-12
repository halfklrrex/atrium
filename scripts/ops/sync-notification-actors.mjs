// One-off, idempotent backfill (PROFILE-1): refreshes the sender's name and picture stored on
// notification docs (`users/{recipient}/notifications/{id}`: `actorName`, `actorPhotoURL`) for every
// sender whose current effective name or picture differs. It uses the same logic as the Cloud
// Function that runs on an identity change (`syncNotificationActors`), so all copies agree.
//
//   Dry run (default, writes nothing):
//     Emulator:    FIRESTORE_EMULATOR_HOST=127.0.0.1:<port> FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:<port> \
//                  pnpm exec tsx scripts/ops/sync-notification-actors.mjs
//     Production:  pnpm exec tsx scripts/ops/sync-notification-actors.mjs --project atrium-board
//                  (uses Application Default Credentials: `gcloud auth application-default login`)
//   Apply:         add --yes (to either)
//   One person:    add --uid <uid>
//
// Safety:
// - The dry run prints uids and counts only. It never prints names, emails or picture URLs.
// - It writes only `actorName` and `actorPhotoURL`, never `readAt` or any other field, and skips
//   docs that already match, so a second run writes nothing.
// - A sender whose account no longer exists is reported and skipped.
// - One run looks at up to 5000 notifications per sender (the same cap as the Function).
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { FIRESTORE_DATABASE_ID, identityOverrideOf } from '@atrium/shared';
import { adminNotificationActorStore } from '../../functions/src/lib/admin-identity.ts';
import { syncNotificationActors } from '../../functions/src/lib/notification-actors.ts';

// firebase-admin is a dependency of `functions`, not of the repo root: resolve it from there.
const require = createRequire(new URL('../../functions/package.json', import.meta.url));
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { FieldPath, getFirestore } = require('firebase-admin/firestore');

const PAGE = 1000;
const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const PROJECT_PATTERN = /^[a-z][a-z0-9-]{4,29}$/;

/** Every distinct `actorId` on any notification, found by paging the collection group by id. */
export async function listActorIds(firestore) {
  const ids = new Set();
  let cursor = null;
  for (;;) {
    let query = firestore
      .collectionGroup('notifications')
      .orderBy(FieldPath.documentId())
      .select('actorId')
      .limit(PAGE);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    for (const doc of snap.docs) {
      const id = doc.get('actorId');
      if (typeof id === 'string' && UID_PATTERN.test(id)) ids.add(id);
    }
    if (snap.size < PAGE) break;
    cursor = snap.docs.at(-1);
  }
  return [...ids].sort();
}

/** The sender as `updateMyIdentity` sees them: Auth values plus `users/{uid}` name and picture. */
async function loadActor(firestore, auth, uid) {
  let user;
  try {
    user = await auth.getUser(uid);
  } catch (error) {
    if (error?.code === 'auth/user-not-found') return null;
    throw error;
  }
  const snap = await firestore.collection('users').doc(uid).get();
  return {
    uid,
    email: user.email ?? null,
    emailVerified: user.emailVerified,
    displayName: user.displayName ?? null,
    photoURL: user.photoURL ?? null,
    identity: identityOverrideOf(snap.exists ? snap.data() : null),
  };
}

export async function runSync({ firestore, auth, uid, dryRun = true, log = console.log }) {
  const store = adminNotificationActorStore(firestore);
  const uids = uid ? [uid] : await listActorIds(firestore);
  const summary = { senders: uids.length, updated: 0, missingAccounts: 0 };
  for (const id of uids) {
    const actor = await loadActor(firestore, auth, id);
    if (!actor) {
      summary.missingAccounts += 1;
      log(`  ${id}: account not found, skipped`);
      continue;
    }
    const count = await syncNotificationActors(store, actor, { dryRun });
    summary.updated += count;
    if (count > 0) log(`  ${id}: ${dryRun ? 'would update' : 'updated'} ${count}`);
  }
  log(
    `${dryRun ? 'Dry run: would update' : 'Updated'} ${summary.updated} notifications from ` +
      `${summary.senders} senders (${summary.missingAccounts} accounts not found).`,
  );
  return summary;
}

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv[0] === '--' ? argv.slice(1) : argv,
    options: {
      project: { type: 'string' },
      uid: { type: 'string' },
      yes: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  if (values.uid !== undefined && !UID_PATTERN.test(values.uid)) {
    throw new Error('--uid must be a plain account id.');
  }
  const production = Boolean(values.project);
  if (production && !PROJECT_PATTERN.test(values.project)) {
    throw new Error(`"${values.project}" is not a valid Firebase project id.`);
  }
  if (!production) {
    const host = process.env.FIRESTORE_EMULATOR_HOST ?? '';
    if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(host)) {
      throw new Error(
        'Set FIRESTORE_EMULATOR_HOST (and FIREBASE_AUTH_EMULATOR_HOST) to a local emulator, or pass --project.',
      );
    }
  }
  const app = initializeApp({
    projectId: values.project ?? process.env.GCLOUD_PROJECT ?? 'atrium-board',
  });
  const firestore = getFirestore(app, FIRESTORE_DATABASE_ID);
  const dryRun = !values.yes;
  await runSync({ firestore, auth: getAuth(app), uid: values.uid, dryRun });
  if (dryRun) console.log('\nThis was a dry run. Add --yes to write.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? `Error: ${error.message}` : error);
    process.exit(1);
  });
}
