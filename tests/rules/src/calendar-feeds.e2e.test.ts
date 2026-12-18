import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createService } from '@atrium/mcp-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as AdminModule from '../../../functions/src/lib/admin';
import type * as AdminClientModule from '../../../functions/src/mcp/admin-client';
import type * as AppModule from '../../../functions/src/api/app';
import type * as AuditModule from '../../../functions/src/api/audit';
import type * as CalendarRouteModule from '../../../functions/src/api/calendar';
import type * as CalendarStoreModule from '../../../functions/src/calendar/admin-store';
import type * as IdempotencyModule from '../../../functions/src/api/idempotency';
import type * as LimitsModule from '../../../functions/src/api/limits';
import type * as ManageModule from '../../../functions/src/calendar/manage';
import type * as McpLimitsModule from '../../../functions/src/mcp/limits';
import type * as PauseModule from '../../../functions/src/calendar/pause';

/**
 * End to end against the Firestore emulator (CAL-1): the real `manageCalendarFeed` logic and the real
 * `GET /api/calendar/{feedId}.{secret}.ics` route over the Admin SDK store, counters and audit store.
 * Creates a My work feed and a board feed, fetches them as the owner, resets one (the old URL answers
 * 404), pauses an idle feed through the daily pause step, resumes it, and deletes it. Runs through
 * `pnpm test:rules`.
 */

let admin: typeof AdminModule;
let adminClient: typeof AdminClientModule;
let app: typeof AppModule;
let audit: typeof AuditModule;
let calendarRoute: typeof CalendarRouteModule;
let calendarStore: typeof CalendarStoreModule;
let idempotency: typeof IdempotencyModule;
let limits: typeof LimitsModule;
let manage: typeof ManageModule;
let mcpLimits: typeof McpLimitsModule;
let pause: typeof PauseModule;
let server: Server | undefined;

beforeAll(async () => {
  process.env.GCLOUD_PROJECT = 'demo-atrium-rules';
  admin = await import('../../../functions/src/lib/admin');
  adminClient = await import('../../../functions/src/mcp/admin-client');
  app = await import('../../../functions/src/api/app');
  audit = await import('../../../functions/src/api/audit');
  calendarRoute = await import('../../../functions/src/api/calendar');
  calendarStore = await import('../../../functions/src/calendar/admin-store');
  idempotency = await import('../../../functions/src/api/idempotency');
  limits = await import('../../../functions/src/api/limits');
  manage = await import('../../../functions/src/calendar/manage');
  mcpLimits = await import('../../../functions/src/mcp/limits');
  pause = await import('../../../functions/src/calendar/pause');
});

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
});

