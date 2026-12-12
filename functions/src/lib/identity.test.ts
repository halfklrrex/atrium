import { avatarUrl, updateMyIdentityRequestSchema, type IdentityOverride } from '@atrium/shared';
import type { HttpsError } from 'firebase-functions/v2/https';
import { describe, expect, it } from 'vitest';
import {
  IDENTITY_WINDOW_MS,
  decodeAvatar,
  isValidAvatar,
  readWebpSize,
  updateIdentity,
  type AuthProfile,
  type IdentityCaller,
  type IdentityStore,
} from './identity';
import { extendedWebp, losslessWebp, lossyWebp, toBase64 } from './identity-webp-fixtures';
import type { Actor } from './membership';

const NOW = Date.UTC(2026, 11, 9, 12, 0, 0);
const AI_UID = 'uid-ai';

describe('readWebpSize', () => {
  it('reads lossy, lossless and extended headers', () => {
    expect(readWebpSize(lossyWebp(256, 256))).toEqual({ width: 256, height: 256 });
    expect(readWebpSize(losslessWebp(256, 128))).toEqual({ width: 256, height: 128 });
    expect(readWebpSize(extendedWebp(300, 200))).toEqual({ width: 300, height: 200 });
  });
  it('refuses animated files, other formats and truncated or inconsistent data', () => {
    expect(readWebpSize(extendedWebp(256, 256, true))).toBeNull();
    const png = new Uint8Array(64);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(readWebpSize(png)).toBeNull();
    expect(readWebpSize(new Uint8Array(10))).toBeNull();
    const ok = lossyWebp(256, 256);
    expect(readWebpSize(ok.slice(0, ok.length - 4))).toBeNull(); // RIFF size no longer matches
    const badCode = Uint8Array.from(ok);
    badCode[23] = 0;
    expect(readWebpSize(badCode)).toBeNull();
    const jpeg = Uint8Array.from(ok);
    jpeg.set([0x57, 0x45, 0x42, 0x51], 8); // "WEBQ"
    expect(readWebpSize(jpeg)).toBeNull();
  });
});

describe('isValidAvatar and decodeAvatar', () => {
  it('accepts a 256 x 256 WebP up to 64 KB', () => {
    expect(isValidAvatar(lossyWebp(256, 256))).toBe(true);
    expect(isValidAvatar(lossyWebp(256, 256, 64 * 1024 - 30))).toBe(true);
    expect(isValidAvatar(lossyWebp(256, 256, 64 * 1024))).toBe(false);
    expect(decodeAvatar(toBase64(lossyWebp(256, 256)))).toEqual(lossyWebp(256, 256));
  });
  it('refuses the wrong size, the wrong type and an oversized file with a reason', () => {
    const reason = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return (e as HttpsError).details as { reason: string };
      }
      return null;
    };
    expect(reason(() => decodeAvatar(toBase64(lossyWebp(255, 256))))).toEqual({
      reason: 'picture-wrong-size',
    });
    expect(reason(() => decodeAvatar(toBase64(lossyWebp(256, 512))))).toEqual({
      reason: 'picture-wrong-size',
    });
    expect(reason(() => decodeAvatar(toBase64(new Uint8Array(100).fill(7))))).toEqual({
      reason: 'picture-not-webp',
    });
    expect(reason(() => decodeAvatar(toBase64(lossyWebp(256, 256, 70_000))))).toEqual({
      reason: 'picture-too-large',
    });
  });
});

/** In-memory store: one `users` map, the avatar objects, and the member doc copies. */
class FakeStore implements IdentityStore {
  aiUid: string | null = AI_UID;
  auth = new Map<string, AuthProfile>([
    [
      AI_UID,
      { email: 'ai@example.com', emailVerified: true, displayName: 'AI Agent Use', photoURL: null },
    ],
  ]);
  users = new Map<string, IdentityOverride>();
  changeLog = new Map<string, number[]>();
  objects = new Map<string, Uint8Array>();
  failWrite = false;
  failCleanup = false;
  synced: Actor[] = [];
  friendSynced: Actor[] = [];
  failSync = false;
  failFriendSync = false;
  notifSynced: Actor[] = [];
  failNotifSync = false;
  log: string[] = [];

