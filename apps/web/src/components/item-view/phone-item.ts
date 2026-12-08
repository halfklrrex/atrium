import type { ColumnView } from '../board-table/table-model';
import { selectKeyBarColumns } from '../item-card/item-panel-layout';

/** How many columns the phone's field list shows before "Show N more columns". */
export const PHONE_KEY_FIELD_CAP = 3;

/**
 * The phone's field rows: the key columns (status, people, date or timeline, then priority) first,
 * capped at three, or the board's first three columns when none match; everything else is `rest`
 * behind "Show N more columns". Board order is kept inside each part.
 */
export function splitPhoneFields(columns: readonly ColumnView[]): {
  primary: ColumnView[];
  rest: ColumnView[];
} {
  const keyIds = selectKeyBarColumns(columns)
    .slice(0, PHONE_KEY_FIELD_CAP)
    .map((k) => k.column.def.id);
  const picked = new Set(keyIds);
  if (picked.size === 0) {
    for (const column of columns.slice(0, PHONE_KEY_FIELD_CAP)) picked.add(column.def.id);
  }
  return {
    primary: columns.filter((c) => picked.has(c.def.id)),
    rest: columns.filter((c) => !picked.has(c.def.id)),
  };
}

export const showMoreColumnsLabel = (count: number): string =>
  count === 1 ? 'Show 1 more column' : `Show ${count} more columns`;

export const subitemsRowLabel = (total: number): string =>
  total === 0 ? 'No subitems' : total === 1 ? '1 subitem' : `${total} subitems`;

/** The Subitems toggle's label on tablet and desktop: "Subitems (3)", or "No subitems". */
export const subitemsSectionLabel = (total: number): string =>
  total === 0 ? 'No subitems' : `Subitems (${total})`;

/** "k done" for the subitems row, or null when there is no status column or nothing to count. */
export const subitemsDoneLabel = (total: number, done: number | null): string | null =>
  total > 0 && done !== null ? `${done} done` : null;
