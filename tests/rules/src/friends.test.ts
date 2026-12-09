import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { USERS, createTestEnv, seedFixture } from './helpers';

/**
 * FRIENDS-1: `users/{uid}/friends/{friendUid}` and `friendRequests/{id}` are written only by Cloud
 * Functions (Admin SDK). The owner reads their own friends; the sender and the recipient read a
 * request; nobody else reads either; nobody writes either from a client.
 */

let env: RulesTestEnvironment;
const ts = Timestamp.fromMillis(1_700_000_000_000);
const A = USERS.member; // sender
const B = USERS.viewer; // recipient
const STRANGER = USERS.outsider;
const REQUEST_ID = `${A}_${B}`;

const friendDoc = (name: string) => ({
  displayName: name,
  photoURL: null,
  email: `${name.toLowerCase()}@example.com`,
  since: ts,
});
const outboxRow = { toEmail: 'blake@example.com', status: 'pending', createdAt: ts, expiresAt: ts };
const requestDoc = {
  fromUid: A,
  toUid: B,
  fromName: 'Avery Quinn',
  fromPhotoURL: null,
  outboxKey: 'a'.repeat(64),
  status: 'pending',
  createdAt: ts,
  expiresAt: ts,
};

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
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', A, 'friends', B), friendDoc('Blake'));
    await setDoc(doc(db, 'users', B, 'friends', A), friendDoc('Avery'));
    await setDoc(doc(db, 'friendRequests', REQUEST_ID), requestDoc);
    await setDoc(doc(db, 'users', B, 'friendRequestStates', REQUEST_ID), {
      state: 'declined',
      expiresAt: ts,
    });
    await setDoc(doc(db, 'friendRequestCooldowns', REQUEST_ID), {
      fromUid: A,
      toUid: B,
      cooldownUntil: ts,
      lastNotifiedAt: ts,
      expiresAt: ts,
    });
    await setDoc(doc(db, 'users', A, 'sentFriendRequests', 'a'.repeat(64)), outboxRow);
    await setDoc(doc(db, 'friendRequestJobs', 'job1'), { fromUid: A, email: 'x@example.com' });
  });
});

const as = (uid: string, claims?: Record<string, unknown>) =>
  env.authenticatedContext(uid, claims).firestore();

describe('users/{uid}/friends/{friendUid}', () => {
  it('lets a person read their own friend and list their friends', async () => {
    await assertSucceeds(getDoc(doc(as(A), 'users', A, 'friends', B)));
    await assertSucceeds(getDocs(collection(as(A), 'users', A, 'friends')));
  });

  it('refuses everyone else, including the friend, a stranger and a signed-out visitor', async () => {
    for (const uid of [B, STRANGER, USERS.owner, USERS.admin]) {
      await assertFails(getDoc(doc(as(uid), 'users', A, 'friends', B)));
      await assertFails(getDocs(collection(as(uid), 'users', A, 'friends')));
    }
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'users', A, 'friends', B)));
  });

  it('refuses a person who is not approved, even on their own friends', async () => {
    await assertFails(getDoc(doc(as(A, { acct: 'pending' }), 'users', A, 'friends', B)));
    await assertFails(getDoc(doc(as(A, { acct: 'blocked' }), 'users', A, 'friends', B)));
  });

  it('refuses every client write: create, update and delete, own side or the other', async () => {
    for (const uid of [A, B, STRANGER]) {
      const db = as(uid);
      await assertFails(setDoc(doc(db, 'users', uid, 'friends', 'someone'), friendDoc('Casey')));
      await assertFails(setDoc(doc(db, 'users', A, 'friends', 'someone'), friendDoc('Casey')));
      await assertFails(updateDoc(doc(db, 'users', A, 'friends', B), { displayName: 'Hacked' }));
      await assertFails(deleteDoc(doc(db, 'users', A, 'friends', B)));
      await assertFails(deleteDoc(doc(db, 'users', B, 'friends', A)));
    }
  });
});

