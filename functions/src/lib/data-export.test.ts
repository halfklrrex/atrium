import { personalDataExportSchema, PERSONAL_DATA_EXPORT_LIMITS } from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';
import { describe, expect, it } from 'vitest';
import { actorFromRequest } from './actor';
import {
  buildExport,
  decideExportClaim,
  exportMyData,
  type AuthRecord,
  type ExportCaller,
  type ExportClaim,
  type ExportStore,
  type RawChildDoc,
  type RawDoc,
} from './data-export';

const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);
const at = (ms: number) => new Date(ms);
const UID = 'uid-avery';
const OTHER_UID = 'uid-blake-other';
const OTHER_EMAIL = 'blake.other@example.com';
const OTHER_ADMIN_UID = 'uid-admin-casey';
const OTHER_ADMIN_NAME = 'Casey Admin';
const TOKEN = 'fcm-token-SECRET-VALUE';
const TOKEN_DOC_ID = 'a'.repeat(64);
const API_HASH = 'b'.repeat(64);
const FEED_SECRET = 'feedSECRET'.padEnd(43, 'z');
const FEED_HASH = 'c'.repeat(64);
const WEBHOOK_SECRET = 'whsec_SECRET_SIGNING_KEY';
const INCOMING_URL = 'https://hooks.example.com/in/INCOMING_SECRET_TOKEN';

const caller: ExportCaller = {
  uid: UID,
  email: 'avery@example.com',
  emailVerified: true,
  accountStatus: 'approved',
};

/** In-memory store holding RAW documents, including the fields the export must never output. */
class FakeStore implements ExportStore {
  lastExportAt: number | null = null;
  claims = 0;
  notifications: RawDoc[] = [];