  getAiUid() {
    return Promise.resolve(this.aiUid);
  }
  getAuthProfile(uid: string) {
    return Promise.resolve(this.auth.get(uid) ?? null);
  }
  claimChange(uid: string, nowMs: number, limit: number, windowMs: number) {
    const recent = (this.changeLog.get(uid) ?? []).filter((t) => t > nowMs - windowMs);
    if (recent.length >= limit) return Promise.resolve(false);
    this.changeLog.set(uid, [...recent, nowMs]);
    return Promise.resolve(true);
  }
  getPhotoVersion(uid: string) {
    return Promise.resolve(this.users.get(uid)?.photoVersion ?? null);
  }
  putAvatar(uid: string, version: number, bytes: Uint8Array) {
    this.log.push(`put:${uid}/${version}`);
    this.objects.set(`${uid}/${version}`, bytes);
    return Promise.resolve();
  }
  deleteAvatarVersion(uid: string, version: number) {
    this.log.push(`delete:${uid}/${version}`);
    this.objects.delete(`${uid}/${version}`);
    return Promise.resolve();
  }
  deleteAvatarsExcept(uid: string, keepVersion: number | null) {
    this.log.push(`prune:${uid}:${keepVersion}`);
    if (this.failCleanup) return Promise.reject(new Error('storage down'));
    for (const key of [...this.objects.keys()]) {
      if (key.startsWith(`${uid}/`) && key !== `${uid}/${keepVersion}`) this.objects.delete(key);
    }
    return Promise.resolve();
  }
  writeIdentity(
    uid: string,
    change: { name?: string | null; picture?: { version: number } | 'remove' },
  ) {
    this.log.push(`write:${uid}`);
    if (this.failWrite) return Promise.reject(new Error('firestore down'));
    const cur = this.users.get(uid) ?? { displayNameOverride: null, photoVersion: null };
    const next = { ...cur };
    if (change.name !== undefined) next.displayNameOverride = change.name;
    if (change.picture === 'remove') next.photoVersion = null;
    else if (change.picture) next.photoVersion = change.picture.version;
    this.users.set(uid, next);
    return Promise.resolve(next);
  }
  syncMembers(actor: Actor) {
    this.log.push(`sync:${actor.uid}`);
    if (this.failSync) return Promise.reject(new Error('sync down'));
    this.synced.push(actor);
    return Promise.resolve(1);
  }
  syncFriends(actor: Actor) {
    this.log.push(`friends:${actor.uid}`);
    if (this.failFriendSync) return Promise.reject(new Error('friend sync down'));
    this.friendSynced.push(actor);
    return Promise.resolve(1);
  }
  syncNotifications(actor: Actor) {
    this.log.push(`notifications:${actor.uid}`);
    if (this.failNotifSync) return Promise.reject(new Error('notification sync down'));
    this.notifSynced.push(actor);
    return Promise.resolve(1);
  }
}

const caller = (over: Partial<IdentityCaller> = {}): IdentityCaller => ({
  uid: 'uid-avery',
  email: 'avery@example.com',
  emailVerified: true,
  displayName: 'Avery Google',
  photoURL: 'https://example.com/avery.png',
  claims: {},
  ...over,
});

const req = (input: unknown) => updateMyIdentityRequestSchema.parse(input);
const picture = () => ({ dataBase64: toBase64(lossyWebp(256, 256)) });
const reasonOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return {
      code: (e as HttpsError).code,
      reason: ((e as HttpsError).details as { reason?: string } | undefined)?.reason,
    };
  }
  return null;
};

