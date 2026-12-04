import { Bolt, Download, Integrations, Print, Team } from '@vibe/icons';
import { useState } from 'react';
import type { BoardDoc } from '../../data';
import { BottomSheet, SheetClose, SheetRow } from '../BottomSheet';
import { PhoneToolRows } from '../board-filters';
import { useBoardExport } from './use-board-export';

interface BoardOptionsSheetProps {
  board: BoardDoc;
  /** Members shown next to "Invite people". */
  memberCount: number;
  /** Hide columns and Group by only apply to the table view. */
  showViewTools: boolean;
  onClose: () => void;
  onInvite: () => void;
  onAutomate: () => void;
  onIntegrate: () => void;
}

/**
 * The phone's board options (below 768 px): what the header's action buttons and the toolbar's
 * Hide and Group by buttons offer on a wider screen, as rows of a bottom sheet. Rendered only
 * while open, so the export data listeners run only then.
 */
export function BoardOptionsSheet({
  board,
  memberCount,
  showViewTools,
  onClose,
  onInvite,
  onAutomate,
  onIntegrate,
}: BoardOptionsSheetProps) {
  const [page, setPage] = useState<'menu' | 'export'>('menu');
  const { exportBoard, itemsLoading } = useBoardExport(board, true);
  // Run the action after the sheet has closed, so focus and scroll lock settle first.
  const then = (action: () => void) => () => {
    onClose();
    action();
  };

  if (page === 'export') {
    return (
      <BottomSheet label="Export board" title="Export" onClose={onClose}>
        <SheetRow
          title="CSV"
          disabled={itemsLoading}
          onClick={then(() => void exportBoard('csv'))}
        />
        <SheetRow
          title="Excel (.xlsx)"
          disabled={itemsLoading}
          onClick={then(() => void exportBoard('xlsx'))}
        />
        <SheetRow title="Back" onClick={() => setPage('menu')} />
        <SheetClose onClick={onClose} />
      </BottomSheet>
    );
  }

  return (
    <BottomSheet label="Board options" onClose={onClose}>
      <SheetRow
        icon={Team}
        title="Invite people"
        detail={String(memberCount)}
        onClick={then(onInvite)}
      />
      <SheetRow icon={Bolt} title="Automate" onClick={then(onAutomate)} />
      <SheetRow icon={Integrations} title="Integrate" onClick={then(onIntegrate)} />
      {showViewTools ? (
        <PhoneToolRows board={board} kinds={['hide', 'group']} onDone={onClose} />
      ) : null}
      <SheetRow icon={Download} title="Export" onClick={() => setPage('export')} />
      <SheetRow icon={Print} title="Print" onClick={then(() => window.print())} />
      <SheetClose onClick={onClose} />
    </BottomSheet>
  );
}
