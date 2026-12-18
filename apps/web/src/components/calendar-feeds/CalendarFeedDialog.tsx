import {
  CALENDAR_FEED_NAME_MAX,
  type ManageCalendarFeedRequest,
  type ManageCalendarFeedResult,
} from '@atrium/shared';
import {
  Checkbox,
  Modal,
  ModalBasicLayout,
  ModalContent,
  ModalFooter,
  ModalHeader,
  RadioButton,
  TextField,
} from '@vibe/core';
import { useId, useState } from 'react';
import { useAuth } from '../../auth/auth-context';
import {
  useBoards,
  useBoardsByIds,
  useActiveWorkspaces,
  type BoardDoc,
  type CalendarFeedDoc,
} from '../../data';
import { calendarFeedCalls } from '../../lib/callables';
import {
  UNAVAILABLE_TEXT,
  classifyFeedError,
  describeFeedFailure,
  isFeedColumn,
} from './calendar-feeds';
import styles from './calendar-feeds.module.css';
import { CalendarFeedLinkDialog } from './CalendarFeedLinkDialog';

type Kind = 'my_work' | 'board';

export type CalendarFeedDialogProps = {
  onClose: () => void;
  /** Called when the server says calendar feeds are switched off, so the card can say so. */
  onUnavailable?: () => void;
} & (
  | {
      mode: 'create';
      /** Opens the dialog for one board (the Calendar view's "Subscribe to calendar"). */
      preset?: { boardId: string; workspaceId: string };
    }
  | { mode: 'edit'; feed: CalendarFeedDoc }
);

