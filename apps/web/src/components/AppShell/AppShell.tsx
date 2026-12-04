import { useEffect } from 'react';
import { useAuth } from '../../auth/auth-context';
import { useMembersStore } from '../../data/members-store';
import { useInvitesStore } from '../membership/invites-store';
import { Outlet, useNavigate } from 'react-router';
import { useItemViewStore } from '../item-view/item-view-store';
import { Sidebar } from '../Sidebar/Sidebar';
import { ToastHost } from '../ToastHost';
import { useScrollLock } from '../../lib/useScrollLock';
import styles from './AppShell.module.css';
import { DialogHost } from '../dialogs/DialogHost';
import { OfflineNotice } from '../OfflineNotice';
import { NotificationsPanel } from './NotificationsPanel';
import { ItemCardDrawer } from '../item-card/ItemCardDrawer';
import { TopBar } from './TopBar';
import { useCurrentWorkspace } from './useCurrentWorkspace';
import { useSearchShortcut } from './useSearchShortcut';
import { usePrinting } from '../../lib/use-printing';
import { useUiStore } from './ui-store';
import { useAccountThemeSync } from '../../theme/account-theme';
import { useIsDrawerLayout } from '../../lib/use-media-query';

/**
 * Authenticated layout, modelled on monday's shell: a top bar on the app background, and below it
 * one rounded surface that holds the sidebar and the routed page.
 */
export function AppShell() {
  const sidebarOpen = useUiStore((s) => s.sidebarOpen);
  useScrollLock(sidebarOpen);
  const setSidebarOpen = useUiStore((s) => s.setSidebarOpen);
  // Growing past the drawer breakpoint (rotating a tablet) must not leave the drawer state open.
  const drawerLayout = useIsDrawerLayout();
  useEffect(() => {
    if (!drawerLayout) setSidebarOpen(false);
  }, [drawerLayout, setSidebarOpen]);
  // The row's open icon lives outside React; it navigates through the router registered here.
  const navigate = useNavigate();
  useEffect(() => {
    useItemViewStore.getState().setNavigate((to, options) => void navigate(to, options));
    return () => useItemViewStore.getState().setNavigate(null);
  }, [navigate]);

  // Avatars and people cells resolve names against the workspace being shown.
  const { workspace } = useCurrentWorkspace();
  const workspaceId = workspace?.id ?? null;
  useEffect(() => {
    useMembersStore.getState().setActiveWorkspaceId(workspaceId);
  }, [workspaceId]);

  // Pending invitations are fetched once per session, right after bootstrap.
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  useEffect(() => {
    if (uid) void useInvitesStore.getState().load(uid);
  }, [uid]);

  // An enabled push device refreshes `lastSeenAt` at most once a day (PWA-4). Best effort.
  useEffect(() => {
    if (!uid) return;
    void (async () => {
      try {
        const [{ refreshPushLastSeen }, { pushDeps }] = await Promise.all([
          import('../../lib/push'),
          import('../../lib/push-runtime'),
        ]);
        await refreshPushLastSeen(pushDeps, uid);
      } catch {
        // Push is optional.
      }
    })();
  }, [uid]);

  // The theme follows the account across devices (the device keeps a cache for the first paint).
  useAccountThemeSync(uid ?? undefined);

  useSearchShortcut();
  // Subscribes the app to print events: the light theme and the fit-to-page scale apply to every page.
  usePrinting();

  return (
    <div className={styles.shell} data-print="reset">
      <OfflineNotice />
      <TopBar />
      <div className={styles.surface} data-print="reset">
        <Sidebar />
        {sidebarOpen ? (
          <button
            type="button"
            className={styles.scrim}
            data-print="hide"
            aria-label="Close navigation"
            onClick={() => setSidebarOpen(false)}
          />
        ) : null}
        <main className={styles.content} id="main-content" data-print="reset">
          <Outlet />
        </main>
      </div>
      <NotificationsPanel />
      <DialogHost />
      <ToastHost />
      <ItemCardDrawer />
    </div>
  );
}
