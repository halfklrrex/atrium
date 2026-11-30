import {
  CALENDAR_FEED_BASE_URL,
  CALENDAR_FEED_MAX_PER_USER,
  CALENDAR_FEED_SECRET_LENGTH,
  type ManageCalendarFeedRequest,
} from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';
import { describe, expect, it } from 'vitest';
import type { ApiAuditEntry } from '../api/audit';
import { fakeCalendarFeedStore } from './fake-store';
import { CallGate, hashCalendarFeedToken, manageCalendarFeed } from './manage';

const ME = 'u-me';
const OTHER = 'u-other';
const NOW = Date.parse('2026-11-30T10:00:00Z');

function setup(enabled = true) {
  const store = fakeCalendarFeedStore();
  store.boards.set('b1', {
    board: { workspaceId: 'w1', kind: 'private', access: { [ME]: 'owner' } },
    roles: { [ME]: 'member', [OTHER]: 'member' },
    state: 'active',
    columns: [
      { id: 'due', type: 'date' },
      { id: 'tl', type: 'timeline' },
      { id: 'note', type: 'text' },
      { id: 'calc', type: 'formula' },
    ],
  });
  store.boards.set('secret', {
    board: { workspaceId: 'w1', kind: 'private', access: { [OTHER]: 'owner' } },
    roles: { [ME]: 'member', [OTHER]: 'member' },
    state: 'active',
    columns: [{ id: 'due', type: 'date' }],
  });
  store.boards.set('old', {
    board: { workspaceId: 'w1', kind: 'private', access: { [ME]: 'owner' } },
    roles: { [ME]: 'member' },
    state: 'archived',
    columns: [{ id: 'due', type: 'date' }],
  });
  store.workspaces.set('w1', { [ME]: 'member' });
  const audit: ApiAuditEntry[] = [];
  const deps = {
    store,
    audit: { append: async (e: ApiAuditEntry) => void audit.push(e) },
    now: () => NOW,
    enabled: () => enabled,
  };
  const run = (input: unknown, uid = ME) =>
    manageCalendarFeed(deps, uid, input as ManageCalendarFeedRequest);
  return { store, audit, deps, run };
}

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (error) {
    if (error instanceof HttpsError) return error.code;
    throw error;
  }
  return 'ok';
};

const tokenOf = (url: string): string => url.slice(CALENDAR_FEED_BASE_URL.length, -'.ics'.length);

describe('manageCalendarFeed: create', () => {
  it('stores the feed and only the hash of the secret, and returns the URLs once', async () => {
    const { run, store } = setup();
    const result = await run({
      action: 'create',
      name: 'Mine',
      kind: 'my_work',
      includeDone: false,
    });
    const token = tokenOf(result.url!);
    const [feedId, secret] = token.split('.') as [string, string];
    expect(feedId).toBe(result.feedId);
    expect(secret).toHaveLength(CALENDAR_FEED_SECRET_LENGTH);
    expect(result.webcalUrl).toBe(result.url!.replace('https://', 'webcal://'));
    expect([...store.index.keys()]).toEqual([hashCalendarFeedToken(token)]);
    expect(store.index.get(hashCalendarFeedToken(token))).toEqual({ uid: ME, feedId });
    const feed = store.feeds.get(`${ME}/${feedId}`)!;
    expect(feed).toMatchObject({
      name: 'Mine',
      kind: 'my_work',
      boardId: null,
      columnIds: null,
      prefix: secret.slice(0, 6),
      pausedAt: null,
      lastFetchedAt: null,
    });
    // Nothing stored holds the secret itself.
    expect(JSON.stringify([...store.feeds.values(), ...store.index.entries()])).not.toContain(
      secret,
    );
  });

  it('creates a board feed with the board workspace and checked, deduplicated columns', async () => {
    const { run, store } = setup();
    const r = await run({
      action: 'create',
      name: 'Chores',
      kind: 'board',
      boardId: 'b1',
      columnIds: ['due', 'tl', 'due'],
      includeDone: true,
    });
    expect(store.feeds.get(`${ME}/${r.feedId}`)).toMatchObject({
      kind: 'board',
      boardId: 'b1',
      workspaceId: 'w1',
      columnIds: ['due', 'tl'],
      includeDone: true,
    });
  });

  it('refuses a non-date column, an unknown column and a derived column', async () => {
    const { run } = setup();
    for (const columnIds of [['note'], ['nope'], ['calc'], ['due', 'note']]) {
      expect(
        await code(
          run({
            action: 'create',
            name: 'x',
            kind: 'board',
            boardId: 'b1',
            columnIds,
            includeDone: false,
          }),
        ),
      ).toBe('invalid-argument');
    }
  });

  it('answers not-found for a board the caller cannot read, an archived one and a missing one', async () => {
    const { run } = setup();
    for (const boardId of ['secret', 'old', 'missing']) {
      expect(
        await code(
          run({ action: 'create', name: 'x', kind: 'board', boardId, includeDone: false }),
        ),
      ).toBe('not-found');
    }
  });

  it('refuses a workspace the caller is not in, and takes one they are in', async () => {
    const { run, store } = setup();
    store.workspaces.set('w2', { [OTHER]: 'member' });
    expect(
      await code(
        run({
          action: 'create',
          name: 'x',
          kind: 'my_work',
          workspaceId: 'w2',
          includeDone: false,
        }),
      ),
    ).toBe('not-found');
    expect(
      await code(
        run({
          action: 'create',
          name: 'x',
          kind: 'my_work',
          workspaceId: 'missing',
          includeDone: false,
        }),
      ),
    ).toBe('not-found');
    const ok = await run({
      action: 'create',
      name: 'x',
      kind: 'my_work',
      workspaceId: 'w1',
      includeDone: false,
    });
    expect(store.feeds.get(`${ME}/${ok.feedId}`)?.workspaceId).toBe('w1');
  });

  it('refuses an 11th feed and counts per person', async () => {
    const { run } = setup();
    for (let i = 0; i < CALENDAR_FEED_MAX_PER_USER; i += 1) {
      await run({ action: 'create', name: `f${i}`, kind: 'my_work', includeDone: false });
    }
    expect(
      await code(run({ action: 'create', name: 'one more', kind: 'my_work', includeDone: false })),
    ).toBe('resource-exhausted');
    expect(
      await code(
        run({ action: 'create', name: 'mine', kind: 'my_work', includeDone: false }, OTHER),
      ),
    ).toBe('ok');
  });

  it('writes an audit entry with the feed id and never the token', async () => {
    const { run, audit } = setup();
    const r = await run({ action: 'create', name: 'Mine', kind: 'my_work', includeDone: false });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      feedId: r.feedId,
      uid: ME,
      route: 'manageCalendarFeed.create',
      ok: true,
    });
    expect(JSON.stringify(audit)).not.toContain(tokenOf(r.url!).split('.')[1]);
  });
});