  async claimExport(_uid: string, nowMs: number, minIntervalMs: number): Promise<ExportClaim> {
    this.claims += 1;
    const decision = decideExportClaim(this.lastExportAt, nowMs, minIntervalMs);
    if (decision.claimed) this.lastExportAt = nowMs;
    return decision;
  }
  async getUser(): Promise<Record<string, unknown> | null> {
    return {
      displayName: 'Avery Quinn',
      displayNameOverride: 'Avery Q',
      photoVersion: 1765281600000,
      identityChangeTimesMs: [1765281600000, 'x', -1, 1.5],
      email: 'avery@example.com',
      photoURL: 'https://example.com/avery.png',
      timezone: 'Europe/Paris',
      locale: 'en',
      theme: 'dark',
      lastWorkspaceId: 'ws1',
      createdAt: at(NOW - 86_400_000),
      accountStatus: 'approved',
      lastExportAt: at(NOW - 10_000_000),
      notificationPrefs: { assigned: true, reply: true, mention: false },
      profile: {
        title: 'Mom',
        about: 'Hello',
        location: 'Lyon',
        birthday: { month: 3, day: 12 },
        showLocalTime: true,
        updatedAt: at(NOW),
      },
    };
  }
  async getAuthRecord(): Promise<AuthRecord> {
    return {
      providers: ['google.com'],
      createdAt: '2026-01-01T00:00:00.000Z',
      lastSignInAt: '2026-11-27T00:00:00.000Z',
    };
  }
  /** WS-archive-1: set to mark the workspace archived. The export must not care. */
  archivedAt: Date | null = null;
  async listWorkspacesOf(): Promise<RawDoc[]> {
    return [
      {
        id: 'ws1',
        data: {
          ...(this.archivedAt ? { archivedAt: this.archivedAt, archivedBy: UID } : {}),
          name: 'Family',
          memberIds: [UID, OTHER_UID],
          // The roles map names the other member too; only the caller's role may be used.
          roles: { [UID]: 'owner', [OTHER_UID]: 'member' },
        },
      },
    ];
  }
  async getOwnMemberDocs() {
    return [
      {
        workspaceId: 'ws1',
        data: {
          displayName: 'Avery Quinn',
          photoURL: null,
          email: 'avery@example.com',
          role: 'owner',
          joinedAt: at(NOW - 5_000_000),
        },
      },
    ];
  }
  async listTeamsOf(): Promise<RawChildDoc[]> {
    return [
      {
        id: 'team1',
        parentId: 'ws1',
        data: { name: 'Parents', memberUids: [UID, OTHER_UID], memberEmails: [OTHER_EMAIL] },
      },
    ];
  }
  async getWorkspaceNames() {
    return { ws1: 'Family' };
  }
  async listFavorites(): Promise<RawDoc[]> {
    return [
      {
        id: 'b2',
        data: { boardId: 'b2', workspaceId: 'ws1', addedAt: at(NOW - 2000), position: 'a1' },
      },
      {
        id: 'b1',
        data: { boardId: 'b1', workspaceId: 'ws1', addedAt: at(NOW - 3000), position: 'a0' },
      },
    ];
  }
  async listRecents(): Promise<RawDoc[]> {
    return [{ id: 'b1', data: { boardId: 'b1', workspaceId: 'ws1', visitedAt: at(NOW - 1000) } }];
  }
  async listNotifications(_uid: string, limit: number): Promise<RawDoc[]> {
    return this.notifications.slice(0, limit);
  }
  async listPushDevices(): Promise<RawDoc[]> {
    return [
      {
        id: TOKEN_DOC_ID,
        data: {
          token: TOKEN,
          platform: 'ios',
          userAgent: 'Safari',
          createdAt: at(NOW - 100),
          lastSeenAt: at(NOW - 50),
        },
      },
    ];
  }
  async listPendingInvitesFor(): Promise<RawChildDoc[]> {
    return [
      {
        id: 'inv1',
        parentId: 'ws9',
        data: {
          email: 'avery@example.com',
          status: 'pending',
          role: 'member',
          workspaceName: 'Neighbors',
          invitedBy: OTHER_UID,
          invitedByName: 'Dana Inviter',
          invitedByEmail: OTHER_EMAIL,
          createdAt: at(NOW - 1000),
          expiresAt: at(NOW + 100_000),
        },
      },
      {
        id: 'inv2',
        parentId: 'ws8',
        data: {
          status: 'pending',
          role: 'member',
          workspaceName: 'Expired',
          createdAt: at(NOW - 9000),
          expiresAt: at(NOW - 1),
        },
      },
    ];
  }
  async listInboxThreads(): Promise<RawDoc[]> {
    return [
      {
        id: 't1',
        data: {
          senderUid: UID,
          kind: 'feedback',
          category: 'idea',
          subject: 'An idea',
          status: 'answered',
          createdAt: at(NOW - 4000),
          adminUnread: true,
          senderEmail: 'avery@example.com',
        },
      },
      // A thread of somebody else must never be included, even if a store returned it.
      {
        id: 't2',
        data: { senderUid: OTHER_UID, kind: 'feedback', subject: 'Not yours', status: 'open' },
      },
    ];
  }
  async listInboxMessages(threadId: string): Promise<RawDoc[]> {
    if (threadId !== 't1') return [];
    return [
      {
        id: 'm1',
        data: {
          seq: 1,
          authorRole: 'sender',
          authorUid: UID,
          authorName: 'Avery Quinn',
          text: 'Hi',
          createdAt: at(NOW - 4000),
        },
      },
      {
        id: 'm2',
        data: {
          seq: 2,
          authorRole: 'admin',
          authorUid: OTHER_ADMIN_UID,
          authorName: OTHER_ADMIN_NAME,
          authorPhotoURL: 'https://example.com/casey.png',
          text: 'Thanks!',
          createdAt: at(NOW - 3000),
        },
      },
    ];
  }
  async listApiTokens(): Promise<RawDoc[]> {
    return [
      {
        id: 'tok1',
        data: {
          name: 'Script',
          prefix: 'atp_ab12',
          scopes: ['read'],
          hash: API_HASH,
          secret: 'atp_SECRET',
          workspaceIds: null,
          createdAt: at(NOW - 700),
          expiresAt: at(NOW + 10_000),
          lastUsedAt: null,
          revokedAt: null,
        },
      },
    ];
  }
  async listMcpGrants(): Promise<RawDoc[]> {
    return [
      {
        id: 'g1',
        data: {
          clientId: 'c1',
          clientName: 'Claude',
          redirectHost: 'claude.ai',
          scopes: ['atrium:read', 'atrium:write'],
          refreshToken: 'mcp-refresh-SECRET',
          createdAt: at(NOW - 600),
          lastUsedAt: at(NOW - 500),
          lastRefreshAt: null,
          revokedAt: null,
        },
      },
    ];
  }
  async listWebhooksBy(): Promise<RawChildDoc[]> {
    return [
      {
        id: 'wh1',
        parentId: 'b1',
        data: {
          name: 'Notify',
          url: 'https://hooks.example.org/path/SECRET_PATH?token=x',
          secret: WEBHOOK_SECRET,
          events: ['item.created'],
          enabled: true,
          createdBy: UID,
          createdAt: at(NOW - 400),
        },
      },
    ];
  }
  async listIncomingHooksBy(): Promise<RawChildDoc[]> {
    return [
      {
        id: 'ih1',
        parentId: 'b1',
        data: {
          name: 'Form',
          url: INCOMING_URL,
          hash: API_HASH,
          enabled: false,
          createdBy: UID,
          createdAt: at(NOW - 300),
          lastUsedAt: null,
        },
      },
    ];
  }
  async getBoardWorkspaceIds() {
    return { b1: 'ws1' };
  }
  async listFriends(): Promise<RawDoc[]> {
    return [
      {
        id: OTHER_UID,
        data: {
          displayName: 'Blake Rivera',
          photoURL: 'https://example.com/blake.webp',
          email: OTHER_EMAIL,
          since: at(NOW - 900),
        },
      },
    ];
  }
  async listDeclinedRequestIds(): Promise<string[]> {
    return ['uid-drew_' + UID];
  }
  async listSentFriendRequests(): Promise<RawDoc[]> {
    // The outbox: one row per email the person asked, whether or not it has an account.
    return [
      {
        id: 'k'.repeat(64),
        data: {
          toEmail: 'someone@example.com',
          status: 'pending',
          createdAt: at(NOW - 800),
          expiresAt: at(NOW + 800),
        },
      },
    ];
  }
  async listFriendRequests(): Promise<RawDoc[]> {
    return [
      {
        id: `uid-drew_${UID}`,
        data: {
          fromUid: 'uid-drew',
          toUid: UID,
          fromName: 'Drew Parker',
          status: 'pending',
          createdAt: at(NOW - 700),
          expiresAt: at(NOW + 700),
        },
      },
    ];
  }
  async listCalendarFeeds(): Promise<RawDoc[]> {
    return [
      {
        id: 'cf1',
        data: {
          name: 'Planning',
          kind: 'board',
          boardId: 'b1',
          workspaceId: 'ws1',
          columnIds: ['c1', 'c2'],
          includeDone: false,
          prefix: 'FEEDPX',
          secret: FEED_SECRET,
          hash: FEED_HASH,
          url: `https://atrium-workboards.web.app/api/calendar/cf1.${FEED_SECRET}.ics`,
          createdAt: at(NOW - 150),
          updatedAt: at(NOW - 100),
          lastFetchedAt: at(NOW - 50),
          pausedAt: null,
        },
      },
      {
        id: 'cf2',
        data: {
          name: 'My work',
          kind: 'my_work',
          boardId: null,
          workspaceId: null,
          columnIds: null,
          includeDone: true,
          createdAt: at(NOW - 140),
          lastFetchedAt: null,
          pausedAt: at(NOW - 10),
        },
      },
    ];
  }
  async getBoardNames() {
    return { b1: 'Roadmap' };
  }
  async listDocsCreatedBy(): Promise<RawDoc[]> {
    return [
      {
        id: 'doc1',
        data: { workspaceId: 'ws1', name: 'Plans', createdAt: at(NOW - 200), body: 'BODY TEXT' },
      },
    ];
  }
}