/** "New calendar feed" and "Edit calendar feed". After a create, the link is shown once. */
export function CalendarFeedDialog(props: CalendarFeedDialogProps) {
  const { onClose, onUnavailable } = props;
  const editing = props.mode === 'edit' ? props.feed : null;
  const preset = props.mode === 'create' ? props.preset : undefined;
  const { user } = useAuth();
  const uid = user?.uid ?? null;
  const groupId = useId();

  const { data: workspaces } = useActiveWorkspaces(editing ? null : uid);
  const [workspaceChoice, setWorkspaceChoice] = useState<string | null>(null);
  const workspaceId = workspaceChoice ?? preset?.workspaceId ?? workspaces[0]?.id;
  const { data: listed, loading: boardsLoading } = useBoards(
    editing ? undefined : workspaceId,
    uid,
  );
  const { boards: byId } = useBoardsByIds(editing?.boardId ? [editing.boardId] : []);

  const [kind, setKind] = useState<Kind>(preset ? 'board' : 'my_work');
  const [boardChoice, setBoardChoice] = useState<string | null>(null);
  // The board the person (or the Calendar view) asked for is never swapped for another one: while
  // the list loads there is none, and if it is not in the list that is an error, not a fallback.
  const wantedBoardId = boardChoice ?? (workspaceChoice ? null : (preset?.boardId ?? null));
  const board: BoardDoc | null = editing
    ? ((editing.boardId ? byId[editing.boardId] : null) ?? null)
    : wantedBoardId
      ? (listed.find((b) => b.id === wantedBoardId) ?? null)
      : (listed[0] ?? null);
  const feedKind: Kind = editing ? editing.kind : kind;

  const dateColumns = (board?.columns ?? []).filter(isFeedColumn);
  // Columns: all on until the person changes them; the choice is tied to the board it was made on.
  const [columnChoice, setColumnChoice] = useState<{ boardId: string; ids: string[] } | null>(null);
  const savedColumns = editing?.columnIds ?? null;
  const selectedColumns: string[] =
    columnChoice && columnChoice.boardId === board?.id
      ? columnChoice.ids
      : savedColumns
        ? dateColumns.filter((c) => savedColumns.includes(c.id)).map((c) => c.id)
        : dateColumns.map((c) => c.id);
  const allSelected = selectedColumns.length === dateColumns.length;
  // An edit only touches the saved columns when the person changed the column set.
  const columnsEdited = columnChoice !== null && columnChoice.boardId === board?.id;

  const [nameChoice, setNameChoice] = useState<string | null>(null);
  const defaultName = editing
    ? editing.name
    : feedKind === 'my_work'
      ? 'My work'
      : (board?.name ?? '').slice(0, CALENDAR_FEED_NAME_MAX);
  const name = nameChoice ?? defaultName;
  const [includeDone, setIncludeDone] = useState(editing?.includeDone ?? false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [created, setCreated] = useState<ManageCalendarFeedResult | null>(null);

  // Escape, the backdrop and the X do nothing while the call is out, so the answer is never lost.
  const close = () => {
    if (!submitting) onClose();
  };

  const toggleColumn = (id: string) => {
    if (!board) return;
    setError(null);
    const ids = selectedColumns.includes(id)
      ? selectedColumns.filter((c) => c !== id)
      : dateColumns.filter((c) => c.id === id || selectedColumns.includes(c.id)).map((c) => c.id);
    setColumnChoice({ boardId: board.id, ids });
  };

  const needsBoard = feedKind === 'board' && !editing;
  const boardMissing = needsBoard && !boardsLoading && !!wantedBoardId && !board;
  const columnsMissing =
    feedKind === 'board' && !!board && selectedColumns.length === 0 && (!editing || columnsEdited);
  const canSubmit =
    !submitting && name.trim().length > 0 && (!needsBoard || (!!board && dateColumns.length > 0));

  const submit = async () => {
    if (!canSubmit) return;
    if (columnsMissing) {
      setError('Pick at least one date column.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const action = editing ? 'update' : 'create';
    try {
      let request: ManageCalendarFeedRequest;
      if (editing) {
        request = {
          action: 'update',
          feedId: editing.id,
          name: name.trim(),
          includeDone,
          ...(editing.kind === 'board' && board && columnsEdited
            ? { columnIds: allSelected ? null : selectedColumns }
            : {}),
        };
      } else if (feedKind === 'board' && board) {
        request = {
          action: 'create',
          name: name.trim(),
          kind: 'board',
          boardId: board.id,
          ...(allSelected ? {} : { columnIds: selectedColumns }),
          includeDone,
        };
      } else {
        request = { action: 'create', name: name.trim(), kind: 'my_work', includeDone };
      }
      const result = await calendarFeedCalls.manage(request);
      if (editing) {
        onClose();
      } else {
        setCreated(result);
      }
    } catch (e) {
      const failure = classifyFeedError(e, action);
      if (failure.kind === 'unavailable') {
        setUnavailable(true);
        onUnavailable?.();
      } else {
        setError(describeFeedFailure(failure, action));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (created?.url && created.webcalUrl) {
    return (
      <CalendarFeedLinkDialog
        title="Your feed is ready"
        feedName={name.trim()}
        url={created.url}
        webcalUrl={created.webcalUrl}
        onClose={onClose}
      />
    );
  }

  if (unavailable) {
    return (
      <Modal
        id="calendar-feed-dialog"
        show
        size="small"
        className={styles.sheet}
        closeButtonAriaLabel="Close"
        onClose={onClose}
      >
        <ModalBasicLayout>
          <ModalHeader title="Calendar feeds" />
          <ModalContent>
            <p className={styles.muted} role="alert">
              {UNAVAILABLE_TEXT}
            </p>
          </ModalContent>
        </ModalBasicLayout>
        <ModalFooter primaryButton={{ text: 'Done', onClick: onClose }} />
      </Modal>
    );
  }

  return (
    <Modal
      id="calendar-feed-dialog"
      show
      size="medium"
      className={styles.sheet}
      closeButtonAriaLabel="Close"
      onClose={close}
    >
      <ModalBasicLayout>
        <ModalHeader title={editing ? 'Edit calendar feed' : 'New calendar feed'} />
        <ModalContent>
          <form
            className={styles.stack}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <TextField
              title="Name"
              inputAriaLabel="Name"
              value={name}
              onChange={(value: string) => {
                setError(null);
                setNameChoice(value);
              }}
              maxLength={CALENDAR_FEED_NAME_MAX}
              required
              autoFocus
              size="medium"
            />

            {editing ? null : (
              <div role="radiogroup" aria-labelledby={`${groupId}-kind`} className={styles.field}>
                <span id={`${groupId}-kind`} className={styles.label}>
                  What to include
                </span>
                <div className={styles.choiceRow}>
                  <RadioButton
                    name={`${groupId}-kind`}
                    text="My work"
                    value="my_work"
                    checked={kind === 'my_work'}
                    onSelect={() => {
                      setError(null);
                      setKind('my_work');
                    }}
                  />
                  <RadioButton
                    name={`${groupId}-kind`}
                    text="One board"
                    value="board"
                    checked={kind === 'board'}
                    onSelect={() => {
                      setError(null);
                      setKind('board');
                    }}
                  />
                </div>
              </div>
            )}

            {needsBoard ? (
              <>
                {workspaces.length > 1 ? (
                  <div className={styles.field}>
                    <label htmlFor={`${groupId}-workspace`} className={styles.label}>
                      Workspace
                    </label>
                    <select
                      id={`${groupId}-workspace`}
                      className={styles.select}
                      value={workspaceId ?? ''}
                      onChange={(e) => {
                        setBoardChoice(null);
                        setWorkspaceChoice(e.target.value);
                      }}
                    >
                      {workspaces.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                {boardMissing ? (
                  <p className={styles.error} role="alert">
                    You can&apos;t open that board.
                  </p>
                ) : null}
                {boardsLoading && !board ? null : listed.length === 0 ? (
                  <p className={styles.muted}>This workspace has no boards yet.</p>
                ) : (
                  <div className={styles.field}>
                    <label htmlFor={`${groupId}-board`} className={styles.label}>
                      Board
                    </label>
                    <select
                      id={`${groupId}-board`}
                      className={styles.select}
                      value={board?.id ?? listed[0]?.id ?? ''}
                      onChange={(e) => {
                        setError(null);
                        if (e.target.value) setBoardChoice(e.target.value);
                      }}
                    >
                      {board ? null : <option value="">Pick a board</option>}
                      {listed.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </>
            ) : null}

            {feedKind === 'board' && board ? (
              dateColumns.length === 0 ? (
                <p className={styles.muted}>This board has no date or timeline columns.</p>
              ) : (
                <fieldset className={styles.field}>
                  <legend className={styles.label}>Date columns</legend>
                  <ul className={styles.checks}>
                    {dateColumns.map((column) => (
                      <li key={column.id}>
                        <Checkbox
                          label={column.title}
                          checked={selectedColumns.includes(column.id)}
                          onChange={() => toggleColumn(column.id)}
                        />
                      </li>
                    ))}
                  </ul>
                </fieldset>
              )
            ) : null}

            <Checkbox
              label="Include done items"
              checked={includeDone}
              onChange={() => setIncludeDone((v) => !v)}
            />

            {error ? (
              <p className={styles.error} role="alert">
                {error}
              </p>
            ) : null}
            <button type="submit" hidden />
          </form>
        </ModalContent>
      </ModalBasicLayout>
      <ModalFooter
        primaryButton={{
          text: editing ? 'Save' : 'Create feed',
          onClick: () => void submit(),
          disabled: !canSubmit,
          loading: submitting,
        }}
        secondaryButton={{ text: 'Cancel', onClick: close, disabled: submitting }}
      />
    </Modal>
  );
}
