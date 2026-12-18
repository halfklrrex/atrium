import { describe, expect, it } from 'vitest';
import {
  getThirtyDayCutoff,
  purgeExpiredColumnSnapshots,
  purgeTrashLogic,
  THIRTY_DAYS_MS,
  type PurgeTrashStore,
} from './purge';

describe('purgeTrashLogic', () => {
  it('computes 30-day cutoff properly', () => {
    const fixedNow = 1700000000000;
    const cutoff = getThirtyDayCutoff(fixedNow);
    expect(cutoff.getTime()).toBe(fixedNow - THIRTY_DAYS_MS);
  });

  it('purges boards recursively and deletes items past the cutoff', async () => {
    const deletedItemsList = [
      { id: 'item-1', boardId: 'board-1' },
      { id: 'item-2', boardId: 'board-2' },
    ];
    const deletedBoardsList = [{ id: 'board-old' }];

    const purgedBoards: string[] = [];
    const deletedItems: string[] = [];
    const prefixes: string[] = [];

    const mockStore: PurgeTrashStore = {
      findDeletedBoards: async () => deletedBoardsList,
      findDeletedItems: async () => deletedItemsList,
      purgeBoard: async (id) => {
        purgedBoards.push(id);
      },
      findDeletedDocs: async () => [],
      purgeDoc: async () => {},
      deleteItems: async (items) => {
        deletedItems.push(...items.map((it) => it.id));
        return items.length;
      },
      deleteStoragePrefix: async (prefix) => {
        prefixes.push(prefix);
      },
      isArchived: async () => false,
    };

    const cutoff = new Date();
    const result = await purgeTrashLogic(mockStore, cutoff);

    expect(result.boardsPurged).toBe(1);
    expect(result.itemsPurged).toBe(2);
    expect(purgedBoards).toEqual(['board-old']);
    expect(deletedItems).toEqual(['item-1', 'item-2']);
    // Storage is cleared per board and per item: the item prefix covers files/, description/ and
    // updates/ (update and reply attachments).
    expect(prefixes).toEqual([
      'boards/board-old/',
      'boards/board-1/items/item-1/',
      'boards/board-2/items/item-2/',
    ]);
  });

  it('clears the Storage prefix before deleting documents, and keeps the documents when Storage fails', async () => {
    const order: string[] = [];
    const store: PurgeTrashStore = {
      findDeletedBoards: async () => [],
      findDeletedItems: async () => [{ id: 'i1', boardId: 'b1' }],
      purgeBoard: async () => {},
      findDeletedDocs: async () => [],
      purgeDoc: async () => {},
      deleteItems: async () => {
        order.push('docs');
        return 1;
      },
      deleteStoragePrefix: async (prefix) => {
        order.push(prefix);
        throw new Error('storage down');
      },
      isArchived: async () => false,
    };
    await expect(purgeTrashLogic(store, new Date())).rejects.toThrow('storage down');
    expect(order).toEqual(['boards/b1/items/i1/']);
  });

  it('skips delete when nothing is past the cutoff', async () => {
    let calledPurgeBoard = false;
    let calledDeleteItems = false;
    const mockStore: PurgeTrashStore = {
      findDeletedBoards: async () => [],
      findDeletedItems: async () => [],
      purgeBoard: async () => {
        calledPurgeBoard = true;
      },
      findDeletedDocs: async () => [],
      purgeDoc: async () => {},
      deleteItems: async () => {
        calledDeleteItems = true;
        return 0;
      },
      deleteStoragePrefix: async () => {},
      isArchived: async () => false,
    };

    const result = await purgeTrashLogic(mockStore, new Date());
    expect(result.boardsPurged).toBe(0);
    expect(result.itemsPurged).toBe(0);
    expect(calledPurgeBoard).toBe(false);
    expect(calledDeleteItems).toBe(false);
  });
});

