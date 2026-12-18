import { createServer, get as httpGet, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createService } from '@atrium/mcp-core';
import { createFakeClient } from '@atrium/mcp-core/fake-client';
import { CALENDAR_FEED_BASE_URL } from '@atrium/shared';
import { logger } from 'firebase-functions/v2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeCalendarFeedStore } from '../calendar/fake-store';
import { manageCalendarFeed } from '../calendar/manage';
import { MinuteLimiter, type UsageStore, type UsageVerdict } from '../mcp/limits';
import type { ApiAuditEntry } from './audit';
import { createApiApp } from './app';
import { createCalendarRouter } from './calendar';
import { FakeIdempotencyStore } from './idempotency';

/** The calendar feed route (CAL-1): the real service over the fake client, through the Express app. */

const T0 = Date.parse('2026-11-30T10:00:00.000Z');
const ME = 'u-me';
const OTHER = 'u-other';

const col = (id: string, type: string, title: string, position: string, settings = {}) => ({
  id,
  type,
  title,
  position,
  settings,
});

const STATUS = {
  labels: [
    { id: 'w', index: 0, label: 'Working on it', color: '#fdab3d' },
    { id: 'd', index: 1, label: 'Done', color: '#00c875', isDone: true },
  ],
};

const board = (name: string, access: Record<string, string>) => ({
  workspaceId: 'w1',
  state: 'active',
  kind: 'private',
  access,
  accessUids: Object.keys(access),
  position: 'a0',
  folderId: null,
  name,
  description: '',
  columns: [
    col('who', 'people', 'Owner', 'a0'),
    col('due', 'date', 'Due', 'a1'),
    col('span', 'timeline', 'Span', 'a2'),
    col('st', 'status', 'Status', 'a3', STATUS),
    col('note', 'text', 'Note', 'a4'),
  ],
  subitemColumns: [],
  groups: [{ id: 'g1', title: 'Todo', color: '#579bfc', position: 'a0' }],
});

const item = (
  name: string,
  values: Record<string, unknown>,
  more: Record<string, unknown> = {},
) => ({
  name,
  groupId: 'g1',
  position: 'a0',
  parentItemId: null,
  state: 'active',
  values,
  assigneeUids: [ME],
  assigneeTeamIds: [],
  nameTokens: [],
  updatedAt: new Date('2026-11-20T08:00:00Z'),
  ...more,
});
const person = { personsAndTeams: [{ id: ME, kind: 'person' }] };

const seed = () => ({
  'workspaces/w1': {
    name: 'Home',
    ownerId: ME,
    roles: { [ME]: 'owner', [OTHER]: 'member' },
    memberIds: [ME, OTHER],
  },
  'workspaces/w1/members/u-me': { displayName: 'Avery Quinn', email: 'avery@example.com' },
  'workspaces/w1/members/u-other': { displayName: 'Sam Lee', email: 'sam@example.com' },
  'users/u-me': { displayName: 'Avery Quinn', timezone: 'Europe/Paris' },
  'boards/b1': board('Chores', { [ME]: 'owner' }),
  'boards/b1/items/i1': item('Dishes, then; sweep', {
    who: person,
    due: { date: '2026-12-05', time: '09:00:00' },
    st: { index: 0 },
  }),
  'boards/b1/items/i2': item('Garden', {
    who: person,
    span: { from: '2026-12-31', to: '2027-01-01' },
  }),
  'boards/b1/items/i3': item('Already done', {
    who: person,
    due: { date: '2026-12-06' },
    st: { index: 1 },
  }),
  'boards/b1/items/i4': item('No dates', { who: person, note: 'x' }),
  // Someone else's private board, with an item assigned to me: never in my feeds.
  'boards/secret': board('Secret', { [OTHER]: 'owner' }),
  'boards/secret/items/s1': item('Hidden plan', { who: person, due: { date: '2026-12-07' } }),
});

class CountingUsage implements UsageStore {
  seen: string[] = [];
  verdict: UsageVerdict = 'ok';
  async consume(key: string): Promise<UsageVerdict> {
    this.seen.push(key);
    return this.verdict;
  }
}

const servers: Server[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((s) => new Promise((resolve) => s.close(resolve))));
});

