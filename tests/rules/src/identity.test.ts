import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { deleteField, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { USERS, createTestEnv, seedFixture } from './helpers';

/**
 * PROFILE-1: `users/{uid}.displayNameOverride`, `.photoVersion` and `.identityChangeTimesMs` are written
 * only by the `updateMyIdentity` callable (Admin SDK). A client can write none of them, alone or next
 * to an allowed field, on their own document or anyone else's.
 */

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await createTestEnv();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedFixture(env);
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(
      doc(ctx.firestore(), 'users', USERS.member),
      { displayNameOverride: 'Avery Q', photoVersion: 3, identityChangeTimesMs: [1] },
      { merge: true },
    );
  });
});

const as = (uid: string) => env.authenticatedContext(uid).firestore();
const userRef = (uid: string, target: string) => doc(as(uid), 'users', target);

const SERVER_FIELDS = ['displayNameOverride', 'photoVersion', 'identityChangeTimesMs'] as const;
const VALUES = {
  displayNameOverride: 'Someone Else',
  photoVersion: 99,
  identityChangeTimesMs: [],
} as const;

describe('users/{uid} identity fields', () => {
  it('lets the person read their own override', async () => {
    const snap = await assertSucceeds(getDoc(userRef(USERS.member, USERS.member)));
    if (snap.get('displayNameOverride') !== 'Avery Q') throw new Error('override not readable');
  });

  it.each(SERVER_FIELDS)('refuses a client writing %s on their own document', async (field) => {
    await assertFails(updateDoc(userRef(USERS.member, USERS.member), { [field]: VALUES[field] }));
    await assertFails(updateDoc(userRef(USERS.member, USERS.member), { [field]: deleteField() }));
  });

  it.each(SERVER_FIELDS)('refuses %s next to an allowed field', async (field) => {
    await assertFails(
      updateDoc(userRef(USERS.member, USERS.member), { theme: 'dark', [field]: VALUES[field] }),
    );
    await assertSucceeds(updateDoc(userRef(USERS.member, USERS.member), { theme: 'dark' }));
  });

  it.each(SERVER_FIELDS)('refuses writing %s on someone else', async (field) => {
    await assertFails(updateDoc(userRef(USERS.owner, USERS.member), { [field]: VALUES[field] }));
  });

  it('refuses a client creating a user document that carries them', async () => {
    await assertFails(
      setDoc(userRef('brand-new-user', 'brand-new-user'), {
        displayNameOverride: 'Avery Quinn',
        photoVersion: 1,
      }),
    );
  });
});
