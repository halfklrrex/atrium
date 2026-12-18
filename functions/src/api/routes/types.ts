import type { McpService } from '@atrium/mcp-core';
import type { Request, Response } from 'express';
import type { ApiAuthInfo } from '../auth';
import { ApiError } from '../errors';
import { WORKSPACE_ARCHIVED_MESSAGE } from '../../lib/workspace-archive';

/** What a route handler gets. It returns the JSON body (status 200, or what it set with `res.status`) or throws. */
export interface RouteContext {
  req: Request;
  res: Response;
  auth: ApiAuthInfo;
  service: McpService;
  /** WS-archive-1: true when the board's workspace is archived (read-only). */
  isBoardArchived: (boardId: string) => Promise<boolean>;
}

export type RouteHandler = (ctx: RouteContext) => Promise<unknown>;

export interface RouteDef {
  method: 'get' | 'post' | 'patch';
  path: string;
  /** The scope the token needs. */
  scope: 'read' | 'write';
  handler: RouteHandler;
}

/** The board a call concerned, for the audit entry. */
export const noteBoard = (res: Response, boardId: string): void => {
  res.locals.boardId = boardId;
};

/** Write routes call this first: an archived workspace is read-only (WS-archive-1), the same `read_only` answer as a viewer's. */
export const assertBoardWritable = async (
  isBoardArchived: RouteContext['isBoardArchived'],
  boardId: string,
): Promise<void> => {
  if (await isBoardArchived(boardId)) {
    throw new ApiError(403, 'read_only', WORKSPACE_ARCHIVED_MESSAGE);
  }
};