async function start(
  options: { on?: boolean; perMinute?: number; fail?: boolean; ipMisses?: number } = {},
) {
  const clock = { now: T0 };
  const store = fakeCalendarFeedStore();
  store.boards.set('b1', {
    board: { workspaceId: 'w1', kind: 'private', access: { [ME]: 'owner' } },
    roles: { [ME]: 'owner', [OTHER]: 'member' },
    state: 'active',
    columns: board('Chores', {}).columns.map((c) => ({ id: c.id, type: c.type })),
  });
  store.workspaces.set('w1', { [ME]: 'owner', [OTHER]: 'member' });
  store.accounts.set(ME, 'approved');
  const client = createFakeClient(seed());
  const audit: ApiAuditEntry[] = [];
  const usage = new CountingUsage();
  const flags = { on: options.on ?? true };
  const calendar = createCalendarRouter({
    isEnabled: () => flags.on,
    store,
    createService: (uid) => {
      const service = createService({
        client,
        actor: { uid },
        hideEmails: true,
        now: () => new Date(clock.now),
      });
      if (!options.fail) return service;
      return new Proxy(service, {
        get(target, key, receiver) {
          if (key !== 'myWork' && key !== 'calendarFeedBoard') {
            return Reflect.get(target, key, receiver) as unknown;
          }
          return async () => {
            throw new Error('boom with secret detail');
          };
        },
      });
    },
    limiter: new MinuteLimiter(options.perMinute ?? 60, () => clock.now),
    ipMisses: new MinuteLimiter(options.ipMisses ?? 30, () => clock.now),
    usage,
    audit: { append: async (entry) => void audit.push(entry) },
    now: () => clock.now,
  });
  const app = createApiApp({
    isEnabled: () => true,
    isBoardArchived: async () => false,
    verify: async () => {
      throw new Error('the calendar route must not reach bearer auth');
    },
    createService: () => {
      throw new Error('the calendar route must not reach the API service');
    },
    usage: new CountingUsage(),
    limiter: new MinuteLimiter(120, () => clock.now),
    ipFailures: new MinuteLimiter(300, () => clock.now, 60 * 60_000),
    audit: { append: async () => undefined },
    idempotency: new FakeIdempotencyStore(),
    calendar,
    now: () => clock.now,
  });
  const server = createServer(app);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const deps = {
    store,
    audit: { append: async () => undefined },
    now: () => clock.now,
    enabled: () => true,
  };
  const create = async (input: Record<string, unknown> = {}) => {
    const r = await manageCalendarFeed(deps, ME, {
      action: 'create',
      name: 'Mine',
      kind: 'my_work',
      includeDone: false,
      ...input,
    } as never);
    return { feedId: r.feedId, url: r.url!, file: r.url!.slice(CALENDAR_FEED_BASE_URL.length) };
  };
  const get = async (file: string, headers: Record<string, string> = {}, method = 'GET') => {
    const res = await fetch(`${origin}/api/calendar/${file}`, { method, headers });
    const text = await res.text();
    return { res, status: res.status, text };
  };
  return { clock, store, client, audit, usage, flags, create, get, origin };
}

const summaries = (ics: string): string[] =>
  [...ics.matchAll(/^SUMMARY:(.*)$/gm)].map((m) => m[1]!.replace(/\r$/, ''));

