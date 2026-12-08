// Service methods: items. Receives the shared helpers of `createService` (see ../service.mjs).
import { columnRegistry, columnsForItem, isColumnValueEmpty } from '@atrium/shared';
import {
  buildItemDoc,
  buildItemPatch,
  positionRightAfter,
  positionBetween,
  ts,
  newDocId,
  positionAfter,
} from '../builders.mjs';
import { McpUserError, assertId } from '../errors.mjs';
import { imageIdsOf } from './images.mjs';
import { findColumn, findGroup, sortedByPosition } from '../refs.mjs';
import { toValidCell } from '../values.mjs';
import {
  MAX_MARKDOWN_CHARS,
  appendDoc,
  docToMarkdown,
  markdownToDoc,
  richNodeTypes,
  toStoredDescription,
} from '../description.mjs';
import { MAX_ITEMS_PER_CALL, MAX_MOVED_SUBITEMS, EDIT_ROLES } from './constants.mjs';
import { memberResolver, resolveMentions } from '../updates.mjs';
import { labelSummary, uniqueColumnTitles } from './shared.mjs';

/** Milliseconds of a stored timestamp (Date, Firestore timestamp or ISO string). */
const millis = (value) =>
  value instanceof Date
    ? value.getTime()
    : typeof value?.toMillis === 'function'
      ? value.toMillis()
      : new Date(value).getTime();

const norm = (text) => String(text).trim().toLowerCase();

/** The label texts a status, dropdown or tags cell shows, or `null` for other types. */
function labelTexts(column, value) {
  const s = column.settings ?? {};
  if (column.type === 'status') {
    const found = (s.labels ?? []).find((l) => l.index === value.index);
    return [found ? found.label : null];
  }
  if (column.type === 'dropdown') {
    return (value.ids ?? []).map((id) => (s.labels ?? []).find((l) => l.id === id)?.label ?? null);
  }
  if (column.type === 'tags') {
    return (value.tag_ids ?? []).map((id) => (s.tags ?? []).find((t) => t.id === id)?.name ?? null);
  }
  return null;
}

/**
 * One cell, source column -> matching target column. Label columns map by label text (a label the
 * target lacks is reported through `drop` and skipped); a vote cell keeps its voters; other types
 * keep their native value. Returns the stored value, or `undefined` when nothing is left.
 */
function mapOneValue(from, to, value, ctx, drop) {
  const texts = labelTexts(from, value);
  if (texts) {
    const known = (
      to.type === 'tags' ? (to.settings?.tags ?? []) : (to.settings?.labels ?? [])
    ).map((l) => norm(l.label ?? l.name));
    const kept = [];
    for (const text of texts) {
      if (text === null) drop('label not found on the source column');
      else if (!known.includes(norm(text))) drop(`label "${text}" not on the target`);
      else kept.push(text);
    }
    if (kept.length === 0) return undefined;
    return toValidCell(to, to.type === 'status' ? kept[0] : kept, ctx);
  }
  if (from.type === 'vote') {
    const result = columnRegistry.validateCell(to, value);
    if (!result.ok) throw new McpUserError(result.message);
    return value;
  }
  return toValidCell(to, value, ctx);
}

/**
 * Runs one entry of a multi-item call and says which entry failed: "Item 12 (\"Name\"): ...". A call
 * with one entry keeps the plain message. The error code is kept.
 */
async function forEntry(index, total, name, run) {
  try {
    return await run();
  } catch (error) {
    if (total > 1 && error instanceof McpUserError) {
      const label = typeof name === 'string' && name ? ` ("${name.slice(0, 40)}")` : '';
      const wrapped = new McpUserError(
        `Item ${index + 1}${label}: ${error.message}`,
        error.code,
        error.hint,
      );
      wrapped.cause = error;
      throw wrapped;
    }
    throw error;
  }
}

