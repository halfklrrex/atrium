// @atrium/mcp-core: the Atrium MCP connector's tool logic, free of any transport. The local stdio
// server (`scripts/mcp/atrium-mcp.mjs`) and the hosted Function both build a service from a Firestore
// client and an actor, then register `defineTools(service)`. See docs/mcp-connector.md.
export { McpUserError, ID_PATTERN, assertId, userErrorText } from './errors.mjs';
export { createService, MAX_ITEMS_PER_CALL } from './service.mjs';
export { REQUEST_ID_TOOLS, defineTools, serverToolNames, toolNamesByDomain } from './tools.mjs';
export { KEY_HELD_HINT, memoryIdempotencyStore } from './service/idempotency.mjs';
export { CREATABLE_COLUMN_TYPES, convertCellValue, readableCell, toValidCell } from './values.mjs';
export { findColumn, findGroup, sortedByPosition } from './refs.mjs';
export {
  LABEL_COLORS,
  addLabelsToSettings,
  buildBoardDoc,
  buildColumn,
  buildColumnSettings,
  buildGroup,
  buildItemDoc,
  buildItemPatch,
  buildReplyDoc,
  buildUpdateDoc,
  newDocId,
  newSlugId,
  positionAfter,
  positionBetween,
  evenPositions,
  positionRightAfter,
  resolveColor,
  ts,
  validSettings,
} from './builders.mjs';
export {
  MAX_MARKDOWN_CHARS,
  appendDoc,
  docToMarkdown,
  markdownToDoc,
  richNodeTypes,
  toStoredDescription,
} from './description.mjs';
export { buildRichBody, memberResolver, resolveMentions } from './updates.mjs';
export {
  IMAGE_CONTENT,
  MAX_INLINE_IMAGE_BYTES,
  imageContentOf,
  imageIdsOf,
  sniffImageType,
} from './service/images.mjs';
