import { inviteEmailSchema } from '@atrium/shared';
import { Button, TextField } from '@vibe/core';
import { useMemo, useState } from 'react';
import { useAuth } from '../../auth/auth-context';
import { ConfirmDialog } from '../../components/board-table/ConfirmDialog';
import { describeExpiry } from '../../components/membership/roles';
import { showToast } from '../../components/toast-store';
import { UserAvatar } from '../../components/UserAvatar';
import { useFriendRequests, useFriends } from '../../data/friends';
import type { FriendDoc } from '../../data/model';
import { describeCallableError, friendCalls } from '../../lib/callables';
import styles from './FriendsCard.module.css';
import { SettingsCard } from './SettingsCard';

/** Shown after every send, whatever the email is: it never says whether the person has an account. */
export const REQUEST_SENT_MESSAGE = 'Request sent if that person has an account.';

const COULD_NOT_SEND = 'Could not send the request. Check your connection and try again.';

/**
 * Settings > Profile > Friends (FRIENDS-1): ask someone by email, answer requests, see what is still
 * waiting and remove friends. Everything shown comes from live listeners; the callables only write.
 */
export function FriendsCard() {
  const { user } = useAuth();
  const uid = user?.uid;
  const friends = useFriends(uid);
  const friendEmails = useMemo(() => friends.data.map((f) => f.email), [friends.data]);
  const requests = useFriendRequests(uid, friendEmails);

  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<FriendDoc | null>(null);

  const parsed = inviteEmailSchema.safeParse(email);
  const loading = friends.loading || requests.loading;
  const failed = friends.error ?? requests.error;
  const { incoming, sent: waiting } = requests.data;
  const empty = friends.data.length === 0 && incoming.length === 0 && waiting.length === 0;

  const send = async () => {
    if (!parsed.success || sending) return;
    setSending(true);
    setSendError(null);
    setSent(false);
    try {
      await friendCalls.send({ email: parsed.data });
      setEmail('');
      setSent(true);
    } catch (e) {
      setSendError(describeCallableError(e, COULD_NOT_SEND));
    } finally {
      setSending(false);
    }
  };

  const act = async (id: string, task: () => Promise<unknown>, failure: string) => {
    if (busyId) return;
    setBusyId(id);
    setRowError(null);
    try {
      await task();
    } catch (e) {
      setRowError(describeCallableError(e, failure));
    } finally {
      setBusyId(null);
    }
  };

  const respond = (requestId: string, accept: boolean) =>
    act(
      requestId,
      async () => {
        await friendCalls.respond({ requestId, accept });
        if (accept) showToast('Friend added.', { type: 'positive' });
      },
      accept ? 'Could not accept the request.' : 'Could not decline the request.',
    );

  return (
    <SettingsCard title="Friends">
      <div className={styles.body}>
        <form
          className={styles.sendForm}
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <div className={styles.emailField}>
            <TextField
              title=""
              inputAriaLabel="Friend's email"
              placeholder="Friend's email"
              type="email"
              size="large"
              value={email}
              onChange={(value: string) => {
                setEmail(value);
                setSent(false);
              }}
            />
          </div>
          <Button
            type="submit"
            kind="primary"
            size="large"
            className={styles.tap}
            loading={sending}
            disabled={!parsed.success || sending}
          >
            Send request
          </Button>
        </form>
        <p className={styles.note}>They&apos;ll see your name, picture and email if they accept.</p>
        {sent ? (
          <p className={styles.confirmation} role="status">
            {REQUEST_SENT_MESSAGE}
          </p>
        ) : null}
        {sendError ? (
          <p className={styles.error} role="alert">
            {sendError}
          </p>
        ) : null}

        {loading ? (
          <div className={styles.skeleton} aria-busy="true" aria-label="Loading friends">
            <div className={styles.skeletonRow} />
            <div className={styles.skeletonRow} />
            <div className={styles.skeletonRow} />
          </div>
        ) : failed ? (
          <p className={styles.error} role="alert">
            Could not load your friends.
          </p>
        ) : empty ? (
          <div className={styles.empty}>
            <span className={styles.emptyTitle}>No friends yet</span>
            <span className={styles.note}>
              Friends you add show up here, ready to invite to boards.
            </span>
          </div>
        ) : (
          <>
            {incoming.length > 0 ? (
              <section className={styles.section} aria-label="Requests">
                <h4 className={styles.sectionTitle}>Requests ({incoming.length})</h4>
                <ul className={styles.list}>
                  {incoming.map((r) => (
                    <li key={r.id} className={styles.row}>
                      <div className={styles.who}>
                        <UserAvatar uid={r.fromUid} name={r.fromName} photoURL={r.fromPhotoURL} />
                        <div className={styles.names}>
                          <span className={styles.name}>{r.fromName}</span>
                        </div>
                      </div>
                      <div className={styles.actions}>
                        <Button
                          kind="primary"
                          size="medium"
                          className={styles.tap}
                          disabled={busyId !== null}
                          loading={busyId === r.id}
                          aria-label={`Accept ${r.fromName}`}
                          onClick={() => void respond(r.id, true)}
                        >
                          Accept
                        </Button>
                        <Button
                          kind="tertiary"
                          size="medium"
                          className={styles.tap}
                          disabled={busyId !== null}
                          aria-label={`Decline ${r.fromName}`}
                          onClick={() => void respond(r.id, false)}
                        >
                          Decline
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {waiting.length > 0 ? (
              <section className={styles.sectionSpaced} aria-label="Sent">
                <h4 className={styles.sectionTitle}>Sent ({waiting.length})</h4>
                <ul className={styles.list}>
                  {waiting.map((r) => (
                    <li key={r.id} className={styles.row}>
                      <div className={styles.who}>
                        <UserAvatar uid={r.id} name={r.toEmail} photoURL={null} />
                        <div className={styles.names}>
                          <span className={styles.name}>{r.toEmail}</span>
                          <span className={styles.meta}>
                            Pending,{' '}
                            {describeExpiry(r.expiresAt.toMillis()).replace(/^Expires/, 'expires')}
                          </span>
                        </div>
                      </div>
                      <div className={styles.actions}>
                        <Button
                          kind="tertiary"
                          size="medium"
                          className={styles.tap}
                          disabled={busyId !== null}
                          loading={busyId === r.id}
                          aria-label={`Cancel request to ${r.toEmail}`}
                          onClick={() =>
                            void act(
                              r.id,
                              () => friendCalls.cancel({ key: r.id }),
                              'Could not cancel the request.',
                            )
                          }
                        >
                          Cancel
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {friends.data.length > 0 ? (
              <section className={styles.sectionSpaced} aria-label="Your friends">
                <h4 className={styles.sectionTitle}>Your friends ({friends.data.length})</h4>
                <ul className={styles.list}>
                  {friends.data.map((f) => (
                    <li key={f.id} className={styles.row}>
                      <div className={styles.who}>
                        <UserAvatar uid={f.id} name={f.displayName} photoURL={f.photoURL} />
                        <div className={styles.names}>
                          <span className={styles.name}>{f.displayName}</span>
                          <span className={styles.meta}>{f.email}</span>
                        </div>
                      </div>
                      <div className={styles.actions}>
                        <Button
                          kind="tertiary"
                          color="negative"
                          size="medium"
                          className={styles.tap}
                          disabled={busyId !== null}
                          aria-label={`Remove ${f.displayName}`}
                          onClick={() => setRemoving(f)}
                        >
                          Remove
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}

        {rowError ? (
          <p className={styles.error} role="alert">
            {rowError}
          </p>
        ) : null}
      </div>

      {removing ? (
        <ConfirmDialog
          title={`Remove ${removing.displayName}?`}
          message="They won't be told. Boards and workspaces you already share stay as they are."
          confirmLabel="Remove"
          onConfirm={() =>
            act(
              removing.id,
              () => friendCalls.remove({ friendUid: removing.id }),
              'Could not remove the friend.',
            )
          }
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </SettingsCard>
  );
}
