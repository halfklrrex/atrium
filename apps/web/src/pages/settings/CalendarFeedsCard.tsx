import { CALENDAR_FEED_MAX_PER_USER, type ManageCalendarFeedRequest } from '@atrium/shared';
import { Button, Label, Tooltip } from '@vibe/core';
import { useId, useMemo, useState } from 'react';
import { useAuth } from '../../auth/auth-context';
import { ConfirmDialog } from '../../components/board-table/ConfirmDialog';
import { CalendarFeedDialog } from '../../components/calendar-feeds/CalendarFeedDialog';
import { CalendarFeedLinkDialog } from '../../components/calendar-feeds/CalendarFeedLinkDialog';
import {
  UNAVAILABLE_TEXT,
  classifyFeedError,
  describeCoverage,
  describeFeedFailure,
  describeUsage,
  type FeedAction,
} from '../../components/calendar-feeds/calendar-feeds';
import { useBoardsByIds, useCalendarFeeds, type CalendarFeedDoc } from '../../data';
import { calendarFeedCalls } from '../../lib/callables';
import styles from './Settings.module.css';
import { SettingsCard } from './SettingsCard';

type Confirming = { kind: 'reset' | 'delete' | 'resume'; feed: CalendarFeedDoc };
type Revealed = { title: string; feedName: string; url: string; webcalUrl: string };

const RESET_MESSAGE = 'The old link stops working. Anyone with it loses access.';
const DELETE_MESSAGE = 'Calendar apps that use this link stop updating.';
const RESUME_MESSAGE =
  'Resuming turns the old calendar link back on. If you are not sure who has the link, use Reset link instead: it gives you a new one and stops the old one.';
const LIMIT_TEXT = `You can have up to ${CALENDAR_FEED_MAX_PER_USER} calendar feeds. Delete one to add another.`;