describe('manageCalendarFeed: kill switch', () => {
  it('refuses every action while the flag is off, and writes nothing', async () => {
    const { run, store } = setup(false);
    for (const input of [
      { action: 'create', name: 'x', kind: 'my_work', includeDone: false },
      { action: 'reset', feedId: 'f' },
      { action: 'update', feedId: 'f', name: 'y' },
      { action: 'delete', feedId: 'f' },
    ]) {
      expect(await code(run(input))).toBe('failed-precondition');
    }
    expect(store.feeds.size + store.index.size).toBe(0);
  });
});

describe('manageCalendarFeed: reset', () => {
  it('invalidates the old URL, issues a new one, resumes a paused feed and changes the prefix', async () => {
    const { run, store } = setup();
    const made = await run({ action: 'create', name: 'Mine', kind: 'my_work', includeDone: false });
    await store.pauseFeed(ME, made.feedId, NOW);
    const next = await run({ action: 'reset', feedId: made.feedId });
    expect(next.url).not.toBe(made.url);
    expect(store.index.has(hashCalendarFeedToken(tokenOf(made.url!)))).toBe(false);
    expect(store.index.has(hashCalendarFeedToken(tokenOf(next.url!)))).toBe(true);
    expect(store.index.size).toBe(1);
    const feed = store.feeds.get(`${ME}/${made.feedId}`)!;
    expect(feed.pausedAt).toBeNull();
    expect(feed.prefix).toBe(tokenOf(next.url!).split('.')[1]!.slice(0, 6));
  });

  it("answers not-found for a feed that is not the caller's", async () => {
    const { run } = setup();
    const made = await run({ action: 'create', name: 'Mine', kind: 'my_work', includeDone: false });
    expect(await code(run({ action: 'reset', feedId: made.feedId }, OTHER))).toBe('not-found');
    expect(await code(run({ action: 'reset', feedId: 'missing' }))).toBe('not-found');
  });
});

