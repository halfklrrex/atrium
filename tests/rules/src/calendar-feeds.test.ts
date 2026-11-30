import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Timestamp,
  collection,
  collectionGroup,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { USERS, createTestEnv, seedFixture } from './helpers';

/**
 * CAL-1 calendar feeds: `users/{uid}/calendarFeeds/{feedId}` is readable by its approved owner and
 * written by nobody; `calendarFeedIndex/{hash}` is denied to every client (Functions only).
 */

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await createTestEnv();
});

afterAll(async () => {
  await env.cleanup();
});

const ME = USERS.member;
const TOKEN = 'feed1';
const HASH = 'a'.repeat(64);
const seedTs = Timestamp.fromMillis(1_700_000_000_000);

const feedData = (overrides: Record<string, unknown> = {}) => ({
  name: 'My work',
  kind: 'my_work',
  boardId: null,
  workspaceId: null,
  columnIds: null,
  includeDone: false,
  prefix: 'Ab3-_x',
  createdAt: seedTs,
  updatedAt: seedTs,
  lastFetchedAt: null,
  pausedAt: null,
  ...overrides,
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedFixture(env);
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'users', ME, 'calendarFeeds', TOKEN), feedData());
    await setDoc(doc(db, 'calendarFeedIndex', HASH), { uid: ME, feedId: TOKEN, createdAt: seedTs });
  });
});

const as = (uid: string, claims: Record<string, unknown> = {}) =>
  env.authenticatedContext(uid, claims).firestore();
const anon = () => env.unauthenticatedContext().firestore();
type Db = ReturnType<typeof anon>;
const feedRef = (db: Db, owner: string = ME, id = TOKEN) =>
  doc(db, 'users', owner, 'calendarFeeds', id);

describe('users/{uid}/calendarFeeds: the owner', () => {
  it('reads and lists their own feeds', async () => {
    await assertSucceeds(getDoc(feedRef(as(ME))));
    await assertSucceeds(getDocs(collection(as(ME), 'users', ME, 'calendarFeeds')));
  });

  it('cannot create, update or delete a feed', async () => {
    await assertFails(setDoc(feedRef(as(ME), ME, 'feed2'), feedData()));
    await assertFails(updateDoc(feedRef(as(ME)), { pausedAt: seedTs }));
    await assertFails(updateDoc(feedRef(as(ME)), { includeDone: true }));
    await assertFails(deleteDoc(feedRef(as(ME))));
    await assertSucceeds(getDoc(feedRef(as(ME))));
  });
});

describe('users/{uid}/calendarFeeds: nobody else', () => {
  const callers: Array<[string, () => Db]> = [
    ['another approved user', () => as(USERS.owner)],
    ['a workspace admin', () => as(USERS.admin)],
    ['a site admin', () => as(USERS.outsider, { admin: true })],
    ['a blocked account', () => as(ME, { acct: 'blocked' })],
    ['a pending account', () => as(ME, { acct: 'pending' })],
    ['a signed-in account without a status', () => as(ME, { acct: undefined })],
    ['a signed-out caller', () => anon()],
  ];

  for (const [label, db] of callers) {
    it(`refuses ${label}: get, list, create, update, delete`, async () => {
      await assertFails(getDoc(feedRef(db())));
      await assertFails(getDocs(collection(db(), 'users', ME, 'calendarFeeds')));
      await assertFails(setDoc(feedRef(db(), ME, 'feed2'), feedData()));
      await assertFails(updateDoc(feedRef(db()), { pausedAt: seedTs }));
      await assertFails(deleteDoc(feedRef(db())));
    });
  }

  it('refuses a collection-group query, for the owner too', async () => {
    await assertFails(getDocs(collectionGroup(as(ME), 'calendarFeeds')));
    await assertFails(
      getDocs(collectionGroup(as(USERS.outsider, { admin: true }), 'calendarFeeds')),
    );
    await assertFails(getDocs(collectionGroup(anon(), 'calendarFeeds')));
  });
});

describe('calendarFeedIndex is Functions-only', () => {
  const callers: Array<[string, () => Db]> = [
    ['the person the feed belongs to', () => as(ME)],
    ['another approved user', () => as(USERS.owner)],
    ['a site admin', () => as(USERS.outsider, { admin: true })],
    ['a signed-out caller', () => anon()],
  ];

  for (const [label, db] of callers) {
    it(`refuses ${label}: get, list, create, update, delete`, async () => {
      const ref = doc(db(), 'calendarFeedIndex', HASH);
      await assertFails(getDoc(ref));
      await assertFails(getDocs(collection(db(), 'calendarFeedIndex')));
      await assertFails(setDoc(doc(db(), 'calendarFeedIndex', 'b'.repeat(64)), { uid: ME }));
      await assertFails(updateDoc(ref, { uid: USERS.owner }));
      await assertFails(deleteDoc(ref));
    });
  }
});
