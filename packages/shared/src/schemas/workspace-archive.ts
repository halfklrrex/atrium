import { z } from 'zod';

/**
 * Archiving a workspace (WS-archive-1, docs/specs/WS-archive-1-archive-workspaces.md): the request
 * and result of the `setWorkspaceArchived` callable. The owner archives (`archived: true`) or
 * restores (`archived: false`); both are idempotent.
 */
export const setWorkspaceArchivedRequestSchema = z.object({
  /** A workspace id is one path segment: letters, digits, `-` and `_`, never a `/`. */
  workspaceId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  archived: z.boolean(),
});
export type SetWorkspaceArchivedRequest = z.infer<typeof setWorkspaceArchivedRequestSchema>;

export const setWorkspaceArchivedResultSchema = z.object({
  ok: z.literal(true),
  archived: z.boolean(),
});
export type SetWorkspaceArchivedResult = z.infer<typeof setWorkspaceArchivedResultSchema>;
