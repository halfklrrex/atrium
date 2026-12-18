// WS-archive-1 guard: every callable that writes into a workspace calls `assertWorkspaceActive` (or its
// board, doc and dashboard variants) right after it parses its input, and every other callable is
// listed here with the reason it is exempt. A new callable that is in neither list fails the first
// test, so nobody can forget to decide.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as HttpsModule from 'firebase-functions/v2/https';
import type { CallableRequest } from 'firebase-functions/v2/https';

const mocks = vi.hoisted(() => ({
  workspace: vi.fn(),
  board: vi.fn(),
  doc: vi.fn(),
  dashboard: vi.fn(),
  db: vi.fn(),
}));

vi.mock('firebase-functions/v2/https', async (importOriginal) => {
  const actual = await importOriginal<typeof HttpsModule>();
  // `onCall(handler)` and `onCall(options, handler)` both return the handler, so a test can call it.
  return {
    ...actual,
    onCall: (first: unknown, second?: unknown) => (typeof first === 'function' ? first : second),
  };
});
vi.mock('../lib/assert-workspace-active', () => ({
  assertWorkspaceActive: mocks.workspace,
  assertBoardWorkspaceActive: mocks.board,
  assertDocWorkspaceActive: mocks.doc,
  assertDashboardWorkspaceActive: mocks.dashboard,
}));
vi.mock('../lib/admin', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: mocks.db,
}));

const DIR = dirname(fileURLToPath(import.meta.url));

type Kind = 'workspace' | 'board' | 'doc' | 'dashboard';

/** Gated callables: the kind of id the guard gets, that id, and a valid request. */
const GATED: Record<string, { kind: Kind; id: string; data: Record<string, unknown> }> = {
  requestFileUpload: {
    kind: 'board',
    id: 'b1',
    data: {
      boardId: 'b1',
      itemId: 'i1',
      columnId: 'files',
      fileName: 'a.png',
      contentType: 'image/png',
      size: 10,
    },
  },
  finalizeFileUpload: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', itemId: 'i1', columnId: 'files', fileId: 'f1', fileName: 'a.png' },
  },
  deleteFileAttachment: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', itemId: 'i1', columnId: 'files', fileId: 'f1' },
  },
  requestDescriptionImageUpload: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', itemId: 'i1', fileName: 'a.png', contentType: 'image/png', size: 10 },
  },
  finalizeDescriptionImage: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', itemId: 'i1', fileId: 'f1', fileName: 'a.png' },
  },
  requestUpdateAttachmentUpload: {
    kind: 'board',
    id: 'b1',
    data: {
      boardId: 'b1',
      itemId: 'i1',
      updateId: 'u1',
      fileName: 'a.png',
      contentType: 'image/png',
      size: 10,
    },
  },
  finalizeUpdateAttachment: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', itemId: 'i1', updateId: 'u1', fileId: 'f1', fileName: 'a.png' },
  },
  deleteUpdateAttachment: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', itemId: 'i1', updateId: 'u1', fileId: 'f1' },
  },
  requestDocImageUpload: {
    kind: 'doc',
    id: 'd1',
    data: { docId: 'd1', fileName: 'a.png', contentType: 'image/png', size: 10 },
  },
  finalizeDocImage: {
    kind: 'doc',
    id: 'd1',
    data: { docId: 'd1', fileId: 'f1', fileName: 'a.png' },
  },
  clickButton: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', itemId: 'i1', columnId: 'btn' },
  },
  submitForm: { kind: 'board', id: 'b1', data: { boardId: 'b1', viewId: 'v1', answers: {} } },
  changeColumnType: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', columnId: 'c1', scope: 'columns', toType: 'text', toSettings: {} },
  },
  revertColumnType: { kind: 'board', id: 'b1', data: { boardId: 'b1', snapshotId: 's1' } },
  startTimeTracking: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', itemId: 'i1', columnId: 'time' },
  },
  stopTimeTracking: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', itemId: 'i1', columnId: 'time' },
  },
  createInvite: {
    kind: 'workspace',
    id: 'w1',
    data: { workspaceId: 'w1', email: 'sam@example.com', role: 'member' },
  },
  acceptInvite: { kind: 'workspace', id: 'w1', data: { workspaceId: 'w1', inviteId: 'inv1' } },
  changeMemberRole: {
    kind: 'workspace',
    id: 'w1',
    data: { workspaceId: 'w1', uid: 'u2', role: 'member' },
  },
  removeMember: { kind: 'workspace', id: 'w1', data: { workspaceId: 'w1', uid: 'u2' } },
  setBoardAccess: { kind: 'board', id: 'b1', data: { boardId: 'b1', uid: 'u2', role: 'editor' } },
  setBoardKind: { kind: 'board', id: 'b1', data: { boardId: 'b1', kind: 'private' } },
  setDashboardAccess: {
    kind: 'dashboard',
    id: 'dash1',
    data: { dashboardId: 'dash1', kind: 'private' },
  },
  setDocAccess: { kind: 'doc', id: 'd1', data: { docId: 'd1', kind: 'private' } },
  createWebhook: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', name: 'Hook', url: 'https://example.com/hook', events: ['*'] },
  },
  updateWebhook: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', webhookId: 'h1', enabled: false },
  },
  deleteWebhook: { kind: 'board', id: 'b1', data: { boardId: 'b1', webhookId: 'h1' } },
  rotateWebhookSecret: { kind: 'board', id: 'b1', data: { boardId: 'b1', webhookId: 'h1' } },
  testWebhook: { kind: 'board', id: 'b1', data: { boardId: 'b1', webhookId: 'h1' } },
  createIncomingHook: { kind: 'board', id: 'b1', data: { boardId: 'b1', name: 'Orders' } },
  updateIncomingHook: {
    kind: 'board',
    id: 'b1',
    data: { boardId: 'b1', hookId: 'h1', enabled: false },
  },
  deleteIncomingHook: { kind: 'board', id: 'b1', data: { boardId: 'b1', hookId: 'h1' } },
  rotateIncomingHookSecret: { kind: 'board', id: 'b1', data: { boardId: 'b1', hookId: 'h1' } },
};