export function itemsService(h) {
  const {
    client,
    uid,
    createdVia,
    now,
    loadBoard,
    cellContext,
    assertWritableColumn,
    convertValues,
    assertRequiredKept,
    itemsOf,
    loadItem,
    iso,
    sortedPositions,
    subitemDocs,
    subitemColumnsOf,
    readContext,
    readValues,
    readCell,
    prepareMirrors,
    boardMembers,
    roleOn,
    listWorkspaces,
    withCallCache,
  } = h;

  /**
   * The board an item (or subitem) lives on, for callers that only know the item id (the public API's
   * `GET /items/{id}`). `boardId` is an optional hint that skips the search. Only boards the actor can
   * read are looked at, so an item elsewhere reads exactly like a missing one.
   */
  async function locate({ itemId, boardId }) {
    assertId(itemId, 'itemId');
    const notFound = new McpUserError(
      `Item "${itemId}" was not found in your workspaces.`,
      'not_found',
    );
    const isActive = (doc) => doc && doc.state === 'active';
    if (boardId !== undefined) {
      const loaded = await loadBoard(boardId, 'read');
      const item = await client.getDoc(`boards/${boardId}/items/${itemId}`);
      if (!isActive(item)) throw notFound;
      return { boardId, board: loaded.board, workspaceId: loaded.workspaceId, item };
    }
    const boards = [];
    for (const ws of await listWorkspaces()) {
      for (const row of await client.runQuery('boards', { workspaceId: ws.id })) {
        if (row.data.state === 'active' && (await roleOn(row.data))) boards.push(row);
      }
    }
    for (let i = 0; i < boards.length; i += 10) {
      const chunk = boards.slice(i, i + 10);
      const docs = await Promise.all(
        chunk.map((b) => client.getDoc(`boards/${b.id}/items/${itemId}`)),
      );
      const at = docs.findIndex(isActive);
      if (at >= 0) {
        const row = chunk[at];
        // Role and state were checked above, so the board need not be loaded again.
        return {
          boardId: row.id,
          board: row.data,
          workspaceId: row.data.workspaceId,
          item: docs[at],
        };
      }
    }
    throw notFound;
  }
  const locateItem = async (args) => ({ boardId: (await locate(args)).boardId });

  // ---- shared planners: one item's writes, used by the single tools and the bulk ones -------------

  const notFound = (itemId) =>
    new McpUserError(`Item "${itemId}" was not found on this board.`, 'not_found');
  const assertActive = (itemId, data) => {
    if (!data) throw notFound(itemId);
    if (data.state !== 'active')
      throw new McpUserError(`Item "${itemId}" is ${data.state}.`, 'not_found');
    return data;
  };

  /** What the planners read: a board's item docs, kept in memory and updated as the plan advances. */
  function envOver(getDocs) {
    let index;
    const byId = async () => (index ??= new Map((await getDocs()).map((d) => [d.id, d])));
    return {
      docs: getDocs,
      async item(id) {
        return (await byId()).get(id)?.data ?? null;
      },
      async activeItem(id) {
        assertId(id, 'itemId');
        return assertActive(id, (await byId()).get(id)?.data);
      },
      async subsOf(id) {
        return (await getDocs()).filter((d) => d.data.parentItemId === id);
      },
      async positionsIn(groupId, exceptId) {
        return (await getDocs())
          .filter((d) => d.id !== exceptId && !d.data.parentItemId && d.data.groupId === groupId)
          .map((d) => d.data.position);
      },
      /** Records a move, so the next item of a bulk call sees the new place. */
      async moved(id, groupId, position) {
        const doc = (await byId()).get(id);
        if (doc) {
          doc.data.groupId = groupId;
          if (position !== undefined) doc.data.position = position;
        }
        for (const sub of await this.subsOf(id)) sub.data.groupId = groupId;
      },
      async mark(ids, state) {
        const map = await byId();
        for (const id of ids) if (map.has(id)) map.get(id).data.state = state;
      },
    };
  }
  /** One call's single item: reads the board's items only when a move needs them. */
  function lazyEnv(boardId) {
    let docs;
    return envOver(
      async () =>
        (docs ??= await itemsOf(boardId, ['groupId', 'position', 'parentItemId', 'state'])),
    );
  }
  /** A bulk call: the whole item list is read once. */
  const snapshotEnv = (docs) => ({ ...envOver(async () => docs), lenient: true });
  /** The single state tools read just the item and its subitems. */
  const directEnv = (boardId) => ({
    async item(id) {
      assertId(id, 'itemId');
      return client.getDoc(`boards/${boardId}/items/${id}`);
    },
    async activeItem(id) {
      return assertActive(id, await this.item(id));
    },
    subsOf: (id) => subitemDocs(boardId, id, { active: false }),
    async mark() {},
    async moved() {},
  });

  const COMMIT_CHUNK = 450; // Firestore allows 500 writes per commit; an item's writes are never split.

  function checkBulk(list, what) {
    if (list.length === 0 || list.length > MAX_ITEMS_PER_CALL) {
      throw new McpUserError(`Give between 1 and ${MAX_ITEMS_PER_CALL} ${what} per call.`);
    }
    return list;
  }

  const failureText = (error) =>
    error instanceof McpUserError ? error.message : 'The write failed; try this item again.';

  /** Commits per-item write groups in as few commits as fit; a failing commit is retried item by item. */
  async function commitEntries(entries) {
    const failures = new Map();
    const chunks = [];
    let current = [];
    let size = 0;
    for (const entry of entries) {
      if (size + entry.writes.length > COMMIT_CHUNK && current.length > 0) {
        chunks.push(current);
        current = [];
        size = 0;
      }
      current.push(entry);
      size += entry.writes.length;
    }
    if (current.length > 0) chunks.push(current);
    for (const chunk of chunks) {
      try {
        await client.commit(chunk.flatMap((e) => e.writes));
      } catch (error) {
        if (chunk.length === 1) {
          failures.set(chunk[0].index, failureText(error));
          continue;
        }
        for (const entry of chunk) {
          try {
            await client.commit(entry.writes);
          } catch (inner) {
            failures.set(entry.index, failureText(inner));
          }
        }
      }
    }
    return failures;
  }

  /**
   * Runs `plan(entry)` for each entry, collecting a per-item result: a refused item reports its reason
   * and never stops the others. Without `dryRun` the planned writes are committed at the end.
   */
  const runBulk = (entries, dryRun, plan) =>
    withCallCache(() => runBulkEntries(entries, dryRun, plan));
  async function runBulkEntries(entries, dryRun, plan) {
    const results = new Array(entries.length);
    const toCommit = [];
    const seen = new Set();
    const failedIds = new Set(); // items with no successful result so far (a later move may be anchored to one)
    for (const [index, entry] of entries.entries()) {
      const itemId = entry.itemId;
      try {
        if (seen.has(itemId)) {
          throw new McpUserError(
            `Item "${itemId}" appears twice in this call; give each item once.`,
          );
        }
        seen.add(itemId);
        const { writes, result } = await plan(entry, failedIds);
        results[index] = { index, itemId, ok: true, ...result };
        if (writes.length > 0) toCommit.push({ index, writes });
      } catch (error) {
        if (!(error instanceof McpUserError)) throw error;
        results[index] = { index, itemId, ok: false, error: error.message };
        if (!results.some((r) => r?.itemId === itemId && r.ok)) failedIds.add(itemId);
      }
    }
    if (!dryRun) {
      for (const [index, message] of await commitEntries(toCommit)) {
        results[index] = { index, itemId: entries[index].itemId, ok: false, error: message };
      }
    }
    const failed = results.filter((r) => !r.ok).length;
    return { dryRun, succeeded: results.length - failed, failed, results };
  }

  /** A parent's subitems go out in the same commit as the parent, so their number is capped. */
  function assertFewSubitems(subs, verb) {
    if (subs.length > MAX_MOVED_SUBITEMS) {
      throw new McpUserError(
        `The item has ${subs.length} subitems; ${verb} more than ${MAX_MOVED_SUBITEMS} at once is not supported.`,
      );
    }
  }

  async function planUpdate(loaded, boardId, itemId, item, { name, group, values }, env) {
    const isSub = Boolean(item.parentItemId);
    const columns = columnsForItem(loaded.board, item);
    const cells = await convertValues(loaded, values, columns, { item: { ...item, id: itemId } });
    assertRequiredKept(loaded, columns, item, cells);
    let groupId;
    let position;
    if (group !== undefined && isSub) {
      throw new McpUserError("A subitem stays in its parent's group; move the parent instead.");
    }
    if (group !== undefined) {
      groupId = findGroup(loaded.board, group).id;
      if (groupId !== item.groupId) {
        position = positionAfter(await env.positionsIn(groupId, itemId));
      } else {
        groupId = undefined;
      }
    }
    if (name === undefined && groupId === undefined && Object.keys(cells).length === 0) {
      throw new McpUserError('Nothing to change: give a name, a group or values.');
    }
    const { set, remove } = buildItemPatch({ uid, now: now(), name, groupId, position, cells });
    const writes = [{ op: 'update', path: `boards/${boardId}/items/${itemId}`, set, remove }];
    if (groupId !== undefined) {
      // Subitems follow their parent into the group, like the web's move (rules: same group).
      const followers = await env.subsOf(itemId);
      assertFewSubitems(followers, 'moving');
      for (const sub of followers) {
        writes.push({
          op: 'update',
          path: `boards/${boardId}/items/${sub.id}`,
          set: { groupId, updatedAt: ts(now()), updatedBy: uid },
          remove: [],
        });
      }
      await env.moved(itemId, groupId, position);
    }
    return {
      writes,
      result: {
        id: itemId,
        updated: [...Object.keys(set), ...remove].filter((k) => !k.startsWith('updated')),
      },
    };
  }

  async function planMove(
    loaded,
    boardId,
    itemId,
    item,
    { group, position, beforeItemId, afterItemId },
    env,
  ) {
    const placements = [position, beforeItemId, afterItemId].filter((p) => p !== undefined);
    if (placements.length > 1) {
      throw new McpUserError('Give one of position, beforeItemId or afterItemId, not several.');
    }
    if (position !== undefined && position !== 'first' && position !== 'last') {
      throw new McpUserError('position is "first" or "last".');
    }
    const isSub = Boolean(item.parentItemId);
    if (isSub && group !== undefined) {
      throw new McpUserError("A subitem stays in its parent's group; move the parent instead.");
    }
    const targetGroupId =
      group !== undefined && !isSub ? findGroup(loaded.board, group).id : item.groupId;
    const siblings = (await env.docs())
      .filter(
        (d) =>
          d.id !== itemId &&
          d.data.state === 'active' &&
          (isSub
            ? d.data.parentItemId === item.parentItemId
            : !d.data.parentItemId && d.data.groupId === targetGroupId),
      )
      .sort((a, b) => (a.data.position < b.data.position ? -1 : 1));
    const anchorId = beforeItemId ?? afterItemId;
    let before = null;
    let after = null;
    if (anchorId !== undefined) {
      assertId(anchorId, beforeItemId !== undefined ? 'beforeItemId' : 'afterItemId');
      const at = siblings.findIndex((d) => d.id === anchorId);
      if (at < 0) {
        throw new McpUserError(
          `Item "${anchorId}" is not an active ${isSub ? 'sibling subitem' : 'item of the target group'}.`,
        );
      }
      const edge = beforeItemId !== undefined ? at : at + 1; // index of the first item after the gap
      before = siblings[edge - 1]?.data.position ?? null;
      after = siblings[edge]?.data.position ?? null;
    } else if (position === 'first') {
      after = siblings[0]?.data.position ?? null;
    } else {
      before = siblings.at(-1)?.data.position ?? null;
    }
    const newPosition = positionBetween(before, after);
    const groupChanged = targetGroupId !== item.groupId;
    const writes = [
      {
        op: 'update',
        path: `boards/${boardId}/items/${itemId}`,
        set: {
          ...(groupChanged ? { groupId: targetGroupId } : {}),
          position: newPosition,
          updatedAt: ts(now()),
          updatedBy: uid,
        },
        remove: [],
      },
    ];
    if (groupChanged) {
      // Subitems follow their parent into the group (rules: same group).
      const followers = await env.subsOf(itemId);
      assertFewSubitems(followers, 'moving');
      for (const sub of followers) {
        writes.push({
          op: 'update',
          path: `boards/${boardId}/items/${sub.id}`,
          set: { groupId: targetGroupId, updatedAt: ts(now()), updatedBy: uid },
          remove: [],
        });
      }
    }
    await env.moved(itemId, targetGroupId, newPosition);
    const title = loaded.board.groups.find((g) => g.id === targetGroupId)?.title ?? targetGroupId;
    return {
      writes,
      result: { id: itemId, group: title, position: newPosition, subitemsAlso: writes.length - 1 },
    };
  }

  async function planRestore(loaded, boardId, itemId, env) {
    const item = await env.item(itemId);
    if (!item) throw notFound(itemId);
    if (item.state === 'active') throw new McpUserError(`Item "${itemId}" is already active.`);
    if (!['archived', 'deleted'].includes(item.state)) {
      throw new McpUserError(`Item "${itemId}" is ${item.state} and cannot be restored.`);
    }
    const from = item.state;
    const groups = sortedByPosition(loaded.board.groups);
    let groupId = item.groupId;
    if (item.parentItemId) {
      const parent = await env.item(item.parentItemId);
      if (!parent || parent.state !== 'active') {
        throw new McpUserError('Restore the parent item first; a subitem comes back under it.');
      }
      groupId = parent.groupId;
    } else if (!groups.some((g) => g.id === groupId)) {
      groupId = groups[0].id; // the group was deleted meanwhile
    }
    const restore = (id, extra = {}) => ({
      op: 'update',
      path: `boards/${boardId}/items/${id}`,
      set: { state: 'active', deletedAt: null, updatedAt: now(), updatedBy: uid, ...extra },
    });
    const writes = [restore(itemId, { groupId })];
    if (!item.parentItemId) {
      // Subitems that went away with the parent (same state) come back with it.
      const followers = await env.subsOf(itemId);
      assertFewSubitems(followers, 'restoring');
      for (const sub of followers) {
        if (sub.data.state !== from) continue;
        // A subitem trashed on its own, before the parent, stays in the trash.
        if (from === 'deleted' && sub.data.deletedAt && item.deletedAt) {
          if (millis(sub.data.deletedAt) < millis(item.deletedAt)) continue;
        }
        writes.push(restore(sub.id, { groupId }));
      }
    }
    await env.mark(
      writes.map((w) => w.path.split('/').at(-1)),
      'active',
    );
    // A later subitem in a bulk call reads its parent's group from here.
    if (!item.parentItemId) await env.moved(itemId, groupId);
    return {
      writes,
      result: {
        id: itemId,
        restoredFrom: from,
        group: groups.find((g) => g.id === groupId)?.title ?? groupId,
        subitemsAlso: writes.length - 1,
      },
    };
  }

  async function planState(loaded, boardId, itemId, state, env) {
    if (state === 'active') return planRestore(loaded, boardId, itemId, env);
    if (env.lenient) {
      // A subitem listed after its parent already went with it: that is a success, not a failure.
      const existing = await env.item(itemId);
      if (existing?.parentItemId && existing.state === state) {
        const parent = await env.item(existing.parentItemId);
        if (parent?.state === state) {
          return {
            writes: [],
            result: {
              id: itemId,
              state,
              subitemsAlso: 0,
              note: `already ${state} with its parent`,
            },
          };
        }
      }
    }
    const item = await env.activeItem(itemId);
    const targets = [{ id: itemId }];
    // Subitems follow their parent into the archive or the trash (the web does the same).
    if (!item.parentItemId) {
      const followers = (await env.subsOf(itemId)).filter((d) => d.data.state === 'active');
      assertFewSubitems(followers, 'changing the state of');
      targets.push(...followers);
    }
    await env.mark(
      targets.map((t) => t.id),
      state,
    );
    return {
      writes: targets.map((t) => ({
        op: 'update',
        path: `boards/${boardId}/items/${t.id}`,
        set: {
          state,
          // A subitem trashed on its own is stamped a millisecond earlier than its parent's later
          // trashing, so a restore of the parent can tell it did not go away with it.
          deletedAt:
            state === 'deleted'
              ? item.parentItemId
                ? new Date(now().getTime() - 1)
                : now()
              : null,
          updatedAt: now(),
          updatedBy: uid,
        },
      })),
      result: { id: itemId, state, subitemsAlso: targets.length - 1 },
    };
  }

  return {
    locateItem,
    /** One item or subitem with its cells keyed by column id and by title, subitems nested. */
    async getItem({ itemId, boardId, byTitle = false }) {
      const located = await locate({ itemId, boardId });
      const { board, workspaceId, item } = located;
      const isSub = Boolean(item.parentItemId);
      const columns = columnsForItem(board, item);
      const titles = uniqueColumnTitles(columns);
      const context = await readContext(located.boardId, workspaceId, board.columns);
      const subs = isSub ? [] : await subitemDocs(located.boardId, itemId);
      const doc = { id: itemId, data: item };
      await prepareMirrors(context, [doc, ...subs], board.columns);
      const groupTitle = board.groups.find((g) => g.id === item.groupId)?.title ?? item.groupId;
      const shape = (d, cols) => ({
        id: d.id,
        seq: d.data.seq ?? null,
        name: d.data.name,
        parentItemId: d.data.parentItemId ?? null,
        createdAt: iso(d.data.createdAt),
        updatedAt: iso(d.data.updatedAt),
        ...(byTitle
          ? { values: readValues(context, d, cols, (c) => titles.get(c.id) ?? c.title) }
          : {
              values: readValues(context, d, cols, (c) => c.id),
              valuesByTitle: readValues(context, d, cols, (c) => titles.get(c.id) ?? c.title),
            }),
      });
      return {
        ...shape(doc, columns),
        ...(byTitle
          ? { state: item.state, hasDescription: (item.description ?? null) !== null }
          : {}),
        boardId: located.boardId,
        workspaceId,
        group: { id: item.groupId, title: groupTitle },
        ...(subs.length > 0
          ? { subitems: subs.map((s) => shape(s, subitemColumnsOf(board))) }
          : {}),
      };
    },
    async findItems({
      boardId,
      name,
      group,
      where = [],
      limit = 25,
      offset = 0,
      uniqueTitles = false,
      state = 'active',
    }) {
      const { board } = await loadBoard(boardId, 'read');
      const groupId = group !== undefined ? findGroup(board, group).id : null;
      const filters = where.map((w) => {
        const column = findColumn(board, w.column);
        // Calculated columns match their computed text; mirrors (linked boards) and managed ones can't be filtered yet.
        if (columnRegistry.isServerManaged(column.type) || column.type === 'mirror') {
          throw new McpUserError(
            `Column "${column.title}" is a managed or mirror column, cannot filter on it.`,
          );
        }
        return { column, equals: w.equals };
      });
      const needle = name === undefined ? '' : name.trim().toLowerCase();
      const norm = (v) => String(v).trim().toLowerCase();
      const context = await readContext(boardId, board.workspaceId, board.columns);
      const cellMatches = (column, doc, wanted) => {
        const cell = readCell(context, doc, board.columns, column);
        if (cell === null) return wanted === null;
        if (wanted === null) return false;
        // People cells match a uid or a name (a person's or a team's).
        const options = Array.isArray(cell)
          ? cell.flatMap((entry) =>
              entry !== null && typeof entry === 'object' ? [entry.id, entry.name] : [entry],
            )
          : typeof cell === 'string'
            ? [cell, ...cell.split(',')]
            : [cell];
        return options.some((o) => o !== null && norm(o) === norm(wanted));
      };
      const groupTitle = new Map(board.groups.map((g) => [g.id, g.title]));
      const groupOrder = new Map(sortedByPosition(board.groups).map((g, i) => [g.id, i]));
      // Only the rows in the asked state are read (one equality filter, no composite index).
      const stateDocs = await client.runQuery(`boards/${boardId}/items`, { state });
      const inState = new Set(stateDocs.map((d) => d.id));
      const found = stateDocs
        .filter(
          (d) =>
            // A subitem shows up only when it left alone (its parent is not in the same state), so a
            // trashed item's own subitems do not crowd the list; restoring the parent brings them back.
            (!d.data.parentItemId || (state !== 'active' && !inState.has(d.data.parentItemId))) &&
            (groupId === null || d.data.groupId === groupId) &&
            (needle === '' ||
              String(d.data.name ?? '')
                .toLowerCase()
                .includes(needle)) &&
            filters.every((f) => cellMatches(f.column, d, f.equals)),
        )
        .sort(
          (a, b) =>
            (groupOrder.get(a.data.groupId) ?? Infinity) -
              (groupOrder.get(b.data.groupId) ?? Infinity) ||
            (a.data.groupId < b.data.groupId ? -1 : a.data.groupId > b.data.groupId ? 1 : 0) ||
            (a.data.position < b.data.position ? -1 : a.data.position > b.data.position ? 1 : 0) ||
            (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
        );
      const rowTitles = uniqueTitles ? uniqueColumnTitles(board.columns) : null;
      const pageDocs = found.slice(offset, offset + limit);
      await prepareMirrors(context, pageDocs, board.columns);
      const page = pageDocs.map((d) => ({
        id: d.id,
        seq: d.data.seq ?? null,
        name: d.data.name,
        group: groupTitle.get(d.data.groupId) ?? d.data.groupId,
        ...(state !== 'active' ? { state: d.data.state } : {}),
        ...(d.data.parentItemId ? { parentItemId: d.data.parentItemId } : {}),
        values: readValues(context, d, board.columns, (c) => rowTitles?.get(c.id) ?? c.title),
      }));
      return {
        state,
        ...(context.notes?.length ? { notes: context.notes } : {}),
        total: found.length,
        offset,
        shown: page.length,
        items: page,
        ...(offset + page.length < found.length ? { nextOffset: offset + page.length } : {}),
      };
    },
    async createItems({ boardId, items }) {
      if (items.length === 0 || items.length > MAX_ITEMS_PER_CALL) {
        throw new McpUserError(`Create between 1 and ${MAX_ITEMS_PER_CALL} items per call.`);
      }
      const loaded = await loadBoard(boardId, 'edit');
      const orderedGroups = sortedByPosition(loaded.board.groups);
      const existing = await itemsOf(boardId, ['groupId', 'position', 'parentItemId']);
      // Last position per group, advanced as this call appends to it.
      const last = new Map();
      for (const doc of existing) {
        if (doc.data.parentItemId) continue;
        const prev = last.get(doc.data.groupId);
        if (prev === undefined || doc.data.position > prev)
          last.set(doc.data.groupId, doc.data.position);
      }
      const writes = [];
      const created = [];
      for (const [index, input] of items.entries()) {
        await forEntry(index, items.length, input.name, async () => {
          const group = input.group ? findGroup(loaded.board, input.group) : orderedGroups[0];
          const values = await convertValues(loaded, input.values);
          const position = positionAfter(last.has(group.id) ? [last.get(group.id)] : []);
          last.set(group.id, position);
          const id = newDocId();
          const data = buildItemDoc({
            uid,
            name: input.name,
            groupId: group.id,
            position,
            values,
            now: now(),
            via: createdVia,
          });
          writes.push({
            op: 'set',
            path: `boards/${boardId}/items/${id}`,
            data,
            precondition: { exists: false },
          });
          created.push({ id, name: data.name, group: group.title });
        });
      }
      await client.commit(writes);
      return { created };
    },
    async updateItem({ boardId, itemId, name, group, values }) {
      const loaded = await loadBoard(boardId, 'edit');
      const item = await loadItem(boardId, itemId);
      const { writes, result } = await planUpdate(
        loaded,
        boardId,
        itemId,
        item,
        { name, group, values },
        lazyEnv(boardId),
      );
      await client.commit(writes);
      return result;
    },
    async updateItems({ boardId, items, dryRun = false }) {
      const loaded = await loadBoard(boardId, 'edit');
      const entries = checkBulk(items, 'items');
      const env = snapshotEnv(await itemsOf(boardId));
      return runBulk(entries, dryRun, async (entry) => {
        const item = await env.activeItem(entry.itemId);
        const { writes, result } = await planUpdate(
          loaded,
          boardId,
          entry.itemId,
          item,
          entry,
          env,
        );
        return { writes, result: { updated: result.updated } };
      });
    },
    async restoreItem({ boardId, itemId }) {
      const loaded = await loadBoard(boardId, 'edit');
      const { writes, result } = await planRestore(loaded, boardId, itemId, directEnv(boardId));
      await client.commit(writes);
      return result;
    },
    async moveItem({ boardId, itemId, group, position, beforeItemId, afterItemId }) {
      const loaded = await loadBoard(boardId, 'edit');
      const item = await loadItem(boardId, itemId);
      const { writes, result } = await planMove(
        loaded,
        boardId,
        itemId,
        item,
        { group, position, beforeItemId, afterItemId },
        lazyEnv(boardId),
      );
      await client.commit(writes);
      return result;
    },
    async moveItems({ boardId, moves, dryRun = false }) {
      const loaded = await loadBoard(boardId, 'edit');
      const entries = checkBulk(moves, 'moves');
      const env = snapshotEnv(await itemsOf(boardId));
      return runBulk(entries, dryRun, async (entry, failedIds) => {
        const anchor = entry.beforeItemId ?? entry.afterItemId;
        if (anchor !== undefined && failedIds.has(anchor)) {
          throw new McpUserError(
            `This move is anchored to "${anchor}", whose own move failed earlier in this call, so it was not applied.`,
          );
        }
        const item = await env.activeItem(entry.itemId);
        const { writes, result } = await planMove(loaded, boardId, entry.itemId, item, entry, env);
        const { id: _id, ...rest } = result;
        return { writes, result: rest };
      });
    },
    async getItemDescription({ boardId, itemId }) {
      await loadBoard(boardId, 'view');
      const item = await loadItem(boardId, itemId);
      const description = item.description ?? null;
      return {
        id: itemId,
        name: item.name,
        hasDescription: description !== null,
        markdown: description ? docToMarkdown(description.doc) : '',
        text: description?.text ?? '',
        richNodes: description ? richNodeTypes(description.doc) : [],
        imageIds: description ? imageIdsOf(description.doc) : [],
      };
    },
    async setItemDescription({ boardId, itemId, markdown, mode = 'replace', allowOverwriteRich }) {
      if (markdown.length > MAX_MARKDOWN_CHARS) {
        throw new McpUserError(`The description is over ${MAX_MARKDOWN_CHARS} characters.`);
      }
      const loaded = await loadBoard(boardId, 'edit');
      const item = await loadItem(boardId, itemId);
      const existing = item.description?.doc ?? null;
      const rich = existing ? richNodeTypes(existing) : [];
      let added = markdownToDoc(markdown);
      // @[Name] becomes a mention chip (members who can see the board); the existing description
      // trigger notifies the people newly mentioned.
      if (markdown.includes('@[')) {
        added = resolveMentions(added, memberResolver(await boardMembers(loaded.board), uid)).doc;
      }
      let doc = added;
      if (mode === 'append') {
        doc = appendDoc(existing, added);
      } else if (rich.length > 0 && !allowOverwriteRich) {
        throw new McpUserError(
          `The item's description contains ${rich.join(', ')}, which this tool cannot write back. ` +
            'Use mode "append" to keep it, or pass allowOverwriteRich: true to replace it anyway.',
        );
      }
      const description = toStoredDescription(doc);
      // The web writes the whole `description` value (null when empty); the rules check its shape.
      await client.commit([
        {
          op: 'update',
          path: `boards/${boardId}/items/${itemId}`,
          set: { description, updatedAt: ts(now()), updatedBy: uid },
          remove: [],
        },
      ]);
      return {
        id: itemId,
        mode,
        cleared: description === null,
        chars: description?.text.length ?? 0,
      };
    },
    async setItemState({ boardId, itemId, state }) {
      const loaded = await loadBoard(boardId, 'edit');
      const { writes, result } = await planState(
        loaded,
        boardId,
        itemId,
        state,
        directEnv(boardId),
      );
      await client.commit(writes);
      return result;
    },
    async setItemsState({ boardId, itemIds, state, dryRun = false }) {
      const loaded = await loadBoard(boardId, 'edit');
      const entries = checkBulk(
        itemIds.map((itemId) => ({ itemId })),
        'itemIds',
      );
      const env = snapshotEnv(await itemsOf(boardId));
      return runBulk(entries, dryRun, async (entry) => {
        const { writes, result } = await planState(loaded, boardId, entry.itemId, state, env);
        const { id: _id, ...rest } = result;
        return { writes, result: rest };
      });
    },
    async setVote({ boardId, itemId, column, voted }) {
      const loaded = await loadBoard(boardId, 'edit');
      const item = await loadItem(boardId, itemId);
      const voteColumns = columnsForItem(loaded.board, item).filter((c) => c.type === 'vote');
      let target;
      if (column === undefined) {
        if (voteColumns.length !== 1) {
          const known = voteColumns.map((c) => `"${c.title}"`).join(', ') || 'none';
          throw new McpUserError(
            voteColumns.length === 0
              ? 'This item has no vote column.'
              : `Give column: this item has several vote columns (${known}).`,
          );
        }
        target = voteColumns[0];
      } else {
        target = findColumn({ columns: voteColumns }, column);
      }
      assertWritableColumn(loaded, target);
      const path = `boards/${boardId}/items/${itemId}`;
      for (let attempt = 0; ; attempt += 1) {
        const meta = await client.getDocMeta(path);
        if (!meta || meta.data.state !== 'active') {
          throw new McpUserError(`Item "${itemId}" was not found on this board.`, 'not_found');
        }
        const raw = meta.data.values?.[target.id]?.votersIds;
        const current = Array.isArray(raw) ? raw : [];
        const has = current.includes(uid);
        const result = (votes, changed) => ({
          itemId,
          column: target.title,
          votes,
          voted,
          changed,
        });
        if (has === voted) return result(current.length, false);
        const next = voted ? [...current, uid] : current.filter((u) => u !== uid);
        try {
          await client.commit([
            {
              op: 'update',
              path,
              set: {
                [`values.${target.id}`]: { votersIds: next },
                updatedAt: ts(now()),
                updatedBy: uid,
              },
              remove: [],
              precondition: { updateTime: meta.updateTime },
            },
          ]);
          return result(next.length, true);
        } catch (error) {
          const raced = error?.status === 409 || error?.status === 400;
          if (!raced || attempt >= 1) throw error;
        }
      }
    },
    async listSubitems({ boardId, itemId }) {
      const { board } = await loadBoard(boardId, 'view');
      const parent = await loadItem(boardId, itemId);
      if (parent.parentItemId) throw new McpUserError('A subitem has no subitems of its own.');
      const columns = subitemColumnsOf(board);
      const titles = new Map(columns.map((c) => [c.id, c.title]));
      const subs = await subitemDocs(boardId, itemId);
      const context = await readContext(boardId, board.workspaceId, columns);
      await prepareMirrors(context, subs, columns);
      return {
        ...(context.notes?.length ? { notes: context.notes } : {}),
        itemId,
        columns: sortedByPosition(columns).map((c) => ({
          id: c.id,
          title: c.title,
          type: c.type,
          ...labelSummary(c),
        })),
        subitems: subs.map((d) => ({
          id: d.id,
          seq: d.data.seq ?? null,
          name: d.data.name,
          values: readValues(context, d, columns, (c) => titles.get(c.id)),
        })),
      };
    },
    async createSubitems({ boardId, itemId, subitems }) {
      if (subitems.length === 0 || subitems.length > MAX_ITEMS_PER_CALL) {
        throw new McpUserError(`Create between 1 and ${MAX_ITEMS_PER_CALL} subitems per call.`);
      }
      const loaded = await loadBoard(boardId, 'edit');
      const parent = await loadItem(boardId, itemId);
      if (parent.parentItemId) {
        throw new McpUserError('Subitems are one level deep: pick a top-level item as the parent.');
      }
      const columns = subitemColumnsOf(loaded.board);
      const positions = sortedPositions(await subitemDocs(boardId, itemId, { active: false }));
      const writes = [];
      const created = [];
      for (const [index, input] of subitems.entries()) {
        await forEntry(index, subitems.length, input.name, async () => {
          const values = await convertValues(loaded, input.values, columns, {
            parentItemId: itemId,
          });
          const position = positionAfter(positions);
          positions.push(position);
          const id = newDocId();
          const data = buildItemDoc({
            uid,
            name: input.name,
            groupId: parent.groupId,
            position,
            values,
            now: now(),
            parentItemId: itemId,
            via: createdVia,
          });
          writes.push({
            op: 'set',
            path: `boards/${boardId}/items/${id}`,
            data,
            precondition: { exists: false },
          });
          created.push({ id, name: data.name });
        });
      }
      await client.commit(writes);
      return { created };
    },
    async duplicateItem({ boardId, itemId }) {
      const loaded = await loadBoard(boardId, 'edit');
      const item = await loadItem(boardId, itemId);
      const isSub = Boolean(item.parentItemId);
      const unwritable = (columns) =>
        new Set(
          columns
            .filter(
              (c) =>
                columnRegistry.isDerived(c.type) ||
                columnRegistry.isServerManaged(c.type) ||
                ((loaded.board.columnLocks ?? []).includes(c.id) && loaded.role !== 'owner'),
            )
            .map((c) => c.id),
        );
      const copyValues = (values = {}, columns) => {
        const skip = unwritable(columns);
        return Object.fromEntries(Object.entries(values).filter(([id]) => !skip.has(id)));
      };
      const docs = await itemsOf(boardId);
      const siblings = docs.filter((d) =>
        isSub
          ? d.data.parentItemId === item.parentItemId
          : !d.data.parentItemId && d.data.groupId === item.groupId,
      );
      const position = positionRightAfter(sortedPositions(siblings), item.position);
      const id = newDocId();
      const writes = [
        {
          op: 'set',
          path: `boards/${boardId}/items/${id}`,
          data: buildItemDoc({
            uid,
            name: `${item.name} (copy)`.slice(0, 500),
            groupId: item.groupId,
            position,
            values: copyValues(item.values, columnsForItem(loaded.board, item)),
            now: now(),
            parentItemId: item.parentItemId ?? null,
            via: createdVia,
          }),
          precondition: { exists: false },
        },
      ];
      let subitems = 0;
      if (!isSub) {
        const children = docs
          .filter((d) => d.data.parentItemId === itemId && d.data.state === 'active')
          .sort((a, b) => (a.data.position < b.data.position ? -1 : 1));
        for (const child of children) {
          writes.push({
            op: 'set',
            path: `boards/${boardId}/items/${newDocId()}`,
            data: buildItemDoc({
              uid,
              name: child.data.name,
              groupId: item.groupId,
              position: child.data.position,
              values: copyValues(child.data.values, subitemColumnsOf(loaded.board)),
              now: now(),
              parentItemId: id,
              via: createdVia,
            }),
            precondition: { exists: false },
          });
          subitems += 1;
        }
      }
      await client.commit(writes);
      return { id, name: writes[0].data.name, subitems };
    },
    async moveItemToBoard({
      boardId,
      itemId,
      targetBoardId,
      group,
      dryRun = false,
      allowDataLoss = false,
    }) {
      const source = await loadBoard(boardId, 'edit');
      assertId(targetBoardId, 'targetBoardId');
      if (targetBoardId === boardId) {
        throw new McpUserError('Pick a different board: the item is already on this one.');
      }
      const target = await loadBoard(targetBoardId, 'read');
      // A viewer on the target reads as "not found", like a board outside the memberships.
      if (!EDIT_ROLES.includes(target.role)) {
        throw new McpUserError(
          `Board "${targetBoardId}" was not found in your workspaces.`,
          'not_found',
        );
      }
      if (target.workspaceId !== source.workspaceId) {
        throw new McpUserError("Moving to another workspace isn't supported yet.");
      }
      assertId(itemId, 'itemId');
      const meta = await client.getDocMeta(`boards/${boardId}/items/${itemId}`);
      if (!meta)
        throw new McpUserError(`Item "${itemId}" was not found on this board.`, 'not_found');
      const item = meta.data;
      if (item.state !== 'active')
        throw new McpUserError(`Item "${itemId}" is ${item.state}.`, 'not_found');
      if (item.parentItemId) {
        throw new McpUserError('Move its parent instead: a subitem cannot be moved on its own.');
      }
      const targetGroup = group
        ? findGroup(target.board, group)
        : sortedByPosition(target.board.groups)[0];
      if (!targetGroup) throw new McpUserError('The target board has no groups.');

      const subs = await subitemDocs(boardId, itemId);
      if (subs.length > MAX_MOVED_SUBITEMS) {
        throw new McpUserError(
          `The item has ${subs.length} subitems; moving more than ${MAX_MOVED_SUBITEMS} at once is not supported.`,
        );
      }

      const ctx = await cellContext(target);
      const dropped = [];
      const copied = [];
      const mapValues = (values = {}, fromColumns, toColumns, label) => {
        const cells = {};
        const used = new Set();
        const drop = (column, reason) =>
          dropped.push({ column: label ? `${label}: ${column.title}` : column.title, reason });
        for (const column of fromColumns) {
          const value = values[column.id];
          if (value === undefined || value === null) continue;
          if (columnRegistry.isDerived(column.type)) continue; // nothing is stored
          if (isColumnValueEmpty(column.type, value)) continue;
          if (columnRegistry.isServerManaged(column.type)) {
            drop(column, 'cannot be copied yet');
            continue;
          }
          if (column.type === 'dependency') {
            drop(column, 'points at items of the source board');
            continue;
          }
          let match = toColumns.find((c) => c.id === column.id && c.type === column.type);
          if (!match) {
            const same = toColumns.filter(
              (c) => c.type === column.type && norm(c.title) === norm(column.title),
            );
            if (same.length === 1) match = same[0];
          }
          if (!match) {
            drop(column, 'no matching column');
            continue;
          }
          if (used.has(match.id)) {
            drop(column, 'the matching column is already filled by another column');
            continue;
          }
          if (match.migrating) {
            drop(column, 'the matching column is changing type');
            continue;
          }
          if ((target.board.columnLocks ?? []).includes(match.id) && target.role !== 'owner') {
            drop(column, 'the matching column is locked to board owners');
            continue;
          }
          try {
            const mapped = mapOneValue(column, match, value, ctx, (reason) => drop(column, reason));
            if (mapped === undefined) continue;
            cells[match.id] = mapped;
            used.add(match.id);
            copied.push({
              from: label ? `${label}: ${column.title}` : column.title,
              to: match.title,
            });
          } catch (error) {
            if (!(error instanceof McpUserError)) throw error;
            drop(column, error.message);
          }
        }
        return cells;
      };

      const itemCells = mapValues(
        item.values,
        columnsForItem(source.board, item),
        columnsForItem(target.board, { parentItemId: null }),
      );
      const subCells = subs.map((sub) =>
        mapValues(
          sub.data.values,
          columnsForItem(source.board, sub.data),
          subitemColumnsOf(target.board),
          `subitem "${sub.data.name}"`,
        ),
      );
      if (item.description) dropped.push({ column: 'description', reason: 'not copied' });

      const countUpdates = async (boardItemId, doc) =>
        doc.updatesCount ??
        (await client.listAllDocs(`boards/${boardId}/items/${boardItemId}/updates`)).length;
      let updatesLeft = await countUpdates(itemId, item);
      for (const sub of subs) updatesLeft += await countUpdates(sub.id, sub.data);
      let files = 0;
      for (const [, value] of Object.entries(item.values ?? {})) {
        if (Array.isArray(value?.files)) files += value.files.length;
      }

      const needsAllowDataLoss = dropped.length > 0 || updatesLeft > 0;
      const base = {
        targetBoardId,
        group: targetGroup.title,
        copied,
        dropped,
        subitems: subs.length,
        updatesLeftOnSource: updatesLeft,
        sourceState: 'deleted',
      };
      if (dryRun) {
        return { ...base, newItemId: null, dryRun: true, needsAllowDataLoss };
      }
      if (needsAllowDataLoss && !allowDataLoss) {
        const lines = dropped.map((d) => `${d.column} (${d.reason})`);
        throw new McpUserError(
          'Moving would leave things behind. ' +
            (lines.length ? `Not copied: ${lines.join('; ')}. ` : '') +
            `Files on the item: ${files}. Updates on the item: ${updatesLeft} (they stay with the trashed original). ` +
            'Call again with allowDataLoss: true to move anyway, or dryRun: true to preview.',
        );
      }

      const topLevel = (await itemsOf(targetBoardId, ['groupId', 'position', 'parentItemId']))
        .filter((d) => !d.data.parentItemId && d.data.groupId === targetGroup.id)
        .map((d) => d.data.position);
      const newId = newDocId();
      const writes = [
        {
          op: 'set',
          path: `boards/${targetBoardId}/items/${newId}`,
          data: buildItemDoc({
            uid,
            name: item.name,
            groupId: targetGroup.id,
            position: positionAfter(topLevel),
            values: itemCells,
            now: now(),
            via: createdVia,
          }),
          precondition: { exists: false },
        },
      ];
      subs.forEach((sub, index) => {
        writes.push({
          op: 'set',
          path: `boards/${targetBoardId}/items/${newDocId()}`,
          data: buildItemDoc({
            uid,
            name: sub.data.name,
            groupId: targetGroup.id,
            position: sub.data.position,
            values: subCells[index],
            now: now(),
            parentItemId: newId,
            via: createdVia,
          }),
          precondition: { exists: false },
        });
      });
      for (const [id, updateTime] of [
        [itemId, meta.updateTime],
        ...subs.map((s) => [s.id, s.updateTime]),
      ]) {
        writes.push({
          op: 'update',
          path: `boards/${boardId}/items/${id}`,
          set: { state: 'deleted', deletedAt: now(), updatedAt: now(), updatedBy: uid },
          precondition: { updateTime },
        });
      }
      await client.commit(writes);
      return { ...base, newItemId: newId, dryRun: false, needsAllowDataLoss };
    },
    async getActivity({ boardId, itemId, limit = 30, offset = 0 }) {
      await loadBoard(boardId, 'view');
      if (itemId !== undefined) assertId(itemId, 'itemId');
      const all = (await client.listAllDocs(`boards/${boardId}/activity`))
        .filter(
          (e) => itemId === undefined || e.data.itemId === itemId || e.data.parentItemId === itemId,
        )
        .sort((a, b) => +b.data.createdAt - +a.data.createdAt || (a.id < b.id ? -1 : 1));
      const events = all.slice(offset, offset + limit);
      return {
        total: all.length,
        offset,
        ...(offset + events.length < all.length ? { nextOffset: offset + events.length } : {}),
        events: events.map(({ id, data: e }) => ({
          id,
          at: iso(e.createdAt),
          kind: e.kind,
          actor: e.actorName,
          itemId: e.itemId,
          item: e.itemName,
          column: e.columnTitle,
          group: e.groupTitle,
          from: e.data?.fromText,
          to: e.data?.toText,
          snippet: e.data?.snippet,
        })),
      };
    },
  };
}