const notification = (i: number, snippet = 'x') => ({
  id: `n${i}`,
  data: {
    kind: 'mention',
    actorId: OTHER_UID,
    actorName: 'Blake Other',
    workspaceId: 'ws1',
    boardId: 'b1',
    boardName: 'Board',
    itemId: 'i1',
    itemName: 'Item',
    snippet,
    createdAt: at(NOW - i * 1000),
    readAt: i % 2 ? at(NOW) : null,
  },
});

describe('exportMyData: picture and change times', () => {
  it('exports the picture version, the effective picture and the valid change times', async () => {
    const out = await exportMyData(new FakeStore(), caller, NOW);
    expect(out.account.photoVersion).toBe(1765281600000);
    expect(out.account.effectivePhotoURL).toBe(
      `https://atrium-workboards.web.app/avatar/${UID}?v=1765281600000`,
    );
    expect(out.account.identityChangeTimesMs).toEqual([1765281600000]);
  });

  it('falls back to the Google picture and an empty list when nothing was set', async () => {
    const store = new FakeStore();
    const getUser = store.getUser.bind(store);
    store.getUser = async () => {
      const { photoVersion: _v, identityChangeTimesMs: _t, ...rest } = (await getUser()) ?? {};
      return rest;
    };
    const out = await exportMyData(store, caller, NOW);
    expect(out.account.photoVersion).toBeNull();
    expect(out.account.effectivePhotoURL).toBe('https://example.com/avery.png');
    expect(out.account.identityChangeTimesMs).toEqual([]);
  });
});

