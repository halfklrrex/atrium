import type { ColumnDef } from '@atrium/shared';
import { IconButton, Menu, MenuButton, MenuItem, Tab, TabList } from '@vibe/core';
import {
  Archive,
  Delete,
  Duplicate,
  Link as LinkIcon,
  NavigationChevronDown,
  NavigationChevronLeft,
  NavigationChevronUp,
} from '@vibe/icons';
import { Suspense, lazy, useId, useState, type ReactNode } from 'react';
import { useItemActivity } from '../../data/activity';
import type { BoardDoc, ItemDoc } from '../../data';
import { useItemUpdates } from '../../data/updates';
import { ActivityFeed } from '../activity/ActivityFeed';
import type { TableCtx } from '../board-table/table-actions';
import type { ColumnView } from '../board-table/table-model';
import { InlineEdit } from '../InlineEdit';
import { ItemFilesTab } from '../item-card/ItemFilesTab';
import { PinnedUpdateBar } from '../item-card/PinnedUpdateBar';
import { UpdatesFeed } from '../item-card/UpdatesFeed';
import type { DescriptionValue } from './description';
import { FieldsPanel } from './FieldsPanel';
import { ItemSubitems } from './ItemSubitems';
import { showMoreColumnsLabel, splitPhoneFields } from './phone-item';
import styles from './ItemViewPhone.module.css';

const DescriptionEditor = lazy(() => import('./DescriptionEditor'));

type PhoneTab = 'updates' | 'files' | 'activity';
const TABS: readonly { id: PhoneTab; label: string }[] = [
  { id: 'updates', label: 'Updates' },
  { id: 'files', label: 'Files' },
  { id: 'activity', label: 'Activity' },
];

export interface ItemViewPhoneProps {
  board: BoardDoc;
  item: ItemDoc;
  items: readonly ItemDoc[];
  uid: string;
  subitem: boolean;
  what: 'item' | 'subitem';
  columns: readonly ColumnView[];
  subColumns: readonly ColumnView[];
  ctx: TableCtx;
  subCtx: TableCtx;
  canEdit: boolean;
  isOwner: boolean;
  missingRequired: number;
  /** A subitem's link back to its parent item. */
  parentLink: ReactNode;
  focusUpdateId?: string | null;
  focusReplyId?: string | null;
  openSubitemsSection: boolean;
  onBack: () => void;
  onOpenSubitem: (subitemId: string) => void;
  onSaveDescription: (value: DescriptionValue | null) => Promise<void>;
  onCopyLink: () => void;
  onDuplicate: () => void;
  onRetire: (state: 'archived' | 'deleted') => void;
  onRename: (name: string) => void;
}

/**
 * The full item view below 768 px: a 56 px header (Back, title, menu), Updates / Files / Activity
 * tabs, the key fields as rows with the rest behind "Show N more columns", a collapsed subitems
 * row, the updates feed and a pinned "Write an update..." bar.
 */
