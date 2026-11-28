import { personalDataExportSchema, type PersonalDataExport } from '@atrium/shared';
import { type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import type * as FirebaseAdminAuth from 'firebase-admin/auth';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { Timestamp, doc, getDoc, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestEnv } from './helpers';

/**
 * End to end against the Firestore emulator (GDPR-2 PR 3): the real `exportMyData` handler with the
 * real Admin SDK adapter (queries, field masks, collection groups, the rate-limit transaction). The
 * Auth lookup goes through a fake, because `test:rules` starts no Auth emulator. Runs through
 * `pnpm test:rules`.
 */

vi.mock('firebase-admin/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof FirebaseAdminAuth>()),
  getAuth: () => ({
    getUser: async () => ({
      providerData: [{ providerId: 'google.com' }],
      metadata: {
        creationTime: 'Thu, 01 Jan 2026 00:00:00 GMT',
        lastSignInTime: 'Fri, 27 Nov 2026 00:00:00 GMT',
      },
    }),
  }),
}));

type Callable = { run: (request: CallableRequest<unknown>) => Promise<unknown> };
let exportMyData: Callable;
let env: RulesTestEnvironment;

const ME = 'me1';
const OTHER = 'other1';
const ts = (ms: number) => Timestamp.fromMillis(ms);
const T0 = Date.UTC(2026, 10, 20);

const request = (uid: string, acct: string | undefined): CallableRequest =>
  ({
    data: {},
    auth: {
      uid,
      token: { email: `${uid}@example.com`, email_verified: true, ...(acct ? { acct } : {}) },
    },
    rawRequest: {},
    acceptsStreaming: false,
  }) as unknown as CallableRequest;

const call = (uid = ME, acct: string | null = 'approved') =>
  exportMyData.run(request(uid, acct ?? undefined)) as Promise<PersonalDataExport>;

async function lastExportAt(): Promise<unknown> {
  let value: unknown;
  await env.withSecurityRulesDisabled(async (ctx) => {
    value = (await getDoc(doc(ctx.firestore(), `users/${ME}`))).get('lastExportAt');
  });
  return value;
}