describe('exportMyData: display name override', () => {
  it('is null when the person never set a name', async () => {
    const store = new FakeStore();
    const getUser = store.getUser.bind(store);
    store.getUser = async () => {
      const { displayNameOverride: _omit, ...rest } = (await getUser()) ?? {};
      return rest;
    };
    const out = await exportMyData(store, caller, NOW);
    expect(out.account.displayNameOverride).toBeNull();
    expect(out.account.googleName).toBe('Avery Quinn');
  });
});

describe('exportMyData: sections', () => {
  it('returns every section and validates against the shared schema', async () => {
    const store = new FakeStore();
    store.notifications = [notification(1), notification(2)];
    const out = await exportMyData(store, caller, NOW);
    expect(personalDataExportSchema.safeParse(out).success).toBe(true);
    expect(Object.keys(out).sort()).toEqual(
      [
        'about',
        'account',
        'apiTokens',
        'connectedApps',
        'calendarFeeds',
        'docs',
        'exportedAt',
        'favorites',
        'format',
        'friendRequests',
        'friends',
        'inbox',
        'incomingHooks',
        'invitationsWaitingForYou',
        'memberships',
        'notifications',
        'profile',
        'pushDevices',
        'recents',
        'signIn',
        'teams',
        'version',
        'webhooks',
      ].sort(),
    );
    expect(out.exportedAt).toBe('2026-11-28T12:00:00.000Z');
    expect(out.account).toMatchObject({
      uid: UID,
      googleName: 'Avery Quinn',
      displayNameOverride: 'Avery Q',
      email: 'avery@example.com',
      theme: 'dark',
      accountStatus: 'approved',
      createdAt: '2026-11-27T12:00:00.000Z',
      notificationPrefs: { assigned: true, reply: true, mention: false },
    });
    expect(out.signIn).toEqual({
      providers: ['google.com'],
      createdAt: '2026-01-01T00:00:00.000Z',
      lastSignInAt: '2026-11-27T00:00:00.000Z',
    });
    expect(out.profile).toEqual({
      title: 'Mom',
      about: 'Hello',
      location: 'Lyon',
      birthday: { month: 3, day: 12 },
      showLocalTime: true,
    });
    expect(out.memberships).toEqual([
      {
        workspaceId: 'ws1',
        workspaceName: 'Family',
        role: 'owner',
        joinedAt: new Date(NOW - 5_000_000).toISOString(),
        profileShownToMembers: {
          displayName: 'Avery Quinn',
          photoURL: null,
          email: 'avery@example.com',
        },
      },
    ]);
    expect(out.teams).toEqual([
      { workspaceId: 'ws1', workspaceName: 'Family', teamId: 'team1', teamName: 'Parents' },
    ]);
    expect(out.favorites.map((f) => f.boardId)).toEqual(['b1', 'b2']);
    expect(out.recents).toEqual([
      { boardId: 'b1', workspaceId: 'ws1', visitedAt: new Date(NOW - 1000).toISOString() },
    ]);
    expect(out.notifications.items).toHaveLength(2);
    expect(out.notifications.items[0]).toMatchObject({
      kind: 'mention',
      createdAt: new Date(NOW - 1000).toISOString(),
    });
    expect(out.pushDevices).toEqual([
      {
        platform: 'ios',
        userAgent: 'Safari',
        createdAt: new Date(NOW - 100).toISOString(),
        lastSeenAt: new Date(NOW - 50).toISOString(),
      },
    ]);
    expect(out.invitationsWaitingForYou).toEqual([
      {
        workspaceName: 'Neighbors',
        role: 'member',
        createdAt: new Date(NOW - 1000).toISOString(),
        expiresAt: new Date(NOW + 100_000).toISOString(),
      },
    ]);
    expect(out.inbox).toHaveLength(1);
    expect(out.inbox[0]).toMatchObject({
      kind: 'feedback',
      category: 'idea',
      subject: 'An idea',
      status: 'answered',
    });
    expect(out.inbox[0]!.messages.map((m) => m.from)).toEqual(['you', 'Site Administrator']);
    expect(out.apiTokens).toEqual([
      {
        name: 'Script',
        prefix: 'atp_ab12',
        scopes: ['read'],
        createdAt: new Date(NOW - 700).toISOString(),
        lastUsedAt: null,
        expiresAt: new Date(NOW + 10_000).toISOString(),
        revokedAt: null,
      },
    ]);
    expect(out.connectedApps).toEqual([
      {
        appName: 'Claude',
        scopes: ['atrium:read', 'atrium:write'],
        createdAt: new Date(NOW - 600).toISOString(),
        lastUsedAt: new Date(NOW - 500).toISOString(),
        revokedAt: null,
      },
    ]);
    expect(out.webhooks).toEqual([
      {
        workspaceId: 'ws1',
        boardId: 'b1',
        name: 'Notify',
        events: ['item.created'],
        urlHost: 'hooks.example.org',
        enabled: true,
        createdAt: new Date(NOW - 400).toISOString(),
      },
    ]);
    expect(out.incomingHooks).toEqual([
      {
        workspaceId: 'ws1',
        boardId: 'b1',
        name: 'Form',
        enabled: false,
        createdAt: new Date(NOW - 300).toISOString(),
        lastUsedAt: null,
      },
    ]);
    expect(out.docs).toEqual([
      {
        docId: 'doc1',
        workspaceId: 'ws1',
        workspaceName: 'Family',
        title: 'Plans',
        createdAt: new Date(NOW - 200).toISOString(),
      },
    ]);
  });

  it('exports friends by name and date only; a request the person declined reads declined, one they sent never does', async () => {
    const out = await buildExport(new FakeStore(), caller, NOW);
    expect(out.friends).toEqual([
      { displayName: 'Blake Rivera', since: new Date(NOW - 900).toISOString() },
    ]);
    expect(out.friendRequests).toEqual([
      {
        direction: 'sent',
        status: 'pending',
        fromName: null,
        createdAt: new Date(NOW - 800).toISOString(),
        expiresAt: new Date(NOW + 800).toISOString(),
      },
      {
        direction: 'received',
        status: 'declined',
        fromName: 'Drew Parker',
        createdAt: new Date(NOW - 700).toISOString(),
        expiresAt: new Date(NOW + 700).toISOString(),
      },
    ]);
    const json = JSON.stringify(out.friends) + JSON.stringify(out.friendRequests);
    for (const secret of [OTHER_EMAIL, 'blake.webp', 'uid-casey', 'someone@example.com']) {
      expect(json).not.toContain(secret);
    }
  });

  it('exports the calendar feeds with their names and never a secret, prefix, hash or URL', async () => {
    const out = await buildExport(new FakeStore(), caller, NOW);
    expect(out.calendarFeeds).toEqual([
      {
        name: 'Planning',
        kind: 'board',
        boardId: 'b1',
        boardName: 'Roadmap',
        workspaceId: 'ws1',
        workspaceName: 'Family',
        columnIds: ['c1', 'c2'],
        includeDone: false,
        createdAt: new Date(NOW - 150).toISOString(),
        lastFetchedAt: new Date(NOW - 50).toISOString(),
        pausedAt: null,
      },
      {
        name: 'My work',
        kind: 'my_work',
        boardId: null,
        boardName: null,
        workspaceId: null,
        workspaceName: null,
        columnIds: null,
        includeDone: true,
        createdAt: new Date(NOW - 140).toISOString(),
        lastFetchedAt: null,
        pausedAt: new Date(NOW - 10).toISOString(),
      },
    ]);
    const json = JSON.stringify(out);
    for (const secret of [FEED_SECRET, FEED_HASH, 'FEEDPX', '/api/calendar/']) {
      expect(json).not.toContain(secret);
    }
  });

  it('skips invitations for an unverified email', async () => {
    const out = await buildExport(new FakeStore(), { ...caller, emailVerified: false }, NOW);
    expect(out.invitationsWaitingForYou).toEqual([]);
  });
});

