import { describe, expect, it } from 'vitest';
import {
  DELETED_USER_NAME,
  PERSONAL_DATA_EXPORT_FORMAT,
  PERSONAL_DATA_EXPORT_VERSION,
  PRIVACY_ERROR_REASONS,
  personalDataExportSchema,
} from './privacy';

const file = {
  format: PERSONAL_DATA_EXPORT_FORMAT,
  version: PERSONAL_DATA_EXPORT_VERSION,
  exportedAt: '2026-11-28T10:00:00.000Z',
  about: 'Your data.',
  account: {
    uid: 'u1',
    googleName: 'Avery Quinn',
    displayNameOverride: null,
    photoVersion: null,
    effectivePhotoURL: null,
    identityChangeTimesMs: [],
    email: 'avery@example.com',
    photoURL: null,
    timezone: 'UTC',
    locale: 'en',
    theme: 'system',
    notificationPrefs: {},
    accountStatus: 'approved',
    createdAt: '2026-11-01T00:00:00.000Z',
    lastWorkspaceId: 'w1',
  },
  signIn: { providers: ['google.com'], createdAt: null, lastSignInAt: null },
  profile: { title: null, about: null, location: null, birthday: null, showLocalTime: false },
  memberships: [
    {
      workspaceId: 'w1',
      workspaceName: 'Team',
      role: 'owner',
      joinedAt: null,
      profileShownToMembers: { displayName: 'Avery Quinn', photoURL: null, email: null },
    },
  ],
  teams: [{ workspaceId: 'w1', workspaceName: 'Team', teamId: 't1', teamName: 'Kids' }],
  favorites: [{ boardId: 'b1', workspaceId: 'w1', addedAt: null }],
  recents: [{ boardId: 'b1', workspaceId: 'w1', visitedAt: null }],
  notifications: { items: [{ kind: 'reply' }], truncated: false },
  pushDevices: [{ platform: 'ios', userAgent: 'Safari', createdAt: null, lastSeenAt: null }],
  invitationsWaitingForYou: [],
  inbox: [
    {
      kind: 'feedback',
      category: 'idea',
      subject: 'Hello',
      status: 'open',
      createdAt: null,
      messages: [{ from: 'you', text: 'Hi', createdAt: null }],
    },
  ],
  apiTokens: [
    {
      name: 'CLI',
      prefix: 'atrp_ab',
      scopes: ['read'],
      createdAt: null,
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
    },
  ],
  connectedApps: [
    {
      appName: 'Assistant',
      scopes: ['atrium:read'],
      createdAt: null,
      lastUsedAt: null,
      revokedAt: null,
    },
  ],
  webhooks: [
    {
      workspaceId: 'w1',
      boardId: 'b1',
      name: 'Hook',
      events: ['*'],
      urlHost: 'example.com',
      enabled: true,
      createdAt: null,
    },
  ],
  incomingHooks: [
    {
      workspaceId: 'w1',
      boardId: 'b1',
      name: 'In',
      enabled: true,
      createdAt: null,
      lastUsedAt: null,
    },
  ],
  docs: [{ docId: 'd1', workspaceId: 'w1', workspaceName: 'Team', title: 'Plan', createdAt: null }],
  calendarFeeds: [
    {
      name: 'Planning',
      kind: 'board' as const,
      boardId: 'b1',
      boardName: 'Roadmap',
      workspaceId: 'w1',
      workspaceName: 'Team',
      columnIds: ['c1'],
      includeDone: false,
      createdAt: null,
      lastFetchedAt: null,
      pausedAt: null,
    },
  ],
  friends: [{ displayName: 'Blake Rivera', since: null }],
  friendRequests: [
    {
      direction: 'sent' as const,
      status: 'pending' as const,
      fromName: null,
      createdAt: null,
      expiresAt: null,
    },
    {
      direction: 'received' as const,
      status: 'pending' as const,
      fromName: 'Casey Moreno',
      createdAt: null,
      expiresAt: null,
    },
  ],
};