async function seed() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const fs = ctx.firestore();
    const put = (path: string, data: Record<string, unknown>) => setDoc(doc(fs, path), data);
    await put(`users/${ME}`, {
      displayName: 'Avery Quinn',
      email: `${ME}@example.com`,
      photoURL: null,
      timezone: 'Europe/Paris',
      locale: 'en',
      lastWorkspaceId: 'ws1',
      theme: 'dark',
      accountStatus: 'approved',
      createdAt: ts(T0),
      profile: {
        title: 'Mom',
        about: null,
        location: null,
        birthday: null,
        showLocalTime: false,
        updatedAt: ts(T0),
      },
    });
    await put(`users/${OTHER}`, {
      displayName: 'Blake Other',
      email: 'blake.other@example.com',
      createdAt: ts(T0),
    });
    await put('workspaces/ws1', {
      name: 'Family',
      ownerId: ME,
      memberIds: [ME, OTHER],
      roles: { [ME]: 'owner', [OTHER]: 'member' },
    });
    await put(`workspaces/ws1/members/${ME}`, {
      displayName: 'Avery Quinn',
      email: `${ME}@example.com`,
      photoURL: null,
      role: 'owner',
      joinedAt: ts(T0),
      updatedAt: ts(T0),
    });
    await put(`workspaces/ws1/members/${OTHER}`, {
      displayName: 'Blake Other',
      email: 'blake.other@example.com',
      role: 'member',
      joinedAt: ts(T0),
    });
    await put('workspaces/ws1/teams/t1', {
      name: 'Parents',
      memberUids: [ME, OTHER],
      createdBy: ME,
    });
    await put('workspaces/ws2', {
      name: 'Not mine',
      ownerId: OTHER,
      memberIds: [OTHER],
      roles: { [OTHER]: 'owner' },
    });
    await put(`workspaces/ws2/invites/i1`, {
      email: `${ME}@example.com`,
      status: 'pending',
      role: 'member',
      workspaceName: 'Not mine',
      invitedBy: OTHER,
      invitedByName: 'Blake Other',
      createdAt: ts(T0),
      expiresAt: ts(Date.now() + 86_400_000),
    });
    await put(`users/${ME}/favorites/b1`, {
      boardId: 'b1',
      workspaceId: 'ws1',
      addedAt: ts(T0),
      position: 'a0',
    });
    await put(`users/${ME}/recents/b1`, { boardId: 'b1', workspaceId: 'ws1', visitedAt: ts(T0) });
    for (let i = 0; i < 3; i += 1) {
      await put(`users/${ME}/notifications/n${i}`, {
        kind: 'mention',
        actorId: OTHER,
        actorName: 'Blake Other',
        workspaceId: 'ws1',
        boardId: 'b1',
        boardName: 'B',
        itemId: 'i',
        itemName: 'I',
        updateId: null,
        replyId: null,
        columnId: null,
        snippet: `s${i}`,
        createdAt: ts(T0 + i * 1000),
        readAt: null,
      });
    }
    await put(`users/${OTHER}/notifications/nx`, {
      kind: 'mention',
      snippet: 'not mine',
      createdAt: ts(T0),
    });
    await put(`users/${ME}/pushTokens/${'c'.repeat(64)}`, {
      token: 'FCM-SECRET-TOKEN',
      userAgent: 'Safari',
      platform: 'ios',
      createdAt: ts(T0),
      lastSeenAt: ts(T0),
    });
    await put('inbox/th1', {
      senderUid: ME,
      senderEmail: `${ME}@example.com`,
      kind: 'feedback',
      category: 'idea',
      subject: 'Hi',
      status: 'answered',
      adminUnread: true,
      createdAt: ts(T0),
    });
    await put('inbox/th1/messages/m1', {
      seq: 1,
      authorRole: 'sender',
      authorUid: ME,
      authorName: 'Avery Quinn',
      text: 'Hello',
      createdAt: ts(T0),
    });
    await put('inbox/th1/messages/m2', {
      seq: 2,
      authorRole: 'admin',
      authorUid: null,
      authorName: null,
      text: 'Thanks',
      createdAt: ts(T0 + 1),
    });
    await put('inbox/th2', {
      senderUid: OTHER,
      kind: 'feedback',
      subject: 'Not mine',
      status: 'open',
      createdAt: ts(T0),
    });
    await put('inboxNotes/th1', {
      text: 'ADMIN PRIVATE NOTE',
      updatedBy: 'admin1',
      updatedAt: ts(T0),
    });
    await put(`users/${ME}/apiTokens/at1`, {
      name: 'Script',
      prefix: 'atrp_ab',
      scopes: ['read'],
      hash: 'HASHVALUE',
      workspaceIds: null,
      createdAt: ts(T0),
      expiresAt: ts(T0 + 1e9),
      lastUsedAt: null,
      revokedAt: null,
    });
    await put(`users/${ME}/mcpGrants/g1`, {
      clientId: 'c1',
      clientName: 'Claude',
      redirectHost: 'claude.ai',
      scopes: ['atrium:read'],
      createdAt: ts(T0),
      lastUsedAt: ts(T0),
      lastRefreshAt: null,
      revokedAt: null,
    });
    await put('boards/b1', { workspaceId: 'ws1', name: 'Board' });
    await put('boards/b1/webhooks/w1', {
      name: 'Hook',
      url: 'https://hooks.example.org/secret/path',
      events: ['item.created'],
      enabled: true,
      createdBy: ME,
      createdAt: ts(T0),
      consecutiveFailures: 0,
    });
    await put('boards/b1/webhooks/w2', {
      name: 'Theirs',
      url: 'https://x.example.com',
      events: [],
      enabled: true,
      createdBy: OTHER,
      createdAt: ts(T0),
    });
    await put('boards/b1/incomingHooks/h1', {
      name: 'In',
      enabled: true,
      createdBy: ME,
      createdAt: ts(T0),
      lastUsedAt: null,
    });
    await put('boards/b1/incomingHooks/h2', {
      name: 'Theirs in',
      enabled: true,
      createdBy: OTHER,
      createdAt: ts(T0),
      lastUsedAt: null,
    });
    await put('docs/d1', {
      workspaceId: 'ws1',
      name: 'Plans',
      createdBy: ME,
      createdAt: ts(T0),
      accessUids: [ME],
    });
    await put('docs/d2', {
      workspaceId: 'ws1',
      name: 'Theirs',
      createdBy: OTHER,
      createdAt: ts(T0),
      accessUids: [OTHER],
    });
  });
}