describe('updateIdentity', () => {
  it('sets a name, stores nothing else and syncs the member docs', async () => {
    const store = new FakeStore();
    const out = await updateIdentity(store, caller(), req({ displayName: '  Avery Q ' }), NOW);
    expect(out).toEqual({
      displayNameOverride: 'Avery Q',
      photoVersion: null,
      photoURL: 'https://example.com/avery.png',
    });
    expect(store.objects.size).toBe(0);
    expect(store.synced[0]?.identity?.displayNameOverride).toBe('Avery Q');
    expect(store.synced[0]?.displayName).toBe('Avery Google');
  });

  it('stores the picture before moving the version and returns the versioned URL', async () => {
    const store = new FakeStore();
    const out = await updateIdentity(store, caller(), req({ picture: picture() }), NOW);
    expect(store.log.slice(0, 2)).toEqual([`put:uid-avery/${NOW}`, 'write:uid-avery']);
    expect(out.photoVersion).toBe(NOW);
    expect(out.photoURL).toBe(avatarUrl('uid-avery', NOW));
    expect([...store.objects.keys()]).toEqual([`uid-avery/${NOW}`]);
  });

  it('a later picture gets a higher version than the earlier one, even after a removal', async () => {
    const store = new FakeStore();
    const first = await updateIdentity(store, caller(), req({ picture: picture() }), NOW);
    await updateIdentity(store, caller(), req({ picture: null }), NOW + 1);
    const again = await updateIdentity(store, caller(), req({ picture: picture() }), NOW + 2);
    expect(again.photoVersion).toBeGreaterThan(first.photoVersion ?? 0);
  });

  it('a new picture is a new object: the old one is deleted only after the version moved', async () => {
    const store = new FakeStore();
    await updateIdentity(store, caller(), req({ picture: picture() }), NOW);
    store.log.length = 0;
    const out = await updateIdentity(store, caller(), req({ picture: picture() }), NOW + 5);
    expect(out.photoVersion).toBe(NOW + 5);
    expect(store.log).toEqual([
      `put:uid-avery/${NOW + 5}`,
      'write:uid-avery',
      `prune:uid-avery:${NOW + 5}`,
      'sync:uid-avery',
      'friends:uid-avery',
      'notifications:uid-avery',
    ]);
    expect([...store.objects.keys()]).toEqual([`uid-avery/${NOW + 5}`]);
  });

  it('deletes the object it just wrote when the Firestore write fails, and rethrows', async () => {
    const store = new FakeStore();
    await updateIdentity(store, caller(), req({ picture: picture() }), NOW);
    store.failWrite = true;
    await expect(
      updateIdentity(store, caller(), req({ picture: picture() }), NOW + 9),
    ).rejects.toThrow('firestore down');
    // The earlier picture stays; nothing from the failed attempt is left.
    expect([...store.objects.keys()]).toEqual([`uid-avery/${NOW}`]);
    expect(store.users.get('uid-avery')?.photoVersion).toBe(NOW);
  });

  it('succeeds when deleting older objects fails (a leftover is never linked to)', async () => {
    const store = new FakeStore();
    store.failCleanup = true;
    const out = await updateIdentity(store, caller(), req({ picture: picture() }), NOW);
    expect(out.photoVersion).toBe(NOW);
    const removed = await updateIdentity(store, caller(), req({ picture: null }), NOW + 1);
    expect(removed.photoVersion).toBeNull();
  });

  it('null name and null picture go back to Google and delete the object', async () => {
    const store = new FakeStore();
    await updateIdentity(store, caller(), req({ displayName: 'Avery Q', picture: picture() }), NOW);
    const out = await updateIdentity(
      store,
      caller(),
      req({ displayName: null, picture: null }),
      NOW + 5,
    );
    expect(out).toEqual({
      displayNameOverride: null,
      photoVersion: null,
      photoURL: 'https://example.com/avery.png',
    });
    expect(store.objects.size).toBe(0);
  });

  it('refuses a bad picture before it counts against the limit or writes anything', async () => {
    const store = new FakeStore();
    const bad = { dataBase64: toBase64(lossyWebp(100, 100)) };
    expect(await reasonOf(updateIdentity(store, caller(), req({ picture: bad }), NOW))).toEqual({
      code: 'invalid-argument',
      reason: 'picture-wrong-size',
    });
    expect(store.changeLog.size).toBe(0);
    expect(store.log).toEqual([]);
  });

  it('allows 10 changes an hour and refuses the 11th, then allows again after the hour', async () => {
    const store = new FakeStore();
    for (let i = 0; i < 10; i += 1) {
      await updateIdentity(store, caller(), req({ displayName: `Name ${i}` }), NOW + i);
    }
    expect(
      await reasonOf(updateIdentity(store, caller(), req({ displayName: 'Eleven' }), NOW + 20)),
    ).toEqual({ code: 'resource-exhausted', reason: 'identity-rate-limited' });
    expect(store.users.get('uid-avery')?.displayNameOverride).toBe('Name 9');
    await updateIdentity(
      store,
      caller(),
      req({ displayName: 'Later' }),
      NOW + IDENTITY_WINDOW_MS + 10,
    );
    expect(store.users.get('uid-avery')?.displayNameOverride).toBe('Later');
  });

  it('the limit is per person', async () => {
    const store = new FakeStore();
    for (let i = 0; i < 10; i += 1) {
      await updateIdentity(store, caller(), req({ displayName: `N${i}` }), NOW);
    }
    await updateIdentity(store, caller({ uid: 'uid-blake' }), req({ displayName: 'Blake' }), NOW);
    expect(store.users.get('uid-blake')?.displayNameOverride).toBe('Blake');
  });

  it('still succeeds when the member doc sync fails (the next sign-in repairs it)', async () => {
    const store = new FakeStore();
    store.failSync = true;
    const out = await updateIdentity(store, caller(), req({ displayName: 'Avery Q' }), NOW);
    expect(out.displayNameOverride).toBe('Avery Q');
  });

  it('refreshes the friend docs with the new name, and survives that failing', async () => {
    const store = new FakeStore();
    await updateIdentity(store, caller(), req({ displayName: 'Avery Q' }), NOW);
    expect(store.friendSynced[0]?.identity?.displayNameOverride).toBe('Avery Q');
    const failing = new FakeStore();
    failing.failFriendSync = true;
    const out = await updateIdentity(failing, caller(), req({ displayName: 'Avery Q' }), NOW);
    expect(out.displayNameOverride).toBe('Avery Q');
  });
});