/** Settings > Account: calendar subscription feeds for Apple, Google and Outlook calendars (CAL-1). */
export function CalendarFeedsCard() {
  const { user } = useAuth();
  const { data: feeds, loading, error } = useCalendarFeeds(user?.uid);
  const boardIds = useMemo(() => feeds.flatMap((f) => (f.boardId ? [f.boardId] : [])), [feeds]);
  const { boards } = useBoardsByIds(boardIds);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<CalendarFeedDoc | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  const atLimit = feeds.length >= CALENDAR_FEED_MAX_PER_USER;
  const reason = unavailable ? UNAVAILABLE_TEXT : atLimit ? LIMIT_TEXT : null;
  const reasonId = useId();

  const run = async (action: FeedAction, request: ManageCalendarFeedRequest) => {
    setFailure(null);
    try {
      return await calendarFeedCalls.manage(request);
    } catch (e) {
      const result = classifyFeedError(e, action);
      if (result.kind === 'unavailable') setUnavailable(true);
      else setFailure(describeFeedFailure(result, action));
      return null;
    }
  };

  const confirm = async ({ kind, feed }: Confirming) => {
    if (kind === 'delete') {
      await run('delete', { action: 'delete', feedId: feed.id });
    } else if (kind === 'resume') {
      await run('update', { action: 'update', feedId: feed.id, resume: true });
    } else {
      const result = await run('reset', { action: 'reset', feedId: feed.id });
      if (result?.url && result.webcalUrl) {
        setRevealed({
          title: 'Your new link',
          feedName: feed.name,
          url: result.url,
          webcalUrl: result.webcalUrl,
        });
      }
    }
  };

  const newFeed = (
    <Button
      kind="secondary"
      size="small"
      disabled={atLimit || unavailable}
      onClick={() => setCreating(true)}
    >
      New feed
    </Button>
  );

  return (
    <SettingsCard
      title="Calendar feeds"
      headerEnd={
        reason ? (
          // A disabled button cannot take focus, so a focusable wrapper carries the reason for
          // keyboard and screen reader users (the tooltip shows it on hover and focus).
          <Tooltip content={reason}>
            <span tabIndex={0} role="group" aria-label="New feed" aria-describedby={reasonId}>
              {newFeed}
              <span id={reasonId} className={styles.srOnly}>
                {reason}
              </span>
            </span>
          </Tooltip>
        ) : (
          newFeed
        )
      }
    >
      {unavailable ? (
        <p className={styles.rowValue} role="status">
          {UNAVAILABLE_TEXT}
        </p>
      ) : null}
      {loading ? null : error ? (
        <p className={styles.rowValue} role="alert">
          Could not load your calendar feeds.
        </p>
      ) : feeds.length === 0 ? (
        <p className={styles.rowValue}>
          No calendar feeds. Create one to see your dates in Apple, Google or Outlook Calendar.
        </p>
      ) : (
        <ul className={styles.rows}>
          {feeds.map((feed) => {
            const board = feed.boardId ? (boards[feed.boardId] ?? null) : null;
            const paused = feed.pausedAt !== null;
            return (
              <li key={feed.id} className={styles.row}>
                <span className={styles.rowText}>
                  <span className={styles.rowTitle}>
                    {feed.name}
                    {paused ? (
                      <>
                        {' '}
                        <Label text="Paused" color="dark-orange" kind="line" size="small" />
                      </>
                    ) : null}
                  </span>
                  <span className={styles.rowValue}>
                    {describeCoverage(feed, board)} · {describeUsage(feed)}
                  </span>
                  <span className={styles.rowMeta}>Link key {feed.prefix}…</span>
                </span>
                <span className={styles.rowActions}>
                  {paused ? (
                    <Button
                      kind="secondary"
                      size="small"
                      aria-label={`Resume ${feed.name}`}
                      onClick={() => setConfirming({ kind: 'resume', feed })}
                    >
                      Resume
                    </Button>
                  ) : (
                    <Button
                      kind="tertiary"
                      size="small"
                      aria-label={`Edit ${feed.name}`}
                      onClick={() => setEditing(feed)}
                    >
                      Edit
                    </Button>
                  )}
                  <Button
                    kind="tertiary"
                    size="small"
                    aria-label={`Reset ${feed.name}`}
                    onClick={() => setConfirming({ kind: 'reset', feed })}
                  >
                    Reset
                  </Button>
                  <Button
                    kind="tertiary"
                    size="small"
                    color="negative"
                    aria-label={`Delete ${feed.name}`}
                    onClick={() => setConfirming({ kind: 'delete', feed })}
                  >
                    Delete
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {failure ? (
        <p className={styles.errorText} role="alert">
          {failure}
        </p>
      ) : null}
      {creating ? (
        <CalendarFeedDialog
          mode="create"
          onUnavailable={() => setUnavailable(true)}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {editing ? (
        <CalendarFeedDialog
          mode="edit"
          feed={editing}
          onUnavailable={() => setUnavailable(true)}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {confirming ? (
        <ConfirmDialog
          title={
            confirming.kind === 'reset'
              ? `Reset the link for ${confirming.feed.name}?`
              : confirming.kind === 'delete'
                ? `Delete ${confirming.feed.name}?`
                : `Resume ${confirming.feed.name}?`
          }
          message={
            confirming.kind === 'reset'
              ? RESET_MESSAGE
              : confirming.kind === 'delete'
                ? DELETE_MESSAGE
                : RESUME_MESSAGE
          }
          confirmLabel={
            confirming.kind === 'reset'
              ? 'Reset link'
              : confirming.kind === 'delete'
                ? 'Delete'
                : 'Resume'
          }
          onConfirm={() => confirm(confirming)}
          onClose={() => setConfirming(null)}
        />
      ) : null}
      {revealed ? (
        <CalendarFeedLinkDialog
          title={revealed.title}
          feedName={revealed.feedName}
          url={revealed.url}
          webcalUrl={revealed.webcalUrl}
          onClose={() => setRevealed(null)}
        />
      ) : null}
    </SettingsCard>
  );
}
