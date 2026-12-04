import { useCallback } from 'react';
import { useAuth } from '../../auth/auth-context';
import { createUpdate } from '../../data/updates';
import type { UpdateBody } from './update-doc';

/** Writes a new update on an item as the signed-in user; shared by the inline and pinned composers. */
export function usePostUpdate(boardId: string, itemId: string) {
  const { user } = useAuth();
  const uid = user?.uid ?? '';
  const displayName = user?.displayName ?? user?.email ?? undefined;
  const photoURL = user?.photoURL ?? null;
  return useCallback(
    async (body: UpdateBody): Promise<string | void> => {
      if (!uid) return;
      return createUpdate({
        boardId,
        itemId,
        authorId: uid,
        authorName: displayName,
        authorPhotoUrl: photoURL,
        content: body.content,
        contentDoc: body.contentDoc,
        mentions: body.mentions,
      });
    },
    [boardId, itemId, uid, displayName, photoURL],
  );
}
