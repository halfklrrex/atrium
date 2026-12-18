import { useMemo } from 'react';
import { useMatch } from 'react-router';
import { useAuth } from '../../auth/auth-context';
import {
  splitWorkspaces,
  useBoard,
  useDashboard,
  useDocMeta,
  useWorkspaces,
  type WorkspaceDoc,
} from '../../data';
import { idFromSlugParam } from '../../lib/paths';

/**
 * The workspace the shell is showing: the one in the URL (workspace page, or the board's workspace),
 * else the last one the user opened, else their first. Always one of "my workspaces" or `null`.
 * An archived workspace is only ever shown when the URL (or the board's workspace) asks for it:
 * the fallbacks and the returned `workspaces` list skip archived ones.
 */
export function useCurrentWorkspace(): {
  workspace: WorkspaceDoc | null;
  workspaces: WorkspaceDoc[];
  loading: boolean;
  error: Error | null;
} {
  const { user, lastWorkspaceId } = useAuth();
  const { data: allWorkspaces, loading, error } = useWorkspaces(user?.uid ?? null);
  const workspaces = useMemo(() => splitWorkspaces(allWorkspaces).active, [allWorkspaces]);
  const workspaceMatch = useMatch('/workspaces/:workspaceId');
  const boardMatch = useMatch('/boards/:boardId/*');
  const docMatch = useMatch('/docs/:docId');
  const dashboardMatch = useMatch('/dashboards/:dashboardId');
  const { data: board } = useBoard(idFromSlugParam(boardMatch?.params.boardId) || undefined);

  const { data: doc } = useDocMeta(idFromSlugParam(docMatch?.params.docId) || undefined);
  const { data: dashboard } = useDashboard(
    idFromSlugParam(dashboardMatch?.params.dashboardId) || undefined,
  );

  const requestedId =
    (idFromSlugParam(workspaceMatch?.params.workspaceId) || undefined) ??
    board?.workspaceId ??
    doc?.workspaceId ??
    dashboard?.workspaceId;
  const workspace =
    (requestedId ? allWorkspaces.find((w) => w.id === requestedId) : undefined) ??
    workspaces.find((w) => w.id === lastWorkspaceId) ??
    workspaces[0] ??
    null;
  return { workspace, workspaces, loading, error };
}
