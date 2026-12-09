import { Avatar, Menu, MenuButton, MenuDivider, MenuItem, MenuTitle } from '@vibe/core';
import { Check, Feedback, Inbox, Info, LogOut, Settings, Team } from '@vibe/icons';
import { useNavigate } from 'react-router';
import { useAuth } from '../../auth/auth-context';
import { useIsSiteAdmin } from '../../auth/useIsSiteAdmin';
import { useInboxUnreadCount } from '../../data/inbox';
import { useMyIdentity } from '../../data/my-identity';
import { formatInboxCount } from '../../pages/admin/inbox';
import { THEME_OPTIONS, useThemeStore } from '../../theme/theme';
import { useUiStore } from './ui-store';

/** Your picture (the one you set, else Google's), or initials when there is none. */
function AccountAvatar() {
  const { name, photoURL } = useMyIdentity();
  if (photoURL) {
    return <Avatar type="img" src={photoURL} size="small" aria-label={name} />;
  }
  const initials = name
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <Avatar
      type="text"
      text={initials}
      size="small"
      backgroundColor="bright-blue"
      aria-label={name}
    />
  );
}

/** Avatar button with theme switcher and sign-out. */
export function UserMenu() {
  const { user, signOut } = useAuth();
  const preference = useThemeStore((s) => s.preference);
  const setPreference = useThemeStore((s) => s.setPreference);
  const openDialog = useUiStore((s) => s.openDialog);
  const { name } = useMyIdentity();
  const isSiteAdmin = useIsSiteAdmin();
  const { count: inboxUnread } = useInboxUnreadCount(isSiteAdmin);
  const navigate = useNavigate();

  return (
    <MenuButton
      component={AccountAvatar}
      aria-label={`Account menu for ${name}`}
      closeMenuOnItemClick
    >
      <Menu id="account-menu" size="medium">
        <MenuTitle caption={user?.email ?? name} />
        <MenuItem title="Settings" icon={Settings} onClick={() => void navigate('/settings')} />
        <MenuDivider />
        <MenuTitle caption="Theme" />
        {THEME_OPTIONS.map(({ value, label }) => (
          <MenuItem
            key={value}
            title={label}
            icon={preference === value ? Check : undefined}
            onClick={() => setPreference(value)}
          />
        ))}
        <MenuDivider />
        <MenuItem
          title="Send feedback"
          icon={Feedback}
          onClick={() => openDialog({ type: 'feedback' })}
        />
        <MenuItem title="My feedback" icon={Inbox} onClick={() => void navigate('/feedback')} />
        <MenuItem title="About Atrium" icon={Info} onClick={() => openDialog({ type: 'about' })} />
        {isSiteAdmin ? (
          <MenuItem
            title={inboxUnread > 0 ? `Site admin (${formatInboxCount(inboxUnread)})` : 'Site admin'}
            icon={Team}
            onClick={() => void navigate('/admin')}
          />
        ) : null}
        <MenuItem title="Sign out" icon={LogOut} onClick={() => void signOut()} />
      </Menu>
    </MenuButton>
  );
}
