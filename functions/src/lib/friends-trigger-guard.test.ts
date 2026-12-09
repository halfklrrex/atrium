import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** Structural guards for the friend request trigger (FRIENDS-1), read from the source text. */
const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(src, path), 'utf8');

describe('onFriendRequestJobCreated', () => {
  const source = read('triggers/onFriendRequestJobCreated.ts');

  it('names the Atrium database like every other Firestore trigger', () => {
    expect(source).toMatch(/onDocumentCreated\(/);
    expect(source).toMatch(/database:\s*FIRESTORE_DATABASE_ID/);
    expect(source).toMatch(/document:\s*'friendRequestJobs\/\{jobId\}'/);
    expect(source).toMatch(/region:\s*'europe-west1'/);
  });

  it('reads the job from the database, not the event payload, and creates no client of its own', () => {
    expect(source).not.toMatch(/event\.data/);
    expect(source).not.toMatch(/\bgetFirestore\(/);
  });

  it('is exported from the functions index', () => {
    expect(read('index.ts')).toMatch(/onFriendRequestJobCreated/);
  });

  it('sendFriendRequest no longer pads its answer or looks the email up', () => {
    const callable = read('lib/friends.ts');
    const sendPart = callable.slice(
      callable.indexOf('export async function sendFriendRequest'),
      callable.indexOf('export async function processFriendRequestJob'),
    );
    expect(sendPart).not.toMatch(/sleep|MIN_SEND_DURATION/);
    expect(sendPart).not.toMatch(/findApprovedByEmail|getApproved/);
  });
});