describe('exportMyData: archived workspaces (WS-archive-1)', () => {
  it('still exports a membership of an archived workspace', async () => {
    const store = new FakeStore();
    store.archivedAt = at(NOW - 1000);
    const out = await exportMyData(store, caller, NOW);
    expect(personalDataExportSchema.safeParse(out).success).toBe(true);
    expect(out.memberships.map((m) => m.workspaceId)).toEqual(['ws1']);
  });
});

describe('exportMyData: nothing that must stay out', () => {
  async function json() {
    const store = new FakeStore();
    store.notifications = [notification(1)];
    return JSON.stringify(await exportMyData(store, caller, NOW));
  }

  it('has no push token value and no token document id', async () => {
    const s = await json();
    expect(s).not.toContain(TOKEN);
    expect(s).not.toContain(TOKEN_DOC_ID);
    expect(s).not.toContain('"token"');
  });

  it('has no other member email, uid-keyed role or team member list', async () => {
    const s = await json();
    expect(s).not.toContain(OTHER_EMAIL);
    expect(s).not.toContain('memberUids');
    expect(s).not.toContain('invitedBy');
    expect(s).not.toContain('Dana Inviter');
  });

  it('has no admin identity in Inbox messages and none of the admin-only fields', async () => {
    const s = await json();
    expect(s).not.toContain(OTHER_ADMIN_UID);
    expect(s).not.toContain(OTHER_ADMIN_NAME);
    expect(s).not.toContain('casey.png');
    expect(s).not.toContain('adminUnread');
    expect(s).toContain('Site Administrator');
  });

  it('has none of the secrets of API tokens, connected apps, webhooks and incoming hooks', async () => {
    const s = await json();
    for (const secret of [
      API_HASH,
      'atp_SECRET',
      'mcp-refresh-SECRET',
      WEBHOOK_SECRET,
      'SECRET_PATH',
      'token=x',
      INCOMING_URL,
      'INCOMING_SECRET_TOKEN',
      'BODY TEXT',
    ]) {
      expect(s, secret).not.toContain(secret);
    }
  });

  it('only includes threads the caller sent', async () => {
    const out = await buildExport(new FakeStore(), caller, NOW);
    expect(out.inbox.map((t) => t.subject)).toEqual(['An idea']);
  });
});

