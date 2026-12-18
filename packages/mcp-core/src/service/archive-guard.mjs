// WS-archive-1: an archived workspace is read-only. This is the one choke point of the connector
// (and the public API, which shares the service): every write method of the service is listed here
// with how to find the workspace it changes, and `guardArchivedWrites` wraps it so it refuses before
// anything is read for the write or written. Reads are never listed. A test enumerates every method
// of the service and fails when one is in neither `WRITE_GUARDS` nor `OPEN_METHODS`, so a new write
// cannot ship without a decision.
//
// - The refusal only reaches members of the workspace. A caller who is not a member (or is outside
//   the token's workspace filter) gets the method's own "not found", so a foreign workspace's archive
//   state is never revealed.
// - The workspace document is read fresh on every guarded call (not from the membership cache), so a
//   fresh archive bites at once.
// - Naming an archived workspace for a read still works; only changes are refused.
import { McpUserError } from '../errors.mjs';

export const ARCHIVED_MESSAGE =
  'This workspace is archived and read-only. Restore it to make changes.';
export const ARCHIVED_HINT = 'The workspace owner can bring it back with atrium_restore_workspace.';

/** How a write method names the workspace it changes. */
export const WRITE_GUARDS = {
  // by `boardId`
  addGroup: 'board',
  renameGroup: 'board',
  deleteGroup: 'board',
  reorderGroups: 'board',
  addColumn: 'board',
  updateColumnSettings: 'board',
  renameColumn: 'board',
  deleteColumn: 'board',
  reorderColumns: 'board',
  setColumnLock: 'board',
  editLabels: 'board',
  renameBoard: 'board',
  setBoardState: 'board',
  changeColumnType: 'board',
  revertColumnType: 'board',
  clickButton: 'board',
  startTimeTracking: 'board',
  stopTimeTracking: 'board',
  uploadFile: 'board',
  deleteFile: 'board',
  createItems: 'board',
  updateItem: 'board',
  updateItems: 'board',
  restoreItem: 'board',
  moveItem: 'board',
  moveItems: 'board',
  setItemDescription: 'board',
  setItemState: 'board',
  setItemsState: 'board',
  setVote: 'board',
  createSubitems: 'board',
  duplicateItem: 'board',
  addUpdate: 'board',
  addReply: 'board',
  editUpdate: 'board',
  deleteUpdate: 'board',
  setUpdateLike: 'board',
  createView: 'board',
  updateView: 'board',
  deleteView: 'board',
  createAutomation: 'board',
  updateAutomation: 'board',
  setAutomationEnabled: 'board',
  deleteAutomation: 'board',
  // both the source (`boardId`) and the target (`targetBoardId`) board
  moveItemToBoard: 'boards',
  // by `workspaceId` (when it is left out, the call resolves to an active workspace by itself)
  createBoard: 'workspace',
  createDoc: 'workspace',
  createDashboard: 'workspace',
  createTeam: 'workspace',
  updateTeam: 'workspace',
  deleteTeam: 'workspace',
  // by `docId` / `dashboardId`
  writeDoc: 'doc',
  renameDoc: 'doc',
  deleteDoc: 'doc',
  restoreDoc: 'doc',
  updateDashboard: 'dashboard',
  deleteDashboard: 'dashboard',
  restoreDashboard: 'dashboard',
  // by `target` + `id`
  setAccess: 'access',
};

/**
 * Methods that stay open on an archived workspace: every read, the per-user notification state, the
 * idempotency bookkeeping, and the two tools that archive and restore (restoring is how an archived
 * workspace comes back).
 */
export const OPEN_METHODS = new Set([
  'listWorkspaces',
  'listBoards',
  'getBoard',
  'listTemplates',
  'listDashboards',
  'getDashboard',
  'listDocs',
  'getDoc',
  'listFiles',
  'getFileLink',
  'getImage',
  'getItem',
  'findItems',
  'locateItem',
  'getItemDescription',
  'listSubitems',
  'getActivity',
  'listUpdates',
  'listMembers',
  'findMember',
  'listTeams',
  'myWork',
  'calendarFeedBoard',
  'search',
  'listNotifications',
  'markNotificationsRead',
  'listViews',
  'getViewItems',
  'listAutomations',
  'listAutomationRuns',
  'runIdempotent',
  'verify',
  'setWorkspaceArchived',
]);

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const COLLECTION_OF = { board: 'boards', doc: 'docs', dashboard: 'dashboards' };

const archivedError = () => new McpUserError(ARCHIVED_MESSAGE, 'conflict', ARCHIVED_HINT);

export function guardArchivedWrites(api, { client, uid, outsideFilter }) {
  /** Throws when `workspaceId` is archived and the caller is a member of it. */
  async function assertWorkspaceActive(workspaceId) {
    if (typeof workspaceId !== 'string' || !ID.test(workspaceId)) return;
    if (outsideFilter(workspaceId)) return;
    const ws = await client.getDoc(`workspaces/${workspaceId}`);
    if (!ws || !(ws.memberIds ?? []).includes(uid)) return;
    if (ws.archivedAt !== undefined && ws.archivedAt !== null) throw archivedError();
  }

  async function assertEntityActive(kind, id) {
    if (typeof id !== 'string' || !ID.test(id)) return;
    const entity = await client.getDoc(`${COLLECTION_OF[kind]}/${id}`);
    if (entity) await assertWorkspaceActive(entity.workspaceId);
  }

  const check = {
    board: (args) => assertEntityActive('board', args?.boardId),
    boards: async (args) => {
      await assertEntityActive('board', args?.boardId);
      await assertEntityActive('board', args?.targetBoardId);
    },
    workspace: (args) => assertWorkspaceActive(args?.workspaceId),
    doc: (args) => assertEntityActive('doc', args?.docId),
    dashboard: (args) => assertEntityActive('dashboard', args?.dashboardId),
    access: (args) =>
      COLLECTION_OF[args?.target] ? assertEntityActive(args.target, args?.id) : undefined,
  };

  const guarded = { ...api };
  for (const [method, kind] of Object.entries(WRITE_GUARDS)) {
    const original = api[method];
    if (typeof original !== 'function') continue;
    guarded[method] = async (args, ...rest) => {
      await check[kind](args);
      return original(args, ...rest);
    };
  }
  return guarded;
}
