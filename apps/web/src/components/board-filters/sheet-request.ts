import { useEffect } from 'react';
import { create } from 'zustand';

/** The toolbar popovers a phone's options sheet can open for the user. */
export type SheetKind = 'person' | 'hide' | 'group';

interface SheetRequestState {
  requested: SheetKind | null;
  request: (kind: SheetKind) => void;
  clear: () => void;
}

/**
 * A one-shot "open this popover" request. The board header's options sheet and the toolbar's More
 * sheet use it to open Hide columns, Group by and Person filter, which own their open state.
 */
export const useSheetRequestStore = create<SheetRequestState>((set) => ({
  requested: null,
  request: (kind) => set({ requested: kind }),
  clear: () => set({ requested: null }),
}));

/** Calls `open` (once) when `kind` is requested. */
export function useOpenOnRequest(kind: SheetKind, open: () => void): void {
  const requested = useSheetRequestStore((s) => s.requested);
  useEffect(() => {
    if (requested !== kind) return;
    useSheetRequestStore.getState().clear();
    open();
  }, [requested, kind, open]);
}