describe('friendRequests/{id}', () => {
  it('lets only the recipient read the request', async () => {
    await assertSucceeds(getDoc(doc(as(B), 'friendRequests', REQUEST_ID)));
  });

  it('refuses the SENDER, by id and by query, so a request existing cannot tell them who has an account', async () => {
    await assertFails(getDoc(doc(as(A), 'friendRequests', REQUEST_ID)));
    await assertFails(
      getDocs(query(collection(as(A), 'friendRequests'), where('fromUid', '==', A))),
    );
    await assertFails(getDocs(query(collection(as(A), 'friendRequests'), where('toUid', '==', B))));
    await assertFails(getDocs(collection(as(A), 'friendRequests')));
    // A request that does not exist is refused the same way (no difference to observe).
    await assertFails(getDoc(doc(as(A), 'friendRequests', `${A}_nobody`)));
  });

  it('lets the recipient list only the requests sent to them', async () => {
    const col = (uid: string) => collection(as(uid), 'friendRequests');
    const received = await assertSucceeds(getDocs(query(col(B), where('toUid', '==', B))));
    if (received.size !== 1) throw new Error('the recipient did not see the request');
    await assertFails(getDocs(query(col(B), where('fromUid', '==', A))));
  });

  it('refuses a stranger reading the request, by id or by asking for someone else', async () => {
    await assertFails(getDoc(doc(as(STRANGER), 'friendRequests', REQUEST_ID)));
    await assertFails(
      getDocs(query(collection(as(STRANGER), 'friendRequests'), where('fromUid', '==', A))),
    );
    await assertFails(
      getDocs(query(collection(as(STRANGER), 'friendRequests'), where('toUid', '==', B))),
    );
    await assertFails(getDocs(collection(as(STRANGER), 'friendRequests')));
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'friendRequests', REQUEST_ID)));
  });

  it('refuses a recipient who is not approved', async () => {
    await assertFails(getDoc(doc(as(B, { acct: 'pending' }), 'friendRequests', REQUEST_ID)));
    await assertFails(getDoc(doc(as(B, { acct: 'blocked' }), 'friendRequests', REQUEST_ID)));
  });

  it('refuses every client write by the sender, the recipient or a stranger', async () => {
    for (const uid of [A, B, STRANGER]) {
      const db = as(uid);
      await assertFails(
        setDoc(doc(db, 'friendRequests', `${uid}_new`), { ...requestDoc, fromUid: uid }),
      );
      await assertFails(setDoc(doc(db, 'friendRequests', REQUEST_ID), requestDoc));
      await assertFails(updateDoc(doc(db, 'friendRequests', REQUEST_ID), { status: 'accepted' }));
      await assertFails(updateDoc(doc(db, 'friendRequests', REQUEST_ID), { status: 'declined' }));
      await assertFails(deleteDoc(doc(db, 'friendRequests', REQUEST_ID)));
    }
  });
});

describe('users/{uid}/friendRequestStates/{requestId} (the decline marker kept for the recipient)', () => {
  const stateDoc = { state: 'declined', expiresAt: ts };

  it('lets only the approved recipient read it, by id or as a list', async () => {
    await assertSucceeds(getDoc(doc(as(B), 'users', B, 'friendRequestStates', REQUEST_ID)));
    await assertSucceeds(getDocs(collection(as(B), 'users', B, 'friendRequestStates')));
  });

  it('refuses the sender, a stranger and a signed-out visitor, so a decline cannot be learned', async () => {
    for (const uid of [A, STRANGER, USERS.owner, USERS.admin]) {
      await assertFails(getDoc(doc(as(uid), 'users', B, 'friendRequestStates', REQUEST_ID)));
      await assertFails(getDocs(collection(as(uid), 'users', B, 'friendRequestStates')));
    }
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'users', B, 'friendRequestStates', REQUEST_ID)));
  });

  it('refuses a recipient who is not approved', async () => {
    const pending = as(B, { acct: 'pending' });
    const blocked = as(B, { acct: 'blocked' });
    await assertFails(getDoc(doc(pending, 'users', B, 'friendRequestStates', REQUEST_ID)));
    await assertFails(getDoc(doc(blocked, 'users', B, 'friendRequestStates', REQUEST_ID)));
  });

  it('refuses every client write, including the recipient and the sender', async () => {
    for (const uid of [A, B, STRANGER]) {
      const db = as(uid);
      await assertFails(setDoc(doc(db, 'users', B, 'friendRequestStates', 'new'), stateDoc));
      await assertFails(setDoc(doc(db, 'users', uid, 'friendRequestStates', 'new'), stateDoc));
      await assertFails(
        updateDoc(doc(db, 'users', B, 'friendRequestStates', REQUEST_ID), { state: 'pending' }),
      );
      await assertFails(deleteDoc(doc(db, 'users', B, 'friendRequestStates', REQUEST_ID)));
    }
  });
});

