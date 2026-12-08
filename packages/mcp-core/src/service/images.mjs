// Service method: inline images (the pictures pasted into an item's description, updates and
// replies). They are stored once per item, in `items/{id}.descriptionImages` keyed by fileId, and the
// rich text only holds the fileId (`atrium-doc-image:<id>` in the markdown). Reading the bytes needs
// Cloud Storage, so it goes through `serverOps.getImage`, which only the hosted Function provides; it
// runs the `getDescriptionImageUrl` callable's own checks again. Receives the shared helpers of
// `createService` (see ../service.mjs).
import { descriptionImagesSchema } from '@atrium/shared';
import { McpUserError, assertId } from '../errors.mjs';

/**
 * Largest picture returned inline. MCP clients cap one tool result at about 1 MB (Claude's apps
 * refuse larger results), and base64 adds a third: 600 KB becomes about 820 KB of text, which leaves
 * room for the JSON part. A larger picture comes back as a link only.
 */
export const MAX_INLINE_IMAGE_BYTES = 600 * 1024;

export const IMAGES_NEED_HOSTED_MESSAGE =
  'Images need the hosted Atrium connector (file storage); the local server cannot read them.';

/**
 * Where a tool result carries an MCP image block. A symbol key never reaches `JSON.stringify`, the
 * control-character filter or the audit log, so the bytes travel only to the image block.
 */
export const IMAGE_CONTENT = Symbol.for('atrium.mcp.imageContent');

/** The image block of a tool result, or `undefined`. */
export function imageContentOf(result) {
  if (!result || typeof result !== 'object') return undefined;
  const block = result[IMAGE_CONTENT];
  if (!block || typeof block.data !== 'string' || typeof block.mimeType !== 'string') {
    return undefined;
  }
  return block;
}

/** The image type the bytes really are (PNG, JPEG, GIF or WebP signature), or `null`. */
export function sniffImageType(bytes) {
  const b = bytes;
  if (!b || b.length < 12) return null;
  const at = (offset, ...values) => values.every((v, i) => b[offset + i] === v);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) {
    return 'image/gif';
  }
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

/** The fileIds of the image nodes of a rich-text document, in order, without repeats. */
export function imageIdsOf(doc) {
  const ids = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'image' && typeof node.attrs?.fileId === 'string' && node.attrs.fileId) {
      if (!ids.includes(node.attrs.fileId)) ids.push(node.attrs.fileId);
    }
    if (Array.isArray(node.content)) node.content.forEach(walk);
  };
  walk(doc);
  return ids;
}

export function imagesService(h, serverOps) {
  const { client, uid, loadBoard, iso } = h;

  return {
    async getImage({ boardId, itemId, imageId }) {
      if (!serverOps?.getImage) throw new McpUserError(IMAGES_NEED_HOSTED_MESSAGE);
      await loadBoard(boardId, 'view');
      assertId(itemId, 'itemId');
      assertId(imageId, 'imageId');
      // Like the app: an archived item's pictures still show; a deleted item is gone.
      const item = await client.getDoc(`boards/${boardId}/items/${itemId}`);
      if (!item || item.state === 'deleted') {
        throw new McpUserError(`Item "${itemId}" was not found on this board.`, 'not_found');
      }
      const parsed = descriptionImagesSchema.safeParse(item.descriptionImages ?? {});
      const image = parsed.success ? parsed.data[imageId] : undefined;
      if (!image) {
        throw new McpUserError(
          `Image "${imageId}" is not on this item. Image ids come from atrium_list_updates (imageIds) and atrium_get_item_description (imageIds).`,
          'not_found',
        );
      }

      const inlineWanted = image.size <= MAX_INLINE_IMAGE_BYTES;
      const got = await serverOps.getImage({
        uid,
        boardId,
        itemId,
        fileId: imageId,
        maxBytes: inlineWanted ? MAX_INLINE_IMAGE_BYTES : 0,
      });

      let inline;
      let note;
      if (!inlineWanted) {
        note = `The picture is ${Math.ceil(image.size / 1024)} KB, over the ${MAX_INLINE_IMAGE_BYTES / 1024} KB the connector returns inline; open the link instead.`;
      } else if (!got.bytes || got.bytes.length === 0) {
        note = 'The picture could not be read from storage; open the link instead.';
      } else if (got.bytes.length > MAX_INLINE_IMAGE_BYTES) {
        note = `The stored picture is over ${MAX_INLINE_IMAGE_BYTES / 1024} KB; open the link instead.`;
      } else if (sniffImageType(got.bytes) !== image.mimeType) {
        note = 'The stored file is not the image type it claims to be, so it is not shown inline.';
      } else {
        inline = {
          type: 'image',
          data: Buffer.from(got.bytes).toString('base64'),
          mimeType: image.mimeType,
        };
      }

      const result = {
        itemId,
        image: { id: imageId, name: image.name, size: image.size, mimeType: image.mimeType },
        inline: Boolean(inline),
        url: got.url,
        expiresAt: iso(new Date(got.expiresAt)),
        note:
          (note ? `${note} ` : '') +
          'The link is private and expires in about 5 minutes; do not share it or store it.',
      };
      if (inline)
        Object.defineProperty(result, IMAGE_CONTENT, { value: inline, enumerable: false });
      return result;
    },
  };
}
