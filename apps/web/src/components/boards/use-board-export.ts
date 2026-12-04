import { columnsForSubitems, type ColumnDef } from '@atrium/shared';
import { useAuth } from '../../auth/auth-context';
import { useBoardViews, useItems, type BoardDoc } from '../../data';
import { usePersonOrTeamName } from '../../data/person-or-team-name';
import { useBoardFilter, useHiddenColumnIds } from '../board-filters';
import { buildColumnViews, buildGroupModels } from '../board-table/table-model';
import { useTableStore } from '../board-table/table-store';
import { buildBoardCsvRows, type BoardCsvInput } from './board-export';
import { runExport, type ExportFormat } from './export-run';
import { buildBoardWorkbookData } from './workbook-data';

/**
 * Export of a board's rows, shared by the board "..." menu and the phone options sheet. Call it
 * only in a component that is mounted while the menu is open (it listens to the board's items).
 * With `exportOpenView` it exports what the open view shows (filters, search, hidden columns).
 */
export function useBoardExport(board: BoardDoc, exportOpenView = false) {
  const { user } = useAuth();
  const uid = user?.uid ?? '';
  const { data: items, loading: itemsLoading } = useItems(board.id);
  const { data: views } = useBoardViews(board.id, uid);
  const nameLookup = usePersonOrTeamName(board.workspaceId);
  const { filterState } = useBoardFilter(board.id);
  const viewHiddenIds = useHiddenColumnIds(board.id);
  const search = useTableStore((s) => s.search);

  /** The rows and columns to export: the open view's (filters, search, hidden columns) or all. */
  const exportInput = (): BoardCsvInput => {
    const allColumns = buildColumnViews(board.columns);
    const models = buildGroupModels({
      groups: board.groups,
      items,
      columns: allColumns,
      subColumns: buildColumnViews(columnsForSubitems(board) as ColumnDef[]),
      search: exportOpenView ? search.trim() : '',
      filterState: exportOpenView ? filterState : undefined,
      userLookup: nameLookup,
    });
    return {
      board,
      items: models.flatMap((m) => m.items),
      subitems: items.filter((i) => i.parentItemId !== null && i.parentItemId !== undefined),
      columns: board.columns,
      subColumns: columnsForSubitems(board),
      hiddenColumnIds: exportOpenView ? viewHiddenIds : [],
      groups: board.groups,
      personNames: nameLookup,
    };
  };

  const exportBoard = (format: ExportFormat) =>
    runExport({
      format,
      boardName: board.name,
      itemCount: items.length,
      buildRows: () => buildBoardCsvRows(exportInput()),
      buildWorkbook: () =>
        buildBoardWorkbookData({
          ...exportInput(),
          boardName: board.name,
          now: new Date(),
          views,
          allItems: items,
        }),
    });

  return { exportBoard, itemsLoading };
}
