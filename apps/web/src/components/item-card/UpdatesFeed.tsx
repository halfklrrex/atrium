import { Button, Icon, IconButton, Loader, Tooltip } from '@vibe/core';
import { Comment, Delete, Edit, ThumbsUp, Update as UpdateIcon } from '@vibe/icons';
import classNames from 'classnames';
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../auth/auth-context';
import { deleteUpdate, editUpdate, toggleLikeUpdate, useItemUpdates } from '../../data/updates';
import { formatRelativeShort } from '../../lib/format';
import { authorLabel, isAutomationActor } from '../../lib/automation-actor';
import { ProfileLink } from '../profile';
import { useResolvePerson } from '../../data/resolve-person';
import { UserAvatar } from '../UserAvatar';
import { EditSessionContext, updateEditKey, useEditSessionState } from './edit-session';
import { MentionedText } from './MentionedText';
import { LazyUpdateComposer } from './LazyUpdateComposer';
import { docForEditing, editedTitle, isEdited } from './post-edit';
import { RichText } from './RichText';
import { UpdateAttachments } from './UpdateAttachments';
import { canRemoveAttachment } from './update-attachments';
import { UpdateReplies } from './UpdateReplies';
import { usePostUpdate } from './use-post-update';
import styles from './UpdatesFeed.module.css';

interface UpdatesFeedProps {
  boardId: string;
  itemId: string;
  /** Scroll this update into view and mark it (opened from a notification). */
  focusUpdateId?: string | null;
  /** With `focusUpdateId`: the reply to open, so its thread is expanded. */
  focusReplyId?: string | null;
  /** The signed-in user owns the board and may remove anyone's attachments. */
  canManage?: boolean;
  /** Put the caret in the composer on mount ("Write an update..." on the Overview tab). */
  autoFocusComposer?: boolean;
  /** Leave the inline composer out (a phone shows a pinned "Write an update..." bar instead). */
  hideComposer?: boolean;
}