beforeAll(async () => {
  process.env.GCLOUD_PROJECT = 'demo-atrium-rules';
  env = await createTestEnv();
  exportMyData = (await import('../../../functions/src/callable/exportMyData'))
    .exportMyData as unknown as Callable;
});
afterAll(async () => {
  await env.cleanup();
});
beforeEach(async () => {
  await env.clearFirestore();
  await seed();
});

describe('exportMyData against the emulator', () => {
  it('returns only the caller data, validated, with nothing secret', async () => {
    const out = await call();
    expect(personalDataExportSchema.safeParse(out).success).toBe(true);
    expect(out.account.uid).toBe(ME);
    expect(out.signIn.providers).toEqual(['google.com']);
    expect(out.memberships.map((m) => [m.workspaceId, m.role])).toEqual([['ws1', 'owner']]);
    expect(out.teams).toEqual([
      { workspaceId: 'ws1', workspaceName: 'Family', teamId: 't1', teamName: 'Parents' },
    ]);
    expect(out.favorites).toHaveLength(1);
    expect(out.recents).toHaveLength(1);
    expect(out.notifications.items.map((n) => n.snippet)).toEqual(['s2', 's1', 's0']);
    expect(out.pushDevices).toEqual([
      {
        platform: 'ios',
        userAgent: 'Safari',
        createdAt: new Date(T0).toISOString(),
        lastSeenAt: new Date(T0).toISOString(),
      },
    ]);
    expect(out.invitationsWaitingForYou.map((i) => i.workspaceName)).toEqual(['Not mine']);
    expect(out.inbox).toHaveLength(1);
    expect(out.inbox[0]!.messages.map((m) => m.from)).toEqual(['you', 'Site Administrator']);
    expect(out.apiTokens.map((t) => t.name)).toEqual(['Script']);
    expect(out.connectedApps.map((a) => a.appName)).toEqual(['Claude']);
    expect(out.webhooks.map((w) => [w.name, w.workspaceId, w.urlHost])).toEqual([
      ['Hook', 'ws1', 'hooks.example.org'],
    ]);
    expect(out.incomingHooks.map((h) => [h.name, h.workspaceId])).toEqual([['In', 'ws1']]);
    expect(out.docs.map((d) => [d.docId, d.workspaceName])).toEqual([['d1', 'Family']]);
    const s = JSON.stringify(out);
    for (const secret of [
      'FCM-SECRET-TOKEN',
      'c'.repeat(64),
      'blake.other@example.com',

      'ADMIN PRIVATE NOTE',
      'HASHVALUE',
      'secret/path',
      'Theirs',

      'adminUnread',
    ]) {
      expect(s, secret).not.toContain(secret);
    }
  });

  it('refuses a second export within 5 minutes with the wait time, and records the first', async () => {
    await call();
    const stored = await lastExportAt();
    expect(stored).toBeTruthy();
    const err = (await call().catch((e: unknown) => e)) as {
      code: string;
      details: { reason: string; retryAfter: number };
    };
    expect(err.code).toBe('resource-exhausted');
    expect(err.details.reason).toBe('export-too-soon');
    expect(err.details.retryAfter).toBeGreaterThan(0);
    expect(err.details.retryAfter).toBeLessThanOrEqual(300);
  });

  it('allows an export again once the last one is older than 5 minutes', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(
        doc(ctx.firestore(), `users/${ME}`),
        { lastExportAt: ts(Date.now() - 6 * 60_000) },
        { merge: true },
      );
    });
    await expect(call()).resolves.toBeTruthy();
  });

  it('refuses pending and blocked accounts, and does not touch lastExportAt', async () => {
    for (const acct of [null, 'blocked']) {
      const err = (await call(ME, acct).catch((e: unknown) => e)) as {
        code: string;
        details: { reason: string };
      };
      expect(err.code).toBe('permission-denied');
      expect(err.details.reason).toBe('account-not-approved');
    }
    const last = await lastExportAt();
    expect(last).toBeUndefined();
  });
});