describe('updateIdentity notification sync', () => {
  it('refreshes notification actor copies after the friend step, and survives that failing', async () => {
    const store = new FakeStore();
    await updateIdentity(store, caller(), req({ displayName: 'Avery Q' }), NOW);
    expect(store.notifSynced[0]?.identity?.displayNameOverride).toBe('Avery Q');
    expect(store.log.indexOf('notifications:uid-avery')).toBeGreaterThan(
      store.log.indexOf('friends:uid-avery'),
    );
    const failing = new FakeStore();
    failing.failNotifSync = true;
    const out = await updateIdentity(failing, caller(), req({ displayName: 'Avery Q' }), NOW);
    expect(out.displayNameOverride).toBe('Avery Q');
  });
});

describe('updateIdentity with targetUid', () => {
  const admin = caller({ uid: 'uid-admin', claims: { admin: true } });

  it('lets a Site Admin change the AI account and syncs the AI member docs', async () => {
    const store = new FakeStore();
    const out = await updateIdentity(
      store,
      admin,
      req({ targetUid: AI_UID, displayName: 'Ada' }),
      NOW,
    );
    expect(out.displayNameOverride).toBe('Ada');
    expect(store.users.get(AI_UID)?.displayNameOverride).toBe('Ada');
    expect(store.users.has('uid-admin')).toBe(false);
    expect(store.synced[0]?.uid).toBe(AI_UID);
    expect(store.synced[0]?.email).toBe('ai@example.com');
    // The limit counts against the admin, not the AI account.
    expect(store.changeLog.has('uid-admin')).toBe(true);
    expect(store.changeLog.has(AI_UID)).toBe(false);
  });

  it('refuses a non-admin, a non-AI target and a missing AI account', async () => {
    const store = new FakeStore();
    expect(
      await reasonOf(
        updateIdentity(store, caller(), req({ targetUid: AI_UID, displayName: 'Ada' }), NOW),
      ),
    ).toEqual({ code: 'permission-denied', reason: undefined });
    expect(
      await reasonOf(
        updateIdentity(store, admin, req({ targetUid: 'uid-blake', displayName: 'X' }), NOW),
      ),
    ).toEqual({ code: 'permission-denied', reason: 'not-ai-account' });
    store.aiUid = null;
    expect(
      await reasonOf(
        updateIdentity(store, admin, req({ targetUid: AI_UID, displayName: 'X' }), NOW),
      ),
    ).toEqual({ code: 'permission-denied', reason: 'not-ai-account' });
    expect(store.users.size).toBe(0);
  });

  it('a Site Admin naming themselves is just a normal self change', async () => {
    const store = new FakeStore();
    await updateIdentity(store, admin, req({ targetUid: 'uid-admin', displayName: 'Casey' }), NOW);
    expect(store.users.get('uid-admin')?.displayNameOverride).toBe('Casey');
  });
});
