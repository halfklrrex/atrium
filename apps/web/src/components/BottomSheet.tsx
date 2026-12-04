import type { SubIcon } from '@vibe/core';
import classNames from 'classnames';
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useScrollLock } from '../lib/useScrollLock';
import { usePopupZIndex } from './PopupLayer';
import styles from './BottomSheet.module.css';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface BottomSheetProps {
  onClose: () => void;
  /** Accessible name of the sheet. */
  label: string;
  /** Optional visible title above the content. */
  title?: string;
  children: ReactNode;
  className?: string;
}

/**
 * A panel that slides up from the bottom edge of a phone screen: rounded top corners, a grabber,
 * a dimmed backdrop and bottom padding for the home indicator. Locks the page behind it, traps
 * focus, and closes on Escape and on a tap on the backdrop. Moves with transform and opacity only,
 * and not at all under `prefers-reduced-motion`. Render it only while it is open.
 */
export function BottomSheet({ onClose, label, title, children, className }: BottomSheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const layer = usePopupZIndex();
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useScrollLock(true);

  // Focus goes into the sheet on open and back to where it was on close.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus({ preventScroll: true });
    return () => previous?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const panel = panelRef.current;
    // Keys from portalled menus (a Dropdown inside the sheet) belong to those menus.
    if (!panel || !(event.target instanceof Node) || !panel.contains(event.target)) return;
    if (event.key === 'Escape') {
      // The sheet may be a React child of a modal: close only the sheet.
      event.stopPropagation();
      closeRef.current();
      return;
    }
    if (event.key !== 'Tab') return;
    const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) {
      event.preventDefault();
      return;
    }
    const first = items[0]!;
    const last = items[items.length - 1]!;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  // Escape also closes the sheet when focus has left it (a tap on the page behind is blocked by the backdrop).
  useEffect(() => {
    const onDocKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !panelRef.current?.contains(event.target as Node)) {
        closeRef.current();
      }
    };
    document.addEventListener('keydown', onDocKey);
    return () => document.removeEventListener('keydown', onDocKey);
  }, []);

  return createPortal(
    <div className={styles.root} style={layer ? { zIndex: layer } : undefined}>
      <div
        className={styles.backdrop}
        data-testid="bottom-sheet-backdrop"
        onClick={() => closeRef.current()}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        data-popup-keep=""
        className={classNames(styles.sheet, className)}
        onKeyDown={onKeyDown}
      >
        <div className={styles.grabber} aria-hidden="true" />
        {title ? <h2 className={styles.title}>{title}</h2> : null}
        <div className={styles.body}>{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** One tappable row of a sheet menu (at least 52 px tall): icon, title and an optional detail. */
export function SheetRow({
  icon: RowIcon,
  title,
  detail,
  onClick,
  disabled = false,
}: {
  icon?: SubIcon;
  title: string;
  detail?: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" className={styles.row} disabled={disabled} onClick={onClick}>
      {RowIcon ? <RowIcon className={styles.rowIcon} aria-hidden="true" /> : null}
      <span className={styles.rowTitle}>{title}</span>
      {detail ? <span className={styles.rowDetail}>{detail}</span> : null}
    </button>
  );
}

/** The full-width Close button at the bottom of a sheet menu. */
export function SheetClose({ onClick }: { onClick: () => void }) {
  return (
    <div className={styles.closeWrap}>
      <button type="button" className={styles.close} onClick={onClick}>
        Close
      </button>
    </div>
  );
}
