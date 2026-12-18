import { db } from './admin';
import { adminWorkspaceArchiveReader } from './admin-workspace-archive';
import {
  assertEntityWorkspaceActiveWith,
  assertWorkspaceActiveWith,
  isEntityWorkspaceArchivedWith,
} from './workspace-archive';

/**
 * The guard every Admin SDK writer calls (WS-archive-1, D4), bound to the named database. It throws
 * `HttpsError('failed-precondition')` with reason `workspace-archived`. Never call it from
 * `deleteWorkspace`, `deleteAccount`, the data export, `leaveWorkspace` or `leaveBoard` (D5).
 */
export const assertWorkspaceActive = (workspaceId: string): Promise<void> =>
  assertWorkspaceActiveWith(adminWorkspaceArchiveReader(db()), workspaceId);

/** For callables keyed by a board id (items, files, hooks, forms, columns, access). */
export const assertBoardWorkspaceActive = (boardId: string): Promise<void> =>
  assertEntityWorkspaceActiveWith(adminWorkspaceArchiveReader(db()), 'board', boardId);

export const assertDocWorkspaceActive = (docId: string): Promise<void> =>
  assertEntityWorkspaceActiveWith(adminWorkspaceArchiveReader(db()), 'doc', docId);

export const assertDashboardWorkspaceActive = (dashboardId: string): Promise<void> =>
  assertEntityWorkspaceActiveWith(adminWorkspaceArchiveReader(db()), 'dashboard', dashboardId);

/** For triggers, jobs and the HTTP routes, which refuse in their own way instead of throwing. */
export const isBoardWorkspaceArchived = (boardId: string): Promise<boolean> =>
  isEntityWorkspaceArchivedWith(adminWorkspaceArchiveReader(db()), 'board', boardId);