/** Callables that never call the guard, each with the reason. */
const EXEMPT: Record<string, string> = {
  setWorkspaceArchived: 'restoring is how an archived workspace comes back',
  deleteWorkspace: 'an archived workspace stays deletable (D5)',
  deleteAccount: 'account deletion and its plan must work whatever the workspaces look like (D5)',
  exportMyData: 'an archived workspace stays exportable (D5)',
  leaveWorkspace: 'people can always walk away',
  leaveBoard: 'people can always walk away',
  revokeInvite: 'acceptInvite is gated, so a pending invite is inert; revoking only shrinks access',
  declineInvite: "the invitee's own answer; it writes nothing the workspace shows",
  bootstrapUser: 'account level: creates the personal workspace and the member copy of the profile',
  getFileDownloadUrl: 'read only (signed download URL)',
  getDescriptionImageUrl: 'read only (signed download URL)',
  getDocImageUrl: 'read only (signed download URL)',
  getUpdateAttachmentUrl: 'read only (signed download URL)',
  listBoardUpdateFiles: 'read only',
  getForm: 'read only (the public form description)',
  getInviteStatus: 'read only',
  listMyInvites: 'read only',
  listWebhookDeliveries: 'read only',
  mcpAuthRequestInfo: 'account level (connector consent screen), writes nothing in a workspace',
  mcpAuthorize: 'account level (connector grant); the MCP service refuses archived writes itself',
  revokeMcpGrant: 'account level',
  createApiToken: 'account level; the API refuses archived writes itself',
  revokeApiToken: 'account level',
  manageCalendarFeed: 'account level feed settings, read only for the workspace',
  setMyProfile: "the person's own profile, not workspace content",
  updateMyIdentity: "the person's own identity, not workspace content",
  sendFriendRequest: 'account level',
  respondFriendRequest: 'account level',
  cancelFriendRequest: 'account level',
  removeFriend: 'account level',
  sendInboxMessage: 'account level',
  manageInboxThread: 'admin inbox, account level',
  setAccountStatus: 'admin, account level',
  listAccounts: 'admin, account level',
};

const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => f.slice(0, -3));

const HELPER: Record<Kind, string> = {
  workspace: 'assertWorkspaceActive',
  board: 'assertBoardWorkspaceActive',
  doc: 'assertDocWorkspaceActive',
  dashboard: 'assertDashboardWorkspaceActive',
};

const request = (data: unknown) =>
  ({
    data,
    auth: {
      uid: 'u1',
      token: { email: 'avery@example.com', email_verified: true, acct: 'approved' },
    },
  }) as unknown as CallableRequest;

const archivedError = Object.assign(new Error('archived'), {
  code: 'failed-precondition',
  details: { reason: 'workspace-archived' },
});

describe('every callable is classified', () => {
  it('lists each callable as gated or exempt, and nothing stale', () => {
    const classified = new Set([...Object.keys(GATED), ...Object.keys(EXEMPT)]);
    expect(files.filter((f) => !classified.has(f))).toEqual([]);
    expect([...classified].filter((f) => !files.includes(f))).toEqual([]);
    expect(Object.keys(GATED).filter((f) => f in EXEMPT)).toEqual([]);
  });

  it.each(Object.entries(GATED))('%s calls its guard in the source', (file, spec) => {
    const source = readFileSync(join(DIR, `${file}.ts`), 'utf8');
    expect(source).toContain(`await ${HELPER[spec.kind]}(`);
  });

  it.each(Object.keys(EXEMPT))('%s does not call a guard', (file) => {
    const source = readFileSync(join(DIR, `${file}.ts`), 'utf8');
    expect(source).not.toMatch(/assert(Board|Doc|Dashboard)?WorkspaceActive/);
  });
});

describe('gated callables', () => {
  beforeEach(() => {
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.db.mockImplementation(() => {
      throw new Error('REACHED');
    });
  });

  it.each(Object.entries(GATED))(
    '%s refuses an archived workspace before it touches the database',
    async (file, spec) => {
      mocks[spec.kind].mockRejectedValue(archivedError);
      const handler = ((await import(`./${file}`)) as Record<string, unknown>)[file] as (
        request: CallableRequest,
      ) => Promise<unknown>;
      await expect(handler(request(spec.data))).rejects.toMatchObject({
        details: { reason: 'workspace-archived' },
      });
      expect(mocks[spec.kind]).toHaveBeenCalledWith(spec.id);
      expect(mocks.db).not.toHaveBeenCalled();
    },
  );

  it.each(Object.entries(GATED))(
    '%s goes on to its work when the workspace is active',
    async (file, spec) => {
      mocks[spec.kind].mockResolvedValue(undefined);
      const handler = ((await import(`./${file}`)) as Record<string, unknown>)[file] as (
        request: CallableRequest,
      ) => Promise<unknown>;
      await expect(handler(request(spec.data))).rejects.toThrow('REACHED');
      expect(mocks[spec.kind]).toHaveBeenCalledWith(spec.id);
    },
  );
});
