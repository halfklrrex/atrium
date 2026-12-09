import { Button } from '@vibe/core';
import { UserAvatar } from '../UserAvatar';
import styles from './FriendPickList.module.css';

export interface FriendPick {
  uid: string;
  name: string;
  email: string;
  photoURL: string | null;
  /** Already invited or added: shown with a label instead of the button. */
  done: boolean;
}

/**
 * "Friends not in this workspace" (FRIENDS-1): one row per friend with a one-click action. The caller
 * decides who is listed and what the action does (it reuses the dialog's own invite or add flow).
 */
export function FriendPickList({
  title,
  friends,
  actionLabel,
  doneLabel,
  busy,
  onAction,
}: {
  title: string;
  friends: readonly FriendPick[];
  actionLabel: string;
  doneLabel: string;
  busy: boolean;
  onAction: (friend: FriendPick) => void;
}) {
  if (friends.length === 0) return null;
  return (
    <section className={styles.section} aria-label={title}>
      <h3 className={styles.title}>{title}</h3>
      <ul className={styles.list}>
        {friends.map((friend) => (
          <li key={friend.uid} className={styles.row}>
            <UserAvatar
              uid={friend.uid}
              name={friend.name}
              photoURL={friend.photoURL}
              size="medium"
            />
            <div className={styles.names}>
              <span className={styles.name}>{friend.name}</span>
              <span className={styles.email}>{friend.email}</span>
            </div>
            {friend.done ? (
              <span className={styles.done}>{doneLabel}</span>
            ) : (
              <Button
                kind="secondary"
                size="medium"
                className={styles.tap}
                disabled={busy}
                aria-label={`${actionLabel} ${friend.name}`}
                onClick={() => onAction(friend)}
              >
                {actionLabel}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
