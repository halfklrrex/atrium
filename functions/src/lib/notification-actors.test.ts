import { describe, expect, it } from 'vitest';
import type { Actor } from './membership';
import {
  NOTIFICATION_SYNC_CAP,
  NOTIFICATION_SYNC_PAGE,
  syncNotificationActors,
  type NotificationActorDoc,
  type NotificationActorStore,
} from './notification-actors';

const actor = (over: Partial<Actor> = {}): Actor => ({
  uid: 'uid-avery',
  email: 'avery@example.com',
  emailVerified: true,
  displayName: 'Avery Google',
  photoURL: 'https://example.com/avery.png',
  identity: { displayNameOverride: 'Avery Q', photoVersion: null },
  ...over,
});

interface Row extends NotificationActorDoc {
  actorId: string;
  readAt: number | null;
}

/** In-memory collection group: rows in a stable order, offset cursors, batch size checks. */
class FakeStore implements NotificationActorStore {
  rows: Row[] = [];
  batches: number[] = [];
  pages = 0;
  add(n: number, actorId = 'uid-avery', name = 'Old Name', photo: string | null = null) {
    for (let i = 0; i < n; i++) {
      this.rows.push({
        path: `users/r${this.rows.length}/notifications/n${this.rows.length}`,
        actorId,
        actorName: name,
        actorPhotoURL: photo,
        readAt: 7,
      });
    }
  }
  listPage(actorId: string, cursor: unknown, limit: number) {
    this.pages += 1;
    const mine = this.rows.filter((r) => r.actorId === actorId);
    const start = typeof cursor === 'number' ? cursor : 0;
    const docs = mine.slice(start, start + limit);
    return Promise.resolve({ docs, cursor: start + docs.length });
  }
  updateActors(paths: string[], actorName: string, actorPhotoURL: string | null) {
    expect(paths.length).toBeLessThanOrEqual(NOTIFICATION_SYNC_PAGE);
    this.batches.push(paths.length);
    for (const row of this.rows) {
      if (paths.includes(row.path)) {
        row.actorName = actorName;
        row.actorPhotoURL = actorPhotoURL;
      }
    }
    return Promise.resolve();
  }
}

describe('syncNotificationActors', () => {
  it('updates only the actor copies of the actor, never another actor or readAt', async () => {
    const store = new FakeStore();
    store.add(3);
    store.add(2, 'uid-other', 'Other');
    const n = await syncNotificationActors(store, actor());
    expect(n).toBe(3);
    expect(store.rows.filter((r) => r.actorId === 'uid-avery').map((r) => r.actorName)).toEqual([
      'Avery Q',
      'Avery Q',
      'Avery Q',
    ]);
    expect(store.rows.filter((r) => r.actorId === 'uid-other').map((r) => r.actorName)).toEqual([
      'Other',
      'Other',
    ]);
    expect(store.rows.every((r) => r.readAt === 7)).toBe(true);
    expect(store.rows[0]?.actorPhotoURL).toBe('https://example.com/avery.png');
  });

  it('skips docs that already match and is a no-op the second time', async () => {
    const store = new FakeStore();
    store.add(2, 'uid-avery', 'Avery Q', 'https://example.com/avery.png');
    store.add(1);
    expect(await syncNotificationActors(store, actor())).toBe(1);
    expect(await syncNotificationActors(store, actor())).toBe(0);
  });

  it('counts without writing on a dry run', async () => {
    const store = new FakeStore();
    store.add(4);
    expect(await syncNotificationActors(store, actor(), { dryRun: true })).toBe(4);
    expect(store.batches).toEqual([]);
  });

  it('pages in 400s and batches at most 400 writes', async () => {
    const store = new FakeStore();
    store.add(1000);
    expect(await syncNotificationActors(store, actor())).toBe(1000);
    expect(store.batches).toEqual([400, 400, 200]);
  });

  it('stops at the cap', async () => {
    const store = new FakeStore();
    store.add(NOTIFICATION_SYNC_CAP + 100);
    expect(await syncNotificationActors(store, actor())).toBe(NOTIFICATION_SYNC_CAP);
    expect(store.rows.filter((r) => r.actorName === 'Old Name')).toHaveLength(100);
  });

  it('leaves docs alone when the effective name is empty', async () => {
    const store = new FakeStore();
    store.add(1);
    const blank = actor({ identity: null, displayName: '', email: null });
    expect(await syncNotificationActors(store, blank)).toBe(0);
  });
});