describe('manageCalendarFeed: update', () => {
  it('changes name, columns, the done switch and resumes, but never kind or board', async () => {
    const { run, store } = setup();
    const made = await run({
      action: 'create',
      name: 'Chores',
      kind: 'board',
      boardId: 'b1',
      includeDone: false,
    });
    await store.pauseFeed(ME, made.feedId, NOW);
    await run({
      action: 'update',
      feedId: made.feedId,
      name: 'Renamed',
      includeDone: true,
      columnIds: ['tl'],
      resume: true,
    });
    expect(store.feeds.get(`${ME}/${made.feedId}`)).toMatchObject({
      name: 'Renamed',
      includeDone: true,
      columnIds: ['tl'],
      pausedAt: null,
      kind: 'board',
      boardId: 'b1',
    });
    await run({ action: 'update', feedId: made.feedId, columnIds: null });
    expect(store.feeds.get(`${ME}/${made.feedId}`)?.columnIds).toBeNull();
    // The schema refuses kind and board changes outright.
    const kinds = { action: 'update', feedId: made.feedId, kind: 'my_work' };
    const { manageCalendarFeedRequestSchema } = await import('@atrium/shared');
    expect(manageCalendarFeedRequestSchema.safeParse(kinds).success).toBe(false);
  });

  it('refuses columns on a My work feed, a non-date column, and a board the caller lost', async () => {
    const { run, store } = setup();
    const mine = await run({ action: 'create', name: 'Mine', kind: 'my_work', includeDone: false });
    expect(await code(run({ action: 'update', feedId: mine.feedId, columnIds: ['due'] }))).toBe(
      'invalid-argument',
    );
    const board = await run({
      action: 'create',
      name: 'B',
      kind: 'board',
      boardId: 'b1',
      includeDone: false,
    });
    expect(await code(run({ action: 'update', feedId: board.feedId, columnIds: ['note'] }))).toBe(
      'invalid-argument',
    );
    store.boards.get('b1')!.board.access = { [OTHER]: 'owner' };
    expect(await code(run({ action: 'update', feedId: board.feedId, columnIds: ['due'] }))).toBe(
      'not-found',
    );
    // Renaming does not need the board.
    expect(await code(run({ action: 'update', feedId: board.feedId, name: 'Still mine' }))).toBe(
      'ok',
    );
  });

  it("answers not-found for someone else's feed and leaves it alone", async () => {
    const { run, store } = setup();
    const made = await run({ action: 'create', name: 'Mine', kind: 'my_work', includeDone: false });
    expect(await code(run({ action: 'update', feedId: made.feedId, name: 'Hijack' }, OTHER))).toBe(
      'not-found',
    );
    expect(store.feeds.get(`${ME}/${made.feedId}`)?.name).toBe('Mine');
  });
});

describe('manageCalendarFeed: call limit and audit throttle', () => {
  it('allows one call every two seconds per person, and counts people separately', async () => {
    const { deps } = setup();
    let now = NOW;
    const gated = { ...deps, now: () => now, callGate: new CallGate(() => now) };
    const make = (uid = ME) =>
      manageCalendarFeed(gated, uid, {
        action: 'create',
        name: 'x',
        kind: 'my_work',
        includeDone: false,
      });
    await make();
    expect(await code(make())).toBe('resource-exhausted');
    expect(await code(make(OTHER))).toBe('ok');
    now += 1999;
    expect(await code(make())).toBe('resource-exhausted');
    now += 2;
    expect(await code(make())).toBe('ok');
  });

  it('refuses by the gate only after the kill switch, and writes nothing when refused', async () => {
    const { deps, store } = setup();
    const gate = new CallGate(() => NOW);
    expect(gate.take(ME)).toBe(true);
    const gated = { ...deps, callGate: gate };
    expect(await code(manageCalendarFeed(gated, ME, { action: 'delete', feedId: 'f' }))).toBe(
      'resource-exhausted',
    );
    expect(store.feeds.size).toBe(0);
    const off = { ...gated, enabled: () => false };
    expect(await code(manageCalendarFeed(off, ME, { action: 'delete', feedId: 'f' }))).toBe(
      'failed-precondition',
    );
    const refused = await manageCalendarFeed(off, ME, { action: 'delete', feedId: 'f' }).catch(
      (e: unknown) => e,
    );
    expect((refused as HttpsError).details).toEqual({ reason: 'kill-switch' });
  });

  it('writes one audit row per person, feed and action in ten minutes', async () => {
    const { deps, audit } = setup();
    let now = NOW;
    const throttled = { ...deps, now: () => now, auditedAt: new Map<string, number>() };
    const made = await manageCalendarFeed(throttled, ME, {
      action: 'create',
      name: 'x',
      kind: 'my_work',
      includeDone: false,
    });
    for (let i = 0; i < 5; i += 1) {
      await manageCalendarFeed(throttled, ME, { action: 'reset', feedId: made.feedId });
    }
    expect(audit.filter((a) => a.route === 'manageCalendarFeed.reset')).toHaveLength(1);
    expect(audit.filter((a) => a.route === 'manageCalendarFeed.create')).toHaveLength(1);
    await manageCalendarFeed(throttled, ME, { action: 'update', feedId: made.feedId, name: 'y' });
    expect(audit.filter((a) => a.route === 'manageCalendarFeed.update')).toHaveLength(1);
    now += 11 * 60_000;
    await manageCalendarFeed(throttled, ME, { action: 'reset', feedId: made.feedId });
    expect(audit.filter((a) => a.route === 'manageCalendarFeed.reset')).toHaveLength(2);
  });
});

describe('manageCalendarFeed: delete', () => {
  it('removes the feed and its index row, and is a no-op the second time', async () => {
    const { run, store } = setup();
    const made = await run({ action: 'create', name: 'Mine', kind: 'my_work', includeDone: false });
    expect(await run({ action: 'delete', feedId: made.feedId }, OTHER)).toMatchObject({
      deleted: false,
    });
    expect(store.feeds.size).toBe(1);
    expect(await run({ action: 'delete', feedId: made.feedId })).toEqual({
      feedId: made.feedId,
      deleted: true,
    });
    expect(store.feeds.size).toBe(0);
    expect(store.index.size).toBe(0);
    expect(await run({ action: 'delete', feedId: made.feedId })).toMatchObject({ deleted: false });
  });
});
