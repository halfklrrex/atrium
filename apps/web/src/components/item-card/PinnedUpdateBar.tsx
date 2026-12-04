import { IconButton } from '@vibe/core';
import { Close } from '@vibe/icons';
import { useEffect, useState, type CSSProperties } from 'react';
import { useAuth } from '../../auth/auth-context';
import { LazyUpdateComposer } from './LazyUpdateComposer';
import { usePostUpdate } from './use-post-update';
import styles from './PinnedUpdateBar.module.css';

interface PinnedUpdateBarProps {
  boardId: string;
  itemId: string;
  /** Start with the composer open ("Write an update..." tapped on the Overview tab). */
  defaultOpen?: boolean;
}

/**
 * How far the on-screen keyboard covers the bottom of the layout viewport, in px (0 without one).
 * iOS keeps the layout viewport and slides the visual one up, so a bar pinned to the bottom needs
 * this much extra room to stay above the keyboard.
 */
function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) return;
    const update = () =>
      setInset(Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)));
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      setInset(0);
    };
  }, [active]);
  return inset;
}

/**
 * The phone's pinned update bar: a "Write an update..." field-like button at the bottom edge that
 * opens the ordinary update composer above it. Place it as the last child of a flex column whose
 * scrolling part is `flex: 1`; it never scrolls away.
 */
export function PinnedUpdateBar({ boardId, itemId, defaultOpen = false }: PinnedUpdateBarProps) {
  const { user } = useAuth();
  const [open, setOpen] = useState(defaultOpen);
  const post = usePostUpdate(boardId, itemId);
  const keyboardInset = useKeyboardInset(open);
  if (!user) return null;

  if (!open) {
    return (
      <div className={styles.bar} data-print="hide">
        <button
          type="button"
          className={styles.stub}
          aria-label="Write an update"
          onClick={() => setOpen(true)}
        >
          Write an update…
        </button>
      </div>
    );
  }
  return (
    <div
      className={styles.sheet}
      role="group"
      aria-label="New update"
      data-print="hide"
      style={{ '--keyboard-inset': `${keyboardInset}px` } as CSSProperties}
    >
      <div className={styles.sheetHead}>
        <span className={styles.sheetTitle}>New update</span>
        <IconButton
          icon={Close}
          kind="tertiary"
          size="small"
          className={styles.closeButton}
          aria-label="Close update editor"
          onClick={() => setOpen(false)}
        />
      </div>
      <div className={styles.sheetBody}>
        <LazyUpdateComposer
          boardId={boardId}
          itemId={itemId}
          variant="update"
          autoFocus
          placeholder="Write an update and mention others with @"
          submitLabel="Update"
          onSubmit={async (body) => {
            const id = await post(body);
            setOpen(false);
            return id;
          }}
          attachTarget={(updateId) => ({ boardId, itemId, updateId })}
        />
      </div>
    </div>
  );
}