describe('calendar feeds against the emulator', () => {
  it('serves My work and a board, resets, pauses idle feeds, resumes and deletes', async () => {
    const firestore = admin.db();
    const suffix = randomUUID().slice(0, 8);
    const uid = `cal-${suffix}`;
    const workspaceId = `calws-${suffix}`;
    const boardId = `calb-${suffix}`;
    const person = { personsAndTeams: [{ id: uid, kind: 'person' }] };

    await firestore
      .doc(`users/${uid}`)
      .set({ accountStatus: 'approved', displayName: 'Avery Quinn', timezone: 'Europe/Paris' });
    await firestore.doc(`workspaces/${workspaceId}`).set({
      name: 'Home',
      ownerId: uid,
      roles: { [uid]: 'owner' },
      memberIds: [uid],
    });
    await firestore.doc(`workspaces/${workspaceId}/members/${uid}`).set({
      displayName: 'Avery Quinn',
    });
    await firestore.doc(`boards/${boardId}`).set({
      workspaceId,
      state: 'active',
      kind: 'main',
      access: {},
      accessUids: [],
      position: 'a0',
      folderId: null,
      name: 'Chores',
      description: '',
      columns: [
        { id: 'who', type: 'people', title: 'Owner', position: 'a0', settings: {} },
        { id: 'due', type: 'date', title: 'Due', position: 'a1', settings: {} },
        { id: 'note', type: 'text', title: 'Note', position: 'a2', settings: {} },
      ],
      subitemColumns: [],
      groups: [{ id: 'g1', title: 'Todo', color: '#579bfc', position: 'a0' }],
    });
    await firestore.doc(`boards/${boardId}/items/i1`).set({
      name: 'Dishes',
      groupId: 'g1',
      position: 'a0',
      parentItemId: null,
      state: 'active',
      values: { who: person, due: { date: '2026-12-05', time: '09:00:00' } },
      assigneeUids: [uid],
      assigneeTeamIds: [],
      nameTokens: [],
    });

    const store = calendarStore.adminCalendarFeedStore(firestore);
    const auditStore = audit.adminApiAuditStore(firestore);
    const deps = { store, audit: auditStore, now: Date.now, enabled: () => true };
    const calendar = calendarRoute.createCalendarRouter({
      isEnabled: () => true,
      store,
      createService: (actorUid) =>
        createService({
          client: adminClient.createAdminClient(firestore),
          actor: { uid: actorUid },
          hideEmails: true,
        }),
      limiter: calendarRoute.newCalendarLimiter(),
      ipMisses: calendarRoute.newCalendarMissLimiter(),
      usage: limits.adminCalendarUsageStore(firestore),
      audit: auditStore,
      now: Date.now,
    });
    const api = app.createApiApp({
      isEnabled: () => true,
      isBoardArchived: async () => false,
      verify: async () => {
        throw new Error('not used');
      },
      createService: () => {
        throw new Error('not used');
      },
      usage: limits.adminApiUsageStore(firestore),
      limiter: new mcpLimits.MinuteLimiter(120),
      ipFailures: new mcpLimits.MinuteLimiter(300, Date.now, limits.API_FAILED_AUTH_WINDOW_MS),
      audit: auditStore,
      idempotency: idempotency.adminIdempotencyStore(firestore),
      calendar,
      now: Date.now,
    });
    server = createServer(api);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = async (url: string) => {
      const res = await fetch(`${origin}${new URL(url).pathname}`);
      return { res, status: res.status, text: await res.text() };
    };

    // My work: stored without the secret, one index row keyed by the hash.
    const mine = await manage.manageCalendarFeed(deps, uid, {
      action: 'create',
      name: 'My work',
      kind: 'my_work',
      includeDone: false,
    });
    const secret = mine.url!.split('.').slice(-2)[0]!;
    const stored = (await firestore.doc(`users/${uid}/calendarFeeds/${mine.feedId}`).get()).data();
    expect(stored).toMatchObject({ name: 'My work', kind: 'my_work', prefix: secret.slice(0, 6) });
    expect(JSON.stringify(stored)).not.toContain(secret);
    const index = await firestore
      .collection('calendarFeedIndex')
      .where('uid', '==', uid)
      .where('feedId', '==', mine.feedId)
      .get();
    expect(index.size).toBe(1);
    expect(index.docs[0]!.id).toBe(manage.hashCalendarFeedToken(`${mine.feedId}.${secret}`));
    expect(JSON.stringify(index.docs[0]!.data())).not.toContain(secret);

    const fetched = await get(mine.url!);
    expect(fetched.status).toBe(200);
    expect(fetched.res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(fetched.res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(fetched.text).toContain('SUMMARY:Dishes · Chores\r\n');
    expect(fetched.text).toContain('DTSTART:20261205T080000Z\r\n');
    const usage = (await firestore.doc(`apiUsage/cal_${mine.feedId}`).get()).data();
    expect(usage).toMatchObject({ calls: expect.any(Number) });

    // A board feed with one chosen column.
    const boardFeed = await manage.manageCalendarFeed(deps, uid, {
      action: 'create',
      name: 'Chores',
      kind: 'board',
      boardId,
      columnIds: ['due'],
      includeDone: false,
    });
    const boardFetch = await get(boardFeed.url!);
    expect(boardFetch.status).toBe(200);
    expect(boardFetch.text).toContain('SUMMARY:Dishes\r\n');

    // Reset: the old URL is a 404, the new one works, still one index row.
    const reset = await manage.manageCalendarFeed(deps, uid, {
      action: 'reset',
      feedId: mine.feedId,
    });
    expect((await get(mine.url!)).status).toBe(404);
    expect((await get(reset.url!)).status).toBe(200);
    expect(
      (await firestore.collection('calendarFeedIndex').where('feedId', '==', mine.feedId).get())
        .size,
    ).toBe(1);

    // The audit log has the feed ids and no token.
    const entries = await firestore
      .collection('system/apiAudit/entries')
      .where('uid', '==', uid)
      .get();
    expect(entries.size).toBeGreaterThanOrEqual(3);
    const logged = JSON.stringify(entries.docs.map((d) => d.data()));
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain(reset.url!.split('.').slice(-2)[0]!);

    // The daily pause: a feed never fetched and created 200 days ago is paused, and answers 404.
    const DAY = 24 * 60 * 60 * 1000;
    // 250 already paused, old, never fetched feeds sort before this one: they must not starve it.
    const stalePaused = {
      name: 'Old',
      kind: 'my_work',
      boardId: null,
      workspaceId: null,
      columnIds: null,
      includeDone: false,
      prefix: 'abcdef',
      createdAt: new Date(Date.now() - 400 * DAY),
      updatedAt: new Date(Date.now() - 400 * DAY),
      lastFetchedAt: null,
      pausedAt: new Date(Date.now() - 100 * DAY),
    };
    const seeding = firestore.batch();
    for (let i = 0; i < 250; i += 1) {
      seeding.set(
        firestore.doc(`users/a-${suffix}/calendarFeeds/p${String(i).padStart(4, '0')}`),
        stalePaused,
      );
    }
    await seeding.commit();
    await firestore
      .doc(`users/${uid}/calendarFeeds/${boardFeed.feedId}`)
      .update({ createdAt: new Date(Date.now() - 200 * DAY), lastFetchedAt: null });
    expect(
      await pause.pauseIdleCalendarFeeds(store, Date.now(), {
        info: () => undefined,
        warn: () => undefined,
      }),
    ).toBeGreaterThanOrEqual(1);
    expect(
      (await firestore.doc(`users/${uid}/calendarFeeds/${boardFeed.feedId}`).get()).get('pausedAt'),
    ).not.toBeNull();
    expect((await get(boardFeed.url!)).status).toBe(404);
    // The recently used feed stays live.
    expect((await get(reset.url!)).status).toBe(200);

    // Resume: it works again.
    await manage.manageCalendarFeed(deps, uid, {
      action: 'update',
      feedId: boardFeed.feedId,
      resume: true,
    });
    expect((await get(boardFeed.url!)).status).toBe(200);

    // A blocked owner: the same 404.
    await firestore.doc(`users/${uid}`).update({ accountStatus: 'blocked' });
    expect((await get(reset.url!)).status).toBe(404);
    await firestore.doc(`users/${uid}`).update({ accountStatus: 'approved' });

    // Delete: gone, and the index rows too.
    expect(
      await manage.manageCalendarFeed(deps, uid, { action: 'delete', feedId: mine.feedId }),
    ).toMatchObject({ deleted: true });
    expect((await get(reset.url!)).status).toBe(404);
    expect(
      (await firestore.collection('calendarFeedIndex').where('feedId', '==', mine.feedId).get())
        .size,
    ).toBe(0);
    expect((await firestore.doc(`users/${uid}/calendarFeeds/${mine.feedId}`).get()).exists).toBe(
      false,
    );
  });
});
