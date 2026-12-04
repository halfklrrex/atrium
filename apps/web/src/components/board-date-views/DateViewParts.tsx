import { columnRegistry } from '@atrium/shared';
import type { StatusLabel } from '@atrium/shared';
import { Button } from '@vibe/core';
import { Close, MoreActions } from '@vibe/icons';
import { useState } from 'react';
import { Popover } from '../Popover';
import { textToneFor, type LegendEntry } from './date-view-model';
import styles from './date-views.module.css';

/** The colour legend under a date view: a dot and a name per group, or per status label. */
export function ColorLegend({ entries }: { entries: readonly LegendEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <ul className={styles.legend} aria-label="Legend">
      {entries.map((entry) => (
        <li key={entry.key} className={styles.legendItem}>
          <span
            className={styles.legendDot}
            style={{ background: entry.color }}
            aria-hidden="true"
          />
          {entry.name}
        </li>
      ))}
    </ul>
  );
}

export interface DateViewEmptyProps {
  /** Editors get an "Add column" menu. */
  canEdit: boolean;
  onAddColumn: (type: 'date' | 'timeline') => void;
}

/** What a Calendar or Timeline shows when the board has no date or timeline column. */
export function DateViewEmpty({ canEdit, onAddColumn }: DateViewEmptyProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className={styles.empty}>
      <p className={styles.emptyText}>Add a date or timeline column to use this view</p>
      {canEdit ? (
        <Popover
          open={open}
          onClose={() => setOpen(false)}
          label="Add column"
          trigger={
            <Button size="small" onClick={() => setOpen((v) => !v)}>
              Add column
            </Button>
          }
        >
          <div className={styles.addColumnMenu}>
            {(['date', 'timeline'] as const).map((type) => (
              <button
                key={type}
                type="button"
                className={styles.menuItem}
                onClick={() => {
                  setOpen(false);
                  onAddColumn(type);
                }}
              >
                {columnRegistry.get(type).label}
              </button>
            ))}
          </div>
        </Popover>
      ) : null}
    </div>
  );
}

/** One entry of the phone overflow menu. `active` makes it a toggle (checked while on). */
export interface DateViewAction {
  id: string;
  label: string;
  active?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface PhoneDateControlsProps {
  /** Accessible name of the zoom select, e.g. "Timeline zoom". */
  zoomLabel: string;
  zoom: string;
  zoomOptions: readonly { value: string; label: string }[];
  onZoom: (value: string) => void;
  onToday: () => void;
  /** What the "..." button holds: the view's own toggles and actions. */
  actions: readonly DateViewAction[];
}

/**
 * The phone toolbar of a date view (Timeline, Gantt, Workload): the zoom select, Today and a "..."
 * button that holds everything else. Rendered in place of the desktop controls below 768 px.
 */
export function PhoneDateControls({
  zoomLabel,
  zoom,
  zoomOptions,
  onZoom,
  onToday,
  actions,
}: PhoneDateControlsProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <select
        className={styles.phoneSelect}
        aria-label={zoomLabel}
        value={zoom}
        onChange={(event) => onZoom(event.target.value)}
      >
        {zoomOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <Button kind="secondary" size="small" onClick={onToday}>
        Today
      </Button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        label="More actions"
        align="end"
        trigger={
          <Button
            kind="tertiary"
            size="small"
            aria-label="More actions"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <MoreActions aria-hidden="true" />
          </Button>
        }
      >
        <div className={styles.phoneMenu} role="menu" aria-label="More actions">
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className={styles.phoneMenuItem}
              role={action.active === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={action.active === undefined ? undefined : action.active}
              disabled={action.disabled}
              onClick={() => {
                setOpen(false);
                action.onSelect();
              }}
            >
              {action.label}
              {action.active ? <span className={styles.phoneMenuOn}>On</span> : null}
            </button>
          ))}
        </div>
      </Popover>
    </>
  );
}

export interface PhoneItemCardProps {
  name: string;
  /** "Oct 12 - Oct 16". */
  dates: string;
  status: StatusLabel | null;
  onOpen: () => void;
  onClose: () => void;
}

/** The card pinned to the bottom of a phone date view when an item is tapped. */
export function PhoneItemCard({ name, dates, status, onOpen, onClose }: PhoneItemCardProps) {
  return (
    <section className={styles.phoneCard} aria-label="Selected item">
      <div className={styles.phoneCardText}>
        <span className={styles.phoneCardName}>{name}</span>
        <span className={styles.phoneCardMeta}>
          <span>{dates}</span>
          {status ? (
            <span
              className={styles.phoneChip}
              data-tone={textToneFor(status.color)}
              style={{ background: status.color }}
            >
              {status.label}
            </span>
          ) : null}
        </span>
      </div>
      <Button kind="primary" size="small" onClick={onOpen}>
        Open
      </Button>
      <Button kind="tertiary" size="small" aria-label="Close" onClick={onClose}>
        <Close aria-hidden="true" />
      </Button>
    </section>
  );
}