export function ItemViewPhone(props: ItemViewPhoneProps) {
  const { board, item, uid, subitem, what, canEdit, isOwner, missingRequired } = props;
  const [tab, setTab] = useState<PhoneTab>('updates');
  const tabIndex = Math.max(
    0,
    TABS.findIndex((t) => t.id === tab),
  );
  const { data: updates } = useItemUpdates(board.id, item.id);
  const activity = useItemActivity(tab === 'activity' ? board.id : undefined, item.id);

  return (
    <>
      <header className={styles.header}>
        <IconButton
          icon={NavigationChevronLeft}
          kind="tertiary"
          size="small"
          className={styles.tapButton}
          aria-label="Back"
          onClick={props.onBack}
        />
        <InlineEdit
          value={item.name}
          readOnly={!canEdit}
          ariaLabel={subitem ? 'Subitem name' : 'Item name'}
          className={styles.title}
          maxLength={500}
          onCommit={props.onRename}
        />
        <MenuButton
          size="small"
          className={styles.tapButton}
          aria-label={`${subitem ? 'Subitem' : 'Item'} actions`}
          closeMenuOnItemClick
        >
          <Menu id="item-view-menu" size="medium">
            <MenuItem title="Copy link" icon={LinkIcon} onClick={props.onCopyLink} />
            {canEdit ? (
              <MenuItem title={`Duplicate ${what}`} icon={Duplicate} onClick={props.onDuplicate} />
            ) : null}
            {canEdit ? (
              <MenuItem
                title={`Archive ${what}`}
                icon={Archive}
                onClick={() => props.onRetire('archived')}
              />
            ) : null}
            {canEdit ? (
              <MenuItem
                title={`Delete ${what}`}
                icon={Delete}
                onClick={() => props.onRetire('deleted')}
              />
            ) : null}
          </Menu>
        </MenuButton>
      </header>

      <div className={styles.tabs}>
        <TabList
          activeTabId={tabIndex}
          onTabChange={(index) => setTab(TABS[index]?.id ?? 'updates')}
          stretchedUnderline
        >
          {TABS.map((t) => (
            <Tab key={t.id}>{t.label}</Tab>
          ))}
        </TabList>
      </div>

      <div className={styles.scroll} role="tabpanel" aria-label={TABS[tabIndex]?.label}>
        {tab === 'updates' ? (
          <div className={styles.stack}>
            {props.parentLink}
            {missingRequired > 0 ? (
              <p className={styles.requiredSummary} data-testid="required-summary">
                {missingRequired === 1
                  ? '1 required field is empty'
                  : `${missingRequired} required fields are empty`}
              </p>
            ) : null}
            <PhoneFields
              item={item}
              columns={props.columns}
              ctx={subitem ? props.subCtx : props.ctx}
              canEdit={canEdit}
            />
            {subitem ? null : (
              <ItemSubitems
                key={item.id}
                parent={item}
                items={props.items}
                subColumns={props.subColumns}
                subCtx={props.subCtx}
                ctx={props.ctx}
                canEdit={canEdit}
                onOpen={props.onOpenSubitem}
                defaultExpanded={props.openSubitemsSection}
              />
            )}
            <section className={`${styles.block} ${styles.description}`} aria-label="Description">
              <h3 className={styles.blockTitle}>Description</h3>
              <Suspense fallback={<div className={styles.editorFallback} aria-busy="true" />}>
                <DescriptionEditor
                  key={item.id}
                  boardId={board.id}
                  itemId={item.id}
                  initial={(item.description?.doc as Record<string, unknown> | undefined) ?? null}
                  readOnly={!canEdit}
                  onSave={props.onSaveDescription}
                  toolbar="focus"
                  scrollable
                />
              </Suspense>
            </section>
            <section className={styles.block} aria-label="Updates">
              <h3 className={styles.blockTitle}>Updates</h3>
              <div className={styles.updates}>
                <UpdatesFeed
                  key={item.id}
                  boardId={board.id}
                  itemId={item.id}
                  focusUpdateId={props.focusUpdateId}
                  focusReplyId={props.focusReplyId}
                  canManage={isOwner}
                  hideComposer
                />
              </div>
            </section>
          </div>
        ) : null}
        {tab === 'files' ? (
          <ItemFilesTab
            key={item.id}
            board={board}
            item={item}
            uid={uid}
            columns={props.columns}
            ctx={subitem ? props.subCtx : props.ctx}
            canEdit={canEdit}
            canManage={isOwner}
            updates={updates}
          />
        ) : null}
        {tab === 'activity' ? (
          <ActivityFeed
            state={activity}
            columns={board.columns as readonly ColumnDef[]}
            emptyBody="Changes to this item will show up here as they happen."
            label="Item activity"
          />
        ) : null}
      </div>

      {tab === 'updates' ? <PinnedUpdateBar boardId={board.id} itemId={item.id} /> : null}
    </>
  );
}

interface PhoneFieldsProps {
  item: ItemDoc;
  columns: readonly ColumnView[];
  ctx: TableCtx;
  canEdit: boolean;
}

/** The key columns as rows, then "Show N more columns" for the rest (local state, closed at first). */
function PhoneFields({ item, columns, ctx, canEdit }: PhoneFieldsProps) {
  const [expanded, setExpanded] = useState(false);
  const restId = useId();
  const { primary, rest } = splitPhoneFields(columns);
  return (
    <section className={styles.fields} aria-label="Fields">
      <FieldsPanel item={item} columns={primary} ctx={ctx} canEdit={canEdit} />
      {rest.length > 0 ? (
        <>
          <button
            type="button"
            className={styles.moreRow}
            aria-expanded={expanded}
            aria-controls={restId}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? (
              <NavigationChevronUp aria-hidden="true" className={styles.moreChevron} />
            ) : (
              <NavigationChevronDown aria-hidden="true" className={styles.moreChevron} />
            )}
            {expanded ? 'Show fewer columns' : showMoreColumnsLabel(rest.length)}
          </button>
          {expanded ? (
            <FieldsPanel id={restId} item={item} columns={rest} ctx={ctx} canEdit={canEdit} />
          ) : null}
        </>
      ) : null}
    </section>
  );
}
