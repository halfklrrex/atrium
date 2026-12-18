import { McpUserError } from '@atrium/mcp-core';
import { HttpsError } from 'firebase-functions/v2/https';
import { describe, expect, it } from 'vitest';
import { WORKSPACE_ARCHIVED_MESSAGE, workspaceArchivedError } from '../lib/workspace-archive';
import { createServerOps } from './server-ops';

/** Every guarded op must refuse an archived workspace before it touches any store. */
function setup(
  archivedKinds: Array<'board' | 'doc' | 'dashboard'> = ['board', 'doc', 'dashboard'],
) {
  const touched: string[] = [];
  const refuse = (kind: 'board' | 'doc' | 'dashboard') => async () => {
    if (archivedKinds.includes(kind)) throw workspaceArchivedError();
  };
  const boom = async () => {
    touched.push('store');
    throw new Error('the store must not be reached');
  };
  const ops = createServerOps({
    archive: { board: refuse('board'), doc: refuse('doc'), dashboard: refuse('dashboard') },
    setWorkspaceArchived: async (_uid, data) => {
      const { archived } = data as { archived: boolean };
      return { ok: true, archived };
    },
    runTransaction: boom as never,
    bucket: {} as never,
    putObject: boom,
    readObject: async () => null,
    runSharing: boom as never,
    columnTypeStore: new Proxy({}, { get: () => boom }) as never,
    runColumnActions: boom as never,
    clickButton: boom as never,
  });
  return { ops, touched };
}

const board = { uid: 'u1', boardId: 'b1' };
const item = { ...board, itemId: 'i1', columnId: 'c1' };

describe('archived workspaces in the server ops', () => {
  const cases: Array<[string, (ops: ReturnType<typeof setup>['ops']) => Promise<unknown>]> = [
    [
      'changeColumnType',
      (o) => o.changeColumnType({ ...board, columnId: 'c1', toType: 'text', toSettings: {} }),
    ],
    ['revertColumnType', (o) => o.revertColumnType({ ...board, snapshotId: 's1' })],
    ['clickButton', (o) => o.clickButton(item)],
    ['startTimeTracking', (o) => o.startTimeTracking(item)],
    ['stopTimeTracking', (o) => o.stopTimeTracking(item)],
    [
      'setAccess (board)',
      (o) => o.setAccess({ uid: 'u1', target: 'board', id: 'b1', kind: 'private' }),
    ],
    ['setAccess (doc)', (o) => o.setAccess({ uid: 'u1', target: 'doc', id: 'd1', kind: 'main' })],
    [
      'setAccess (dashboard)',
      (o) => o.setAccess({ uid: 'u1', target: 'dashboard', id: 'x1', kind: 'main' }),
    ],
    [
      'uploadFile',
      (o) =>
        o.uploadFile({
          ...item,
          name: 'a.txt',
          contentType: 'text/plain',
          bytes: new Uint8Array([1]),
        }),
    ],
    ['deleteFile', (o) => o.deleteFile({ ...item, fileId: 'f1' })],
    [
      'deleteFile (update attachment)',
      (o) => o.deleteFile({ ...item, fileId: 'f1', updateId: 'u1' }),
    ],
  ];

  for (const [name, run] of cases) {
    it(`${name} is refused with the archived message and writes nothing`, async () => {
      const { ops, touched } = setup();
      const error = await run(ops).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(McpUserError);
      expect((error as McpUserError).message).toBe(WORKSPACE_ARCHIVED_MESSAGE);
      expect(touched).toEqual([]);
    });
  }

  it('lets an active workspace through to the callables code', async () => {
    const { ops, touched } = setup([]);
    await expect(ops.clickButton(item)).rejects.toThrow('the store must not be reached');
    expect(touched).toEqual(['store']);
  });
});

describe('setWorkspaceArchived op', () => {
  it('returns the archived flag the callable logic decided', async () => {
    const { ops } = setup();
    expect(
      await ops.setWorkspaceArchived({ uid: 'u1', workspaceId: 'w1', archived: true }),
    ).toEqual({
      archived: true,
    });
  });

  it('turns the callable refusals into messages for the caller', async () => {
    const mk = (error: HttpsError) =>
      createServerOps({
        archive: { board: async () => {}, doc: async () => {}, dashboard: async () => {} },
        setWorkspaceArchived: async () => {
          throw error;
        },
      } as never);
    const denied = mk(new HttpsError('permission-denied', 'Only the owner can archive.'));
    await expect(
      denied.setWorkspaceArchived({ uid: 'u2', workspaceId: 'w1', archived: true }),
    ).rejects.toThrow('Only the owner can archive.');
    const limited = mk(new HttpsError('resource-exhausted', 'Too many requests.'));
    await expect(
      limited.setWorkspaceArchived({ uid: 'u2', workspaceId: 'w1', archived: true }),
    ).rejects.toBeInstanceOf(McpUserError);
    const broken = mk(new HttpsError('internal', 'boom'));
    await expect(
      broken.setWorkspaceArchived({ uid: 'u2', workspaceId: 'w1', archived: true }),
    ).rejects.not.toBeInstanceOf(McpUserError);
  });
});