export function UpdatesFeed({
  boardId,
  itemId,
  focusUpdateId,
  focusReplyId,
  canManage = false,
  autoFocusComposer = false,
  hideComposer = false,
}: UpdatesFeedProps) {
  const { user } = useAuth();
  const uid = user?.uid ?? '';
  const resolvePerson = useResolvePerson();
  const { data: updates, loading } = useItemUpdates(boardId, itemId);

  const [expandedReplies, setExpandedReplies] = useState<Record<string, boolean>>({});

  // A notification deep link: bring the update up (a reply's thread is opened further down).
  const focusedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusUpdateId || focusedRef.current === focusUpdateId) return;
    if (!updates.some((u) => u.id === focusUpdateId)) return;
    focusedRef.current = focusUpdateId;
    document
      .getElementById(`update-${focusUpdateId}`)
      ?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [focusUpdateId, updates]);

  const toggleReplies = (updateId: string) => {
    setExpandedReplies((prev) => ({
      ...prev,
      [updateId]: !prev[updateId],
    }));
  };

  const handlePostUpdate = usePostUpdate(boardId, itemId);
  // Posts open for editing, shared with the reply threads below.
  const editSession = useEditSessionState();

  return (
    <EditSessionContext.Provider value={editSession}>
      <div className={styles.feedContainer} aria-label="Updates feed">
        {/* Composer */}
        {uid && !hideComposer && (
          <LazyUpdateComposer
            boardId={boardId}
            itemId={itemId}
            variant="update"
            autoFocus={autoFocusComposer}
            placeholder="Write an update and mention others with @"
            submitLabel="Update"
            onSubmit={handlePostUpdate}
            attachTarget={(updateId) => ({ boardId, itemId, updateId })}
          />
        )}

        {/* Feed list */}
        {loading ? (
          <div className={styles.loadingWrap}>
            <Loader size="medium" />
          </div>
        ) : updates.length === 0 ? (
          <div className={styles.emptyState}>
            <div className={styles.emptyIconWrap}>
              <Icon icon={UpdateIcon} size={28} />
            </div>
            <h3 className={styles.emptyTitle}>No updates yet</h3>
            <p className={styles.emptyDescription}>
              Share updates, ask questions, or post notes for this item to keep everyone aligned.
            </p>
          </div>
        ) : (
          <div className={styles.updatesList}>
            {updates.map((update) => {
              const author = resolvePerson(
                update.authorId,
                update.authorName,
                update.authorPhotoUrl,
              );
              const isLiked = uid ? update.likes.includes(uid) : false;
              // Only the author edits or deletes a post here (board owners may delete through rules,
              // but the app keeps editing to the author).
              const isMine =
                !!uid && update.authorId === uid && !isAutomationActor(update.authorId);
              const editKey = updateEditKey(update.id);
              const editing = isMine && editSession.isEditing(editKey);
              const isFocused = update.id === focusUpdateId;
              const showReplies = expandedReplies[update.id] ?? (isFocused && !!focusReplyId);

              return (
                <article
                  key={update.id}
                  id={`update-${update.id}`}
                  className={classNames(styles.updateCard, isFocused && styles.updateTargeted)}
                  aria-label="Item update"
                >
                  <header className={styles.updateHeader}>
                    <div className={styles.authorMeta}>
                      <ProfileLink
                        uid={update.authorId}
                        name={author.name}
                        photoURL={author.photoURL}
                        label={`Profile of ${authorLabel(update.authorId, author.name, uid)}`}
                      >
                        <div className={styles.avatar}>
                          <UserAvatar
                            uid={update.authorId}
                            name={author.name}
                            photoURL={author.photoURL}
                            size="medium"
                          />
                        </div>
                        <span className={styles.authorName}>
                          {authorLabel(update.authorId, author.name, uid)}
                        </span>
                      </ProfileLink>
                      <span className={styles.timestamp}>
                        {formatRelativeShort(update.createdAt)}
                      </span>
                      {isEdited(update) ? (
                        <Tooltip content={editedTitle(update.updatedAt)}>
                          <span className={styles.edited}>· Edited</span>
                        </Tooltip>
                      ) : null}
                    </div>

                    {isMine && !editing && (
                      <div className={styles.headerActions}>
                        <Tooltip content="Edit update">
                          <IconButton
                            icon={Edit}
                            size="small"
                            kind="tertiary"
                            aria-label="Edit update"
                            onClick={() => editSession.start(editKey)}
                          />
                        </Tooltip>
                        <Tooltip content="Delete update">
                          <IconButton
                            icon={Delete}
                            size="small"
                            kind="tertiary"
                            aria-label="Delete update"
                            onClick={() =>
                              void deleteUpdate({
                                boardId,
                                itemId,
                                updateId: update.id,
                              })
                            }
                          />
                        </Tooltip>
                      </div>
                    )}
                  </header>

                  <div className={styles.updateContent}>
                    {editing ? (
                      <LazyUpdateComposer
                        boardId={boardId}
                        itemId={itemId}
                        variant="update"
                        placeholder="Edit update"
                        submitLabel="Save"
                        initialDoc={docForEditing(update)}
                        onCancel={() => editSession.stop(editKey)}
                        onDirtyChange={(dirty) => editSession.setDirty(editKey, dirty)}
                        onSubmit={async (body) => {
                          await editUpdate({
                            boardId,
                            itemId,
                            updateId: update.id,
                            content: body.content,
                            contentDoc: body.contentDoc,
                          });
                          editSession.stop(editKey);
                        }}
                      />
                    ) : update.contentDoc ? (
                      <RichText doc={update.contentDoc} boardId={boardId} itemId={itemId} />
                    ) : (
                      <MentionedText text={update.content} mentions={update.mentions} />
                    )}
                  </div>

                  <UpdateAttachments
                    target={{ boardId, itemId, updateId: update.id }}
                    attachments={update.attachments}
                    canRemove={(file) =>
                      canRemoveAttachment({
                        uid,
                        canManage,
                        uploadedBy: file.uploadedBy,
                        authorId: update.authorId,
                      })
                    }
                  />

                  {update.likes.length > 0 && (
                    <div className={styles.reactionRow}>
                      <span className={styles.reactionChip}>
                        <Icon icon={ThumbsUp} size={14} />
                        {update.likes.length}
                      </span>
                    </div>
                  )}

                  <footer className={styles.updateFooter}>
                    <IconButton
                      icon={ThumbsUp}
                      size="small"
                      kind="tertiary"
                      active={isLiked}
                      aria-label={`Like update (${update.likes.length})`}
                      onClick={() =>
                        uid &&
                        void toggleLikeUpdate({
                          boardId,
                          itemId,
                          updateId: update.id,
                          uid,
                          currentLikes: update.likes,
                        })
                      }
                    />

                    <Button
                      kind="tertiary"
                      size="small"
                      leftIcon={Comment}
                      active={showReplies}
                      aria-label={`Replies (${update.repliesCount})`}
                      onClick={() => toggleReplies(update.id)}
                    >
                      {update.repliesCount > 0 ? `${update.repliesCount} replies` : 'Reply'}
                    </Button>
                  </footer>

                  {(showReplies || update.repliesCount > 0) && (
                    <UpdateReplies
                      boardId={boardId}
                      itemId={itemId}
                      updateId={update.id}
                      autoFocusComposer={showReplies && !isFocused}
                      focusReplyId={isFocused ? focusReplyId : null}
                      canManage={canManage}
                    />
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </EditSessionContext.Provider>
  );
}
