import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

/**
 * Which posts of one feed are open for editing. Opening a post closes the others that have no
 * changes; one with unsaved changes stays open, so nothing typed is lost.
 */
export interface EditSession {
  isEditing: (key: string) => boolean;
  start: (key: string) => void;
  stop: (key: string) => void;
  setDirty: (key: string, dirty: boolean) => void;
}

/** Keys for the session: an update and a reply can share a document id. */
export const updateEditKey = (updateId: string) => `update:${updateId}`;
export const replyEditKey = (replyId: string) => `reply:${replyId}`;

export function useEditSessionState(): EditSession {
  const [open, setOpen] = useState<readonly string[]>([]);
  const dirty = useRef(new Set<string>());
  const start = useCallback((key: string) => {
    setOpen((prev) => [...prev.filter((k) => k !== key && dirty.current.has(k)), key]);
  }, []);
  const stop = useCallback((key: string) => {
    dirty.current.delete(key);
    setOpen((prev) => prev.filter((k) => k !== key));
  }, []);
  const setDirty = useCallback((key: string, value: boolean) => {
    if (value) dirty.current.add(key);
    else dirty.current.delete(key);
  }, []);
  return useMemo(
    () => ({ isEditing: (key: string) => open.includes(key), start, stop, setDirty }),
    [open, start, stop, setDirty],
  );
}

/** Provided by the feed; reply threads read it. */
export const EditSessionContext = createContext<EditSession | null>(null);

/** The feed's session, or a local one when rendered on its own (a reply thread in a test). */
export function useEditSession(): EditSession {
  const shared = useContext(EditSessionContext);
  const local = useEditSessionState();
  return shared ?? local;
}