describe('friendRequestCooldowns/{id} (server-only)', () => {
  it('can be neither read nor written by anyone from a client', async () => {
    for (const uid of [A, B, STRANGER, USERS.owner, USERS.admin]) {
      const db = as(uid);
      await assertFails(getDoc(doc(db, 'friendRequestCooldowns', REQUEST_ID)));
      await assertFails(getDocs(collection(db, 'friendRequestCooldowns')));
      await assertFails(
        setDoc(doc(db, 'friendRequestCooldowns', 'x'), { fromUid: uid, toUid: B, expiresAt: ts }),
      );
      await assertFails(updateDoc(doc(db, 'friendRequestCooldowns', REQUEST_ID), { toUid: uid }));
      await assertFails(deleteDoc(doc(db, 'friendRequestCooldowns', REQUEST_ID)));
    }
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'friendRequestCooldowns', REQUEST_ID)));
  });
});

describe('users/{uid}.friendRequestTimesMs (the hourly request log)', () => {
  it('cannot be written by its owner, by itself or with a legal field', async () => {
    const db = as(A);
    await assertFails(updateDoc(doc(db, 'users', A), { friendRequestTimesMs: [] }));
    await assertFails(updateDoc(doc(db, 'users', A), { friendRequestTimesMs: [1, 2, 3] }));
    await assertFails(updateDoc(doc(db, 'users', A), { theme: 'dark', friendRequestTimesMs: [] }));
    await assertFails(setDoc(doc(db, 'users', A), { friendRequestTimesMs: [] }, { merge: true }));
  });
});

describe('users/{uid}/sentFriendRequests/{key} (the sender outbox)', () => {
  const KEY = 'a'.repeat(64);

  it('lets only the approved owner read and list their own rows', async () => {
    await assertSucceeds(getDoc(doc(as(A), 'users', A, 'sentFriendRequests', KEY)));
    await assertSucceeds(getDocs(collection(as(A), 'users', A, 'sentFriendRequests')));
  });

  it('refuses everyone else, including the recipient, a stranger and a signed-out visitor', async () => {
    for (const uid of [B, STRANGER, USERS.owner, USERS.admin]) {
      await assertFails(getDoc(doc(as(uid), 'users', A, 'sentFriendRequests', KEY)));
      await assertFails(getDocs(collection(as(uid), 'users', A, 'sentFriendRequests')));
    }
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'users', A, 'sentFriendRequests', KEY)));
  });

  it('refuses an owner who is not approved', async () => {
    await assertFails(
      getDoc(doc(as(A, { acct: 'pending' }), 'users', A, 'sentFriendRequests', KEY)),
    );
    await assertFails(
      getDoc(doc(as(A, { acct: 'blocked' }), 'users', A, 'sentFriendRequests', KEY)),
    );
  });

  it('refuses every client write, including the owner', async () => {
    for (const uid of [A, B, STRANGER]) {
      const db = as(uid);
      await assertFails(
        setDoc(doc(db, 'users', A, 'sentFriendRequests', 'b'.repeat(64)), outboxRow),
      );
      await assertFails(
        updateDoc(doc(db, 'users', A, 'sentFriendRequests', KEY), { toEmail: 'x' }),
      );
      await assertFails(deleteDoc(doc(db, 'users', A, 'sentFriendRequests', KEY)));
    }
  });
});

describe('friendRequestJobs/{id} (server-only work queue)', () => {
  it('can be neither read nor written from a client', async () => {
    for (const uid of [A, B, STRANGER, USERS.owner, USERS.admin]) {
      const db = as(uid);
      await assertFails(getDoc(doc(db, 'friendRequestJobs', 'job1')));
      await assertFails(getDocs(collection(db, 'friendRequestJobs')));
      await assertFails(
        setDoc(doc(db, 'friendRequestJobs', 'mine'), { fromUid: uid, email: 'x@example.com' }),
      );
      await assertFails(deleteDoc(doc(db, 'friendRequestJobs', 'job1')));
    }
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(anon, 'friendRequestJobs', 'job1')));
  });
});