describe('exportMyData: notifications and the size cap', () => {
  it('keeps the newest 2000 and marks the file truncated', async () => {
    const store = new FakeStore();
    store.notifications = Array.from({ length: 2005 }, (_, i) => notification(i));
    const out = await buildExport(store, caller, NOW);
    expect(out.notifications.items).toHaveLength(2000);
    expect(out.notifications.truncated).toBe(true);
    expect(out.notifications.items[0]!.createdAt).toBe(new Date(NOW).toISOString());
  });

  it('is not truncated at exactly 2000', async () => {
    const store = new FakeStore();
    store.notifications = Array.from({ length: 2000 }, (_, i) => notification(i));
    const out = await buildExport(store, caller, NOW);
    expect(out.notifications.items).toHaveLength(2000);
    expect(out.notifications.truncated).toBe(false);
  });

  it('drops the oldest notifications first when the file would pass 8 MB', async () => {
    const store = new FakeStore();
    const big = 'é'.repeat(100);
    // Snippets are capped by the schema in real data; the export keeps "every stored field".
    store.notifications = Array.from({ length: 2000 }, (_, i) => ({
      ...notification(i),
      data: { ...notification(i).data, snippet: big, filler: 'z'.repeat(5000) },
    }));
    const out = await buildExport(store, caller, NOW);
    const bytes = Buffer.byteLength(JSON.stringify(out), 'utf8');
    expect(bytes).toBeLessThanOrEqual(PERSONAL_DATA_EXPORT_LIMITS.maxBytes);
    expect(out.notifications.truncated).toBe(true);
    expect(out.notifications.items.length).toBeGreaterThan(0);
    expect(out.notifications.items.length).toBeLessThan(2000);
    // The newest ones are the ones kept.
    expect(out.notifications.items[0]!.createdAt).toBe(new Date(NOW).toISOString());
  });

  it('refuses with export-too-large when the rest alone is too big', async () => {
    const store = new FakeStore();
    store.getUser = async () => ({
      displayName: 'Avery Quinn',
      notificationPrefs: { junk: 'x'.repeat(PERSONAL_DATA_EXPORT_LIMITS.maxBytes) },
      createdAt: at(NOW),
    });
    await expect(buildExport(store, caller, NOW)).rejects.toMatchObject({
      code: 'resource-exhausted',
      details: { reason: 'export-too-large' },
    });
  });
});