describe('purgeTrashLogic: docs', () => {
  it('clears the doc Storage prefix, then recursively deletes each expired doc', async () => {
    const order: string[] = [];
    const cutoffs: Date[] = [];
    const store: PurgeTrashStore = {
      findDeletedBoards: async () => [],
      findDeletedItems: async () => [],
      purgeBoard: async () => {},
      findDeletedDocs: async (cutoff) => {
        cutoffs.push(cutoff);
        return [{ id: 'doc-1' }, { id: 'doc-2' }];
      },
      purgeDoc: async (id) => {
        order.push(`purge:${id}`);
      },
      deleteItems: async () => 0,
      deleteStoragePrefix: async (prefix) => {
        order.push(prefix);
      },
      isArchived: async () => false,
    };
    const cutoff = new Date();
    const result = await purgeTrashLogic(store, cutoff);
    expect(result).toEqual({ boardsPurged: 0, itemsPurged: 0, docsPurged: 2 });
    expect(cutoffs).toEqual([cutoff]);
    expect(order).toEqual(['docs/doc-1/', 'purge:doc-1', 'docs/doc-2/', 'purge:doc-2']);
  });

  it('keeps the doc when Storage fails, so the next run retries', async () => {
    const purged: string[] = [];
    const store: PurgeTrashStore = {
      findDeletedBoards: async () => [],
      findDeletedItems: async () => [],
      purgeBoard: async () => {},
      findDeletedDocs: async () => [{ id: 'doc-1' }],
      purgeDoc: async (id) => {
        purged.push(id);
      },
      deleteItems: async () => 0,
      deleteStoragePrefix: async () => {
        throw new Error('storage down');
      },
      isArchived: async () => false,
    };
    await expect(purgeTrashLogic(store, new Date())).rejects.toThrow('storage down');
    expect(purged).toEqual([]);
  });
});

describe('purgeExpiredColumnSnapshots', () => {
  it('deletes exactly the snapshots the store reports as expired', async () => {
    const deleted: string[] = [];
    const seenNow: number[] = [];
    const count = await purgeExpiredColumnSnapshots(
      {
        findExpiredSnapshots: async (nowMs) => {
          seenNow.push(nowMs);
          return [
            { boardId: 'b1', snapshotId: 's1' },
            { boardId: 'b2', snapshotId: 's2' },
          ];
        },
        deleteSnapshot: async (boardId, snapshotId) => {
          deleted.push(`${boardId}/${snapshotId}`);
        },
        isBoardArchived: async () => false,
      },
      123,
    );
    expect(count).toBe(2);
    expect(seenNow).toEqual([123]);
    expect(deleted).toEqual(['b1/s1', 'b2/s2']);
  });

  it('does nothing when no snapshot has expired', async () => {
    let deletes = 0;
    const count = await purgeExpiredColumnSnapshots({
      findExpiredSnapshots: async () => [],
      deleteSnapshot: async () => {
        deletes += 1;
      },
      isBoardArchived: async () => false,
    });
    expect(count).toBe(0);
    expect(deletes).toBe(0);
  });
});

describe('archived workspaces (WS-archive-1)', () => {
  it('leaves the trash of an archived workspace alone and purges the rest', async () => {
    const purged: string[] = [];
    const items: string[] = [];
    const docs: string[] = [];
    const prefixes: string[] = [];
    const asked: string[] = [];
    const archived = new Set(['board:b-arch', 'doc:d-arch']);
    const store: PurgeTrashStore = {
      findDeletedBoards: async () => [{ id: 'b-arch' }, { id: 'b-live' }],
      findDeletedItems: async () => [
        { id: 'i1', boardId: 'b-arch' },
        { id: 'i2', boardId: 'b-live' },
        { id: 'i3', boardId: 'b-arch' },
      ],
      findDeletedDocs: async () => [{ id: 'd-arch' }, { id: 'd-live' }],
      purgeBoard: async (id) => void purged.push(id),
      purgeDoc: async (id) => void docs.push(id),
      deleteItems: async (list) => {
        items.push(...list.map((i) => i.id));
        return list.length;
      },
      deleteStoragePrefix: async (prefix) => void prefixes.push(prefix),
      isArchived: async (kind, id) => {
        asked.push(`${kind}:${id}`);
        return archived.has(`${kind}:${id}`);
      },
    };
    const result = await purgeTrashLogic(store, new Date());
    expect(result).toEqual({ boardsPurged: 1, itemsPurged: 1, docsPurged: 1 });
    expect(purged).toEqual(['b-live']);
    expect(items).toEqual(['i2']);
    expect(docs).toEqual(['d-live']);
    expect(prefixes).toEqual(['boards/b-live/', 'boards/b-live/items/i2/', 'docs/d-live/']);
    // One lookup per board, however many items it has.
    expect(asked.filter((a) => a === 'board:b-arch')).toHaveLength(1);
  });

  it('keeps the column snapshots of an archived workspace, so the revert window waits', async () => {
    const deleted: string[] = [];
    const count = await purgeExpiredColumnSnapshots({
      findExpiredSnapshots: async () => [
        { boardId: 'b-arch', snapshotId: 's1' },
        { boardId: 'b-live', snapshotId: 's2' },
        { boardId: 'b-arch', snapshotId: 's3' },
      ],
      deleteSnapshot: async (boardId, snapshotId) => void deleted.push(`${boardId}/${snapshotId}`),
      isBoardArchived: async (boardId) => boardId === 'b-arch',
    });
    expect(count).toBe(1);
    expect(deleted).toEqual(['b-live/s2']);
  });
});
