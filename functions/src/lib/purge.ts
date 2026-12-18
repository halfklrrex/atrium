/**
 * Minimal abstraction for deletions so the scheduled purge logic can be unit-tested
 * with in-memory fakes.
 */
export interface PurgeTrashStore {
  findDeletedBoards(cutoff: Date): Promise<readonly { id: string }[]>;
  findDeletedItems(cutoff: Date): Promise<readonly { id: string; boardId: string }[]>;
  purgeBoard(id: string): Promise<void>;
  /** Docs with `state == 'deleted'` and `deletedAt <= cutoff`. */
  findDeletedDocs(cutoff: Date): Promise<readonly { id: string }[]>;
  /** Recursively deletes `docs/{id}` (metadata, body, images map, presence). */
  purgeDoc(id: string): Promise<void>;
  deleteItems(items: readonly { id: string; boardId: string }[]): Promise<number>;
  /** Deletes every Storage object whose name starts with `prefix` (always ends with `/`). */
  deleteStoragePrefix(prefix: string): Promise<void>;
  /**
   * WS-archive-1: true when the board's or doc's workspace is archived. Archiving loses nothing, so the
   * trash of an archived workspace is left alone until it is restored (the 30 days then count on).
   */
  isArchived(kind: 'board' | 'doc', id: string): Promise<boolean>;
}

export const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function getThirtyDayCutoff(now = Date.now()): Date {
  return new Date(now - THIRTY_DAYS_MS);
}

/** Keeps the entries for which `drop` is false. */
async function filterAsync<T>(
  list: readonly T[],
  drop: (item: T) => Promise<boolean>,
): Promise<T[]> {
  const out: T[] = [];
  for (const item of list) if (!(await drop(item))) out.push(item);
  return out;
}

/**
 * Purge boards, items and docs whose `state == 'deleted'` and `deletedAt <= cutoff`.
 * Boards are purged recursively (including subcollections).
 * Returns the counts of records purged.
 */
export async function purgeTrashLogic(
  store: PurgeTrashStore,
  cutoff: Date,
): Promise<{ boardsPurged: number; itemsPurged: number; docsPurged: number }> {
  const [foundBoards, foundItems, foundDocs] = await Promise.all([
    store.findDeletedBoards(cutoff),
    store.findDeletedItems(cutoff),
    store.findDeletedDocs(cutoff),
  ]);
  const boardArchived = new Map<string, Promise<boolean>>();
  const archivedBoard = (id: string) => {
    let known = boardArchived.get(id);
    if (!known) boardArchived.set(id, (known = store.isArchived('board', id)));
    return known;
  };
  const deletedBoards = await filterAsync(foundBoards, (b) => archivedBoard(b.id));
  const deletedItems = await filterAsync(foundItems, (i) =>
    i.boardId ? archivedBoard(i.boardId) : Promise.resolve(false),
  );
  const deletedDocs = await filterAsync(foundDocs, (d) => store.isArchived('doc', d.id));

  // Storage goes first: if it fails, the documents stay and the next run retries. An item's prefix
  // covers its files, description images and update/reply attachments; a board's covers all items.
  for (const board of deletedBoards) {
    await store.deleteStoragePrefix(`boards/${board.id}/`);
    await store.purgeBoard(board.id);
  }

  for (const item of deletedItems) {
    if (!item.boardId) continue;
    await store.deleteStoragePrefix(`boards/${item.boardId}/items/${item.id}/`);
  }
  if (deletedItems.length > 0) {
    await store.deleteItems(deletedItems);
  }

  // A doc's prefix covers its images (`docs/{id}/images/...`).
  for (const doc of deletedDocs) {
    await store.deleteStoragePrefix(`docs/${doc.id}/`);
    await store.purgeDoc(doc.id);
  }

  return {
    boardsPurged: deletedBoards.length,
    itemsPurged: deletedItems.length,
    docsPurged: deletedDocs.length,
  };
}

/** Storage for the column-type-change snapshots purge (`boards/{id}/columnSnapshots/{snapshotId}`). */
export interface ColumnSnapshotPurgeStore {
  /** Snapshots whose `expiresAt` (epoch milliseconds) is at or before `nowMs`. */
  findExpiredSnapshots(nowMs: number): Promise<readonly { boardId: string; snapshotId: string }[]>;
  /** Deletes the snapshot document and its chunks. */
  deleteSnapshot(boardId: string, snapshotId: string): Promise<void>;
  /** WS-archive-1: true when the board's workspace is archived; its revert window waits for the restore. */
  isBoardArchived(boardId: string): Promise<boolean>;
}

/** Deletes expired column snapshots (30 days after the type change). Returns how many it removed. */
export async function purgeExpiredColumnSnapshots(
  store: ColumnSnapshotPurgeStore,
  nowMs = Date.now(),
): Promise<number> {
  const expired = await store.findExpiredSnapshots(nowMs);
  const archived = new Map<string, Promise<boolean>>();
  let removed = 0;
  for (const snapshot of expired) {
    let known = archived.get(snapshot.boardId);
    if (!known) archived.set(snapshot.boardId, (known = store.isBoardArchived(snapshot.boardId)));
    if (await known) continue;
    await store.deleteSnapshot(snapshot.boardId, snapshot.snapshotId);
    removed += 1;
  }
  return removed;
}