describe('personalDataExportSchema', () => {
  it('accepts a full file', () => {
    expect(personalDataExportSchema.safeParse(file).success).toBe(true);
  });

  it('lists friends by name and date only, and requests without any email, picture or uid', () => {
    const bad = (value: unknown) => personalDataExportSchema.safeParse(value).success;
    expect(bad({ ...file, friends: [{ ...file.friends[0], email: 'blake@example.com' }] })).toBe(
      false,
    );
    expect(bad({ ...file, friends: [{ ...file.friends[0], photoURL: null }] })).toBe(false);
    expect(bad({ ...file, friendRequests: [{ ...file.friendRequests[0], toUid: 'u2' }] })).toBe(
      false,
    );
    expect(
      bad({ ...file, friendRequests: [{ ...file.friendRequests[0], status: 'blocked' }] }),
    ).toBe(false);
  });

  it('exports the picture version, the picture people see and the change times', () => {
    const account = {
      ...file.account,
      displayNameOverride: 'Ave',
      photoVersion: 1765281600000,
      effectivePhotoURL: 'https://atrium-workboards.web.app/avatar/u1?v=1765281600000',
      identityChangeTimesMs: [1765281600000],
    };
    expect(personalDataExportSchema.safeParse({ ...file, account }).success).toBe(true);
    // Without the new fields the file is no longer a valid export.
    const { photoVersion: _p, ...missing } = account;
    expect(personalDataExportSchema.safeParse({ ...file, account: missing }).success).toBe(false);
    expect(
      personalDataExportSchema.safeParse({
        ...file,
        account: { ...account, identityChangeTimesMs: ['x'] },
      }).success,
    ).toBe(false);
  });

  it('has every section of the spec and the addendum', () => {
    expect(Object.keys(file).sort()).toEqual(Object.keys(personalDataExportSchema.shape).sort());
  });

  it('refuses secrets: a push token, an API token hash, a webhook secret, an incoming hook URL', () => {
    const bad = (patch: Record<string, unknown>) =>
      personalDataExportSchema.safeParse(patch).success;
    expect(bad({ ...file, pushDevices: [{ ...file.pushDevices[0], token: 't' }] })).toBe(false);
    expect(bad({ ...file, apiTokens: [{ ...file.apiTokens[0], hash: 'h' }] })).toBe(false);
    expect(bad({ ...file, webhooks: [{ ...file.webhooks[0], secret: 's' }] })).toBe(false);
    expect(
      bad({ ...file, webhooks: [{ ...file.webhooks[0], url: 'https://example.com/x' }] }),
    ).toBe(false);
    expect(bad({ ...file, incomingHooks: [{ ...file.incomingHooks[0], url: 'https://x' }] })).toBe(
      false,
    );
  });

  it('refuses a calendar feed secret, prefix, hash or URL', () => {
    const bad = (extra: Record<string, unknown>) =>
      personalDataExportSchema.safeParse({
        ...file,
        calendarFeeds: [{ ...file.calendarFeeds[0], ...extra }],
      }).success;
    expect(bad({})).toBe(true);
    for (const key of ['secret', 'prefix', 'hash', 'url']) expect(bad({ [key]: 'x' })).toBe(false);
  });

  it('refuses another format or version', () => {
    expect(personalDataExportSchema.safeParse({ ...file, version: 2 }).success).toBe(false);
    expect(personalDataExportSchema.safeParse({ ...file, format: 'other' }).success).toBe(false);
  });
});

describe('constants', () => {
  it('names the deleted user and lists the failure reasons', () => {
    expect(DELETED_USER_NAME).toBe('Deleted user');
    for (const reason of [
      'export-too-soon',
      'export-too-large',
      'recent-sign-in',
      'plan-changed',
      'last-site-admin',
    ]) {
      expect(PRIVACY_ERROR_REASONS).toContain(reason);
    }
  });
});