describe('exportMyData: the 5-minute limit', () => {
  it('lets the first export through and refuses a second within 5 minutes', async () => {
    const store = new FakeStore();
    await exportMyData(store, caller, NOW);
    expect(store.lastExportAt).toBe(NOW);
    const err = await exportMyData(store, caller, NOW + 60_000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpsError);
    expect(err).toMatchObject({
      code: 'resource-exhausted',
      details: { reason: 'export-too-soon', retryAfter: 240 },
    });
    // A refused call does not move the window.
    expect(store.lastExportAt).toBe(NOW);
  });

  it('allows an export exactly 5 minutes later', async () => {
    const store = new FakeStore();
    await exportMyData(store, caller, NOW);
    await expect(exportMyData(store, caller, NOW + 5 * 60_000)).resolves.toBeTruthy();
    expect(store.lastExportAt).toBe(NOW + 5 * 60_000);
  });

  it('does not build anything when the claim fails', async () => {
    const store = new FakeStore();
    store.lastExportAt = NOW - 1000;
    let reads = 0;
    store.getUser = async () => {
      reads += 1;
      return {};
    };
    await expect(exportMyData(store, caller, NOW)).rejects.toBeInstanceOf(HttpsError);
    expect(reads).toBe(0);
  });

  it('decideExportClaim rounds the wait and survives a last export in the future', () => {
    expect(decideExportClaim(null, NOW)).toEqual({ claimed: true });
    expect(decideExportClaim(NOW - 299_999, NOW)).toEqual({ claimed: false, retryAfterMs: 1 });
    expect(decideExportClaim(NOW + 10_000_000, NOW)).toEqual({
      claimed: false,
      retryAfterMs: 300_000,
    });
  });
});

describe('exportMyData: only approved accounts get in', () => {
  const requestFor = (acct?: string) =>
    ({
      auth: { uid: UID, token: { email: 'avery@example.com', ...(acct ? { acct } : {}) } },
      data: {},
    }) as never;

  it('refuses a pending account and a blocked account before any data is read', () => {
    for (const acct of [undefined, 'blocked']) {
      expect(() => actorFromRequest(requestFor(acct))).toThrowError(HttpsError);
      try {
        actorFromRequest(requestFor(acct));
      } catch (e) {
        expect(e).toMatchObject({
          code: 'permission-denied',
          details: { reason: 'account-not-approved' },
        });
      }
    }
  });

  it('refuses a signed-out caller and accepts an approved one', () => {
    expect(() => actorFromRequest({ data: {} } as never)).toThrowError(/Sign in/);
    expect(actorFromRequest(requestFor('approved')).uid).toBe(UID);
  });
});