describe('GET /api/calendar/:file: a good fetch', () => {
  it('serves My work as text/calendar, privately cached, dated in the owner zone', async () => {
    const h = await start();
    const { file } = await h.create();
    const r = await h.get(file);
    expect(r.status).toBe(200);
    expect(r.res.headers.get('content-type')).toBe('text/calendar; charset=utf-8');
    expect(r.res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(r.res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.text.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(r.text.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(r.text.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(summaries(r.text).sort()).toEqual([
      'Dishes\\, then\\; sweep · Chores',
      'Garden · Chores',
    ]);
    // 09:00 in Paris on 2026-12-05 is 08:00 UTC.
    expect(r.text).toContain('DTSTART:20261205T080000Z\r\n');
    expect(r.text).toContain('DTSTART;VALUE=DATE:20261231\r\n');
    expect(r.text).toContain('DTEND;VALUE=DATE:20270102\r\n');
    expect(r.text).toContain('DESCRIPTION:Group: Todo\\nStatus: Working on it\r\n');
    expect(r.text).not.toContain('Hidden plan');
    expect(r.text).not.toContain('Already done');
  });

  it('includes done items when the feed asks for them', async () => {
    const h = await start();
    const { file } = await h.create({ includeDone: true });
    expect(summaries((await h.get(file)).text)).toContain('Already done · Chores');
  });

  it('serves a board feed with the chosen columns and no board name in the title', async () => {
    const h = await start();
    const { file } = await h.create({ kind: 'board', boardId: 'b1', columnIds: ['span'] });
    const r = await h.get(file);
    expect(r.status).toBe(200);
    expect(summaries(r.text)).toEqual(['Garden']);
    const all = await h.create({ kind: 'board', boardId: 'b1' });
    expect(summaries((await h.get(all.file)).text).sort()).toEqual([
      'Dishes\\, then\\; sweep',
      'Garden',
    ]);
  });

  it('answers 304 to a matching If-None-Match and counts the request', async () => {
    const h = await start();
    const { file } = await h.create();
    const first = await h.get(file);
    const etag = first.res.headers.get('etag');
    expect(etag).toBeTruthy();
    // `fetch` adds `Cache-Control: no-cache` next to If-None-Match, which defeats the check: use http.
    const status = await new Promise<number>((resolve, reject) => {
      httpGet(
        `${h.origin}/api/calendar/${file}`,
        { headers: { 'If-None-Match': etag! } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      ).on('error', reject);
    });
    expect(status).toBe(304);
    expect(h.usage.seen).toHaveLength(2);
  });

  it('records lastFetchedAt at most once an hour', async () => {
    const h = await start();
    const { file, feedId } = await h.create();
    await h.get(file);
    await vi.waitFor(() => expect(h.store.feeds.get(`${ME}/${feedId}`)?.lastFetchedAt).toBe(T0));
    h.clock.now = T0 + 30 * 60_000;
    await h.get(file);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.store.feeds.get(`${ME}/${feedId}`)?.lastFetchedAt).toBe(T0);
    h.clock.now = T0 + 61 * 60_000;
    await h.get(file);
    await vi.waitFor(() =>
      expect(h.store.feeds.get(`${ME}/${feedId}`)?.lastFetchedAt).toBe(T0 + 61 * 60_000),
    );
  });

  it('answers HEAD like GET without a body', async () => {
    const h = await start();
    const { file } = await h.create();
    const r = await h.get(file, {}, 'HEAD');
    expect(r.status).toBe(200);
    expect(r.text).toBe('');
  });
});

describe('GET /api/calendar/:file: every refusal is the same 404', () => {
  const NOT_FOUND = { error: { code: 'not_found', message: 'Not found.' } };

  it('answers an unknown, malformed, reset, deleted, paused, blocked and pending feed alike', async () => {
    const h = await start();
    const good = await h.create();
    const [feedId, secret] = good.file.replace(/\.ics$/, '').split('.') as [string, string];
    const reset = await h.create();
    const resetNew = await manageCalendarFeed(
      {
        store: h.store,
        audit: { append: async () => undefined },
        now: () => T0,
        enabled: () => true,
      },
      ME,
      { action: 'reset', feedId: reset.feedId },
    );
    const deleted = await h.create();
    await manageCalendarFeed(
      {
        store: h.store,
        audit: { append: async () => undefined },
        now: () => T0,
        enabled: () => true,
      },
      ME,
      { action: 'delete', feedId: deleted.feedId },
    );
    const paused = await h.create();
    await h.store.pauseFeed(ME, paused.feedId, T0);
    const cases: Array<[string, string]> = [
      ['an unknown secret', `${feedId}.${'x'.repeat(43)}.ics`],
      ['an unknown feed', `nonexistent1.${secret}.ics`],
      ['the right secret on another feed id', `${reset.feedId}.${secret}.ics`],
      ['a malformed name', 'hello'],
      ['no extension', `${feedId}.${secret}`],
      ['a short secret', `${feedId}.abc.ics`],
      ['a reset (old) secret', reset.file],
      ['a deleted feed', deleted.file],
      ['a paused feed', paused.file],
    ];
    const bodies: string[] = [];
    for (const [label, file] of cases) {
      const r = await h.get(file);
      expect(r.status, label).toBe(404);
      expect(JSON.parse(r.text), label).toEqual(NOT_FOUND);
      expect(r.res.headers.get('cache-control'), label).toBe('no-store');
      bodies.push(r.text);
    }
    // The new URL of the reset feed works.
    expect((await h.get(resetNew.url!.slice(CALENDAR_FEED_BASE_URL.length))).status).toBe(200);
    for (const status of ['blocked', 'pending'] as const) {
      h.store.accounts.set(ME, status);
      const r = await h.get(good.file);
      expect(r.status, status).toBe(404);
      bodies.push(r.text);
    }
    h.store.accounts.delete(ME);
    bodies.push((await h.get(good.file)).text);
    expect(new Set(bodies).size).toBe(1);
  });

  it('answers 404 for a board feed once the owner lost the board, and an empty calendar for My work', async () => {
    const h = await start();
    const boardFeed = await h.create({ kind: 'board', boardId: 'b1' });
    const mine = await h.create();
    h.client.docs.get('boards/b1')!.data.access = { [OTHER]: 'owner' };
    h.client.docs.get('boards/b1')!.data.accessUids = [OTHER];
    // The workspace owner stays a workspace member, but a private board needs board access.
    expect((await h.get(boardFeed.file)).status).toBe(404);
    const r = await h.get(mine.file);
    expect(r.status).toBe(200);
    expect(summaries(r.text)).toEqual([]);
  });

  it('answers 404 to a method other than GET and HEAD, and to other paths', async () => {
    const h = await start();
    const { file } = await h.create();
    const post = await fetch(`${h.origin}/api/calendar/${file}`, { method: 'POST' });
    expect(post.status).toBe(404);
    const other = await fetch(`${h.origin}/api/calendar/x/y/z`);
    expect(other.status).toBe(404);
  });

  it('does not count or audit a request that found no live feed', async () => {
    const h = await start();
    await h.get(`nonexistent1.${'x'.repeat(43)}.ics`);
    expect(h.usage.seen).toEqual([]);
    expect(h.audit).toEqual([]);
  });
});

describe('GET /api/calendar/:file: kill switch and limits', () => {
  it('answers 503 for everything while off, without touching the store', async () => {
    const h = await start({ on: false });
    const spy = vi.spyOn(h.store, 'getIndex');
    const r = await h.get(`abcdefgh1.${'x'.repeat(43)}.ics`);
    expect(r.status).toBe(503);
    expect(JSON.parse(r.text).error.code).toBe('api_disabled');
    expect(spy).not.toHaveBeenCalled();
  });

  it('answers 429 with Retry-After after the per-minute limit, and again once the minute has passed', async () => {
    const h = await start({ perMinute: 2 });
    const { file } = await h.create();
    expect((await h.get(file)).status).toBe(200);
    expect((await h.get(file)).status).toBe(200);
    const limited = await h.get(file);
    expect(limited.status).toBe(429);
    expect(limited.res.headers.get('retry-after')).toBe('60');
    expect(limited.res.headers.get('cache-control')).toBe('no-store');
    h.clock.now += 61_000;
    expect((await h.get(file)).status).toBe(200);
  });

  it('answers 429 with the seconds until tomorrow at the daily limit, keyed by feed', async () => {
    const h = await start();
    const { file, feedId } = await h.create();
    h.usage.verdict = 'calls';
    const r = await h.get(file);
    expect(r.status).toBe(429);
    expect(r.res.headers.get('retry-after')).toBe(String(14 * 3600));
    expect(h.usage.seen).toEqual([`cal_${feedId}`]);
  });

  it('audits a refusal once per feed every ten minutes, with the feed id and no token', async () => {
    const h = await start({ perMinute: 1 });
    const { file, feedId } = await h.create();
    await h.get(file);
    await h.get(file);
    await h.get(file);
    expect(h.audit).toHaveLength(1);
    expect(h.audit[0]).toMatchObject({
      feedId,
      uid: ME,
      status: 429,
      ok: false,
      error: 'rate_limited',
    });
    h.clock.now += 11 * 60_000;
    h.usage.verdict = 'calls';
    await h.get(file);
    expect(h.audit).toHaveLength(2);
    const secret = file.split('.')[1]!;
    expect(JSON.stringify(h.audit)).not.toContain(secret);
    expect(JSON.stringify(h.audit)).not.toContain(file);
  });
});

describe('GET /api/calendar/:file: secrecy', () => {
  it('answers a failing read with a generic 500 and logs the feed id and error name only', async () => {
    const h = await start({ fail: true });
    const { file, feedId } = await h.create();
    const secret = file.split('.')[1]!;
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const r = await h.get(file);
    expect(r.status).toBe(500);
    expect(JSON.parse(r.text)).toEqual({
      error: { code: 'internal', message: 'Unexpected error' },
    });
    expect(r.text).not.toContain('boom');
    expect(errorLog).toHaveBeenCalledOnce();
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).toContain(feedId);
    expect(logged).not.toContain(secret);
    expect(logged).not.toContain(file);
    expect(logged).not.toContain('boom');
    expect(JSON.stringify(h.audit)).not.toContain(secret);
    expect(h.audit[0]).toMatchObject({ status: 500, feedId });
  });

  it('never writes the token to any logger on a good fetch either', async () => {
    const h = await start();
    const { file } = await h.create();
    const spies = (['info', 'warn', 'error', 'debug', 'log'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation(() => undefined),
    );
    await h.get(file);
    await h.get(`${file}x`);
    const secret = file.split('.')[1]!;
    expect(JSON.stringify(spies.map((s) => s.mock.calls))).not.toContain(secret);
  });
});

describe('GET /api/calendar/:file: per-IP brake on misses', () => {
  const miss = (n: number) => `miss${String(n).padStart(6, '0')}.${'x'.repeat(43)}.ics`;

  it('answers the same 404 under the limit, then 429 with no Firestore read, and recovers', async () => {
    const h = await start({ ipMisses: 5 });
    const reads = vi.spyOn(h.store, 'getIndex');
    for (let i = 0; i < 5; i += 1) expect((await h.get(miss(i))).status).toBe(404);
    expect(reads).toHaveBeenCalledTimes(5);
    const limited = await h.get(miss(99));
    expect(limited.status).toBe(429);
    expect(limited.res.headers.get('retry-after')).toBe('60');
    expect(limited.res.headers.get('cache-control')).toBe('no-store');
    expect(JSON.parse(limited.text).error.code).toBe('rate_limited');
    // A malformed name is limited too, and a refused request is not read or counted again.
    expect((await h.get('hello')).status).toBe(429);
    expect(reads).toHaveBeenCalledTimes(5);
    h.clock.now += 61_000;
    expect((await h.get(miss(100))).status).toBe(404);
  });

  it('counts paused feeds as misses, not only unknown ones', async () => {
    const h = await start({ ipMisses: 2 });
    const paused = await h.create();
    await h.store.pauseFeed(ME, paused.feedId, T0);
    expect((await h.get(paused.file)).status).toBe(404);
    expect((await h.get(paused.file)).status).toBe(404);
    expect((await h.get(paused.file)).status).toBe(429);
  });

  it('still serves a feed that worked before, while the IP is limited only for misses', async () => {
    const h = await start({ ipMisses: 3 });
    const { file } = await h.create();
    expect((await h.get(file)).status).toBe(200);
    for (let i = 0; i < 3; i += 1) expect((await h.get(miss(i))).status).toBe(404);
    expect((await h.get(miss(50))).status).toBe(429);
    const again = await h.get(file);
    expect(again.status).toBe(200);
    expect(again.text).toContain('BEGIN:VCALENDAR');
  });

  it('turns away a valid feed this instance has not served yet, for the rest of the minute', async () => {
    const h = await start({ ipMisses: 2 });
    const cold = await h.create({ name: 'Cold' });
    for (let i = 0; i < 2; i += 1) await h.get(miss(i));
    const reads = vi.spyOn(h.store, 'getIndex');
    expect((await h.get(cold.file)).status).toBe(429);
    expect(reads).not.toHaveBeenCalled();
    h.clock.now += 61_000;
    expect((await h.get(cold.file)).status).toBe(200);
  });

  it('does not count a good fetch, a refusal by the feed limits, or a 503', async () => {
    const h = await start({ ipMisses: 1, perMinute: 1 });
    const { file } = await h.create();
    expect((await h.get(file)).status).toBe(200);
    expect((await h.get(file)).status).toBe(429); // the feed's own minute limit
    h.clock.now += 61_000;
    expect((await h.get(file)).status).toBe(200);
    h.flags.on = false;
    expect((await h.get(miss(1))).status).toBe(503);
    h.flags.on = true;
    expect((await h.get(miss(2))).status).toBe(404);
  });
});

describe('GET /api/calendar/:file: a workspace the owner left', () => {
  it('answers 404 for a My work feed limited to it, and never records a fetch', async () => {
    const h = await start();
    const scoped = await h.create({ workspaceId: 'w1' });
    expect((await h.get(scoped.file)).status).toBe(200);
    await vi.waitFor(() =>
      expect(h.store.feeds.get(`${ME}/${scoped.feedId}`)?.lastFetchedAt).toBe(T0),
    );
    h.clock.now = T0 + 2 * 60 * 60_000;
    h.client.docs.get('workspaces/w1')!.data.roles = { [OTHER]: 'member' };
    h.client.docs.get('workspaces/w1')!.data.memberIds = [OTHER];
    const gone = await h.get(scoped.file);
    expect(gone.status).toBe(404);
    expect(JSON.parse(gone.text).error.code).toBe('not_found');
    await new Promise((r) => setTimeout(r, 20));
    expect(h.store.feeds.get(`${ME}/${scoped.feedId}`)?.lastFetchedAt).toBe(T0);
    // An unrestricted feed of the same person still answers (with fewer boards).
    const open = await h.create({ name: 'All' });
    expect((await h.get(open.file)).status).toBe(200);
  });
});
