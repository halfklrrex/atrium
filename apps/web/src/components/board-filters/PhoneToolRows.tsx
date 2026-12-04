import { Group, Hide, Person } from '@vibe/icons';
import type { BoardDoc } from '../../data';
import { SheetRow } from '../BottomSheet';
import { useBoardFilter, useHiddenColumnIds } from './filter-store';
import { useSheetRequestStore, type SheetKind } from './sheet-request';

/**
 * Rows of a phone options sheet that open the toolbar popovers (as sheets). Picking a row asks the
 * matching popover to open and calls `onDone` so the menu sheet closes.
 */
export function PhoneToolRows({
  board,
  kinds,
  onDone,
}: {
  board: BoardDoc;
  kinds: readonly SheetKind[];
  onDone: () => void;
}) {
  const { filterState } = useBoardFilter(board.id);
  const hiddenCount = useHiddenColumnIds(board.id).length;
  const groupId = filterState.groupByColumnId;
  const groupTitle = board.columns.find((c) => c.id === groupId)?.title;
  const pick = (kind: SheetKind) => {
    useSheetRequestStore.getState().request(kind);
    onDone();
  };
  return (
    <>
      {kinds.includes('person') ? (
        <SheetRow
          icon={Person}
          title="Filter by person"
          detail={
            filterState.personIds.length > 0 ? String(filterState.personIds.length) : undefined
          }
          onClick={() => pick('person')}
        />
      ) : null}
      {kinds.includes('hide') ? (
        <SheetRow
          icon={Hide}
          title="Hide columns"
          detail={hiddenCount > 0 ? `${hiddenCount} hidden` : undefined}
          onClick={() => pick('hide')}
        />
      ) : null}
      {kinds.includes('group') ? (
        <SheetRow
          icon={Group}
          title="Group by"
          detail={groupTitle ?? 'Default groups'}
          onClick={() => pick('group')}
        />
      ) : null}
    </>
  );
}
