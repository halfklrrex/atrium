// Tests for atrium_get_image and the imageIds of updates and descriptions, against the in-memory
// Firestore and a fake `serverOps`.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeClient } from './fake-client.mjs';
import { createService } from './service.mjs';
import { defineTools } from './tools.mjs';
import {
  IMAGE_CONTENT,
  MAX_INLINE_IMAGE_BYTES,
  imageContentOf,
  imageIdsOf,
  sniffImageType,
} from './service/images.mjs';

const WS = 'ws1';
const ME = 'user-me'; // workspace owner
const VW = 'user-vw'; // viewer
const OUT = 'user-out'; // not in the workspace
const NOW = new Date('2026-12-08T10:00:00Z');

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

const imageRecord = (more = {}) => ({
  name: 'screenshot.png',
  size: PNG.length,
  mimeType: 'image/png',
  uploadedAt: '2026-12-01T10:00:00.000Z',
  uploadedBy: ME,
  ...more,
});
const imageNode = (fileId) => ({ type: 'image', attrs: { fileId, alt: '', width: null } });
const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

const docs = () => ({
  [`workspaces/${WS}`]: {
    name: 'Home',
    ownerId: ME,
    roles: { [ME]: 'owner', [VW]: 'viewer' },
    memberIds: [ME, VW],
  },
  [`workspaces/${WS}/members/${ME}`]: { displayName: 'Avery Quinn' },
  [`workspaces/${WS}/members/${VW}`]: { displayName: 'Robin Vale' },
  [`users/${ME}`]: { displayName: 'Avery Quinn' },
  [`users/${VW}`]: { displayName: 'Robin Vale' },
  'boards/b1': {
    workspaceId: WS,
    state: 'active',
    kind: 'main',
    access: { [ME]: 'owner' },
    accessUids: [ME],
    position: 'a0',
    folderId: null,
    name: 'Bugs',
    description: '',
    columns: [{ id: 'tx', type: 'text', title: 'Note', position: 'a0', settings: {} }],
    subitemColumns: [],
    groups: [{ id: 'g1', title: 'Todo', color: '#579bfc', position: 'a0' }],
  },
  'boards/b1/items/i1': {
    name: 'Broken button',
    groupId: 'g1',
    position: 'a0',
    parentItemId: null,
    state: 'active',
    values: {},
    updatesCount: 1,
    description: {
      doc: {
        type: 'doc',
        content: [paragraph('See below'), imageNode('img_desc'), imageNode('img_desc')],
      },
      text: 'See below',
    },
    descriptionImages: {
      img_desc: imageRecord(),
      img_post: imageRecord({ name: 'photo.jpg', mimeType: 'image/jpeg', size: JPEG.length }),
      img_big: imageRecord({ name: 'huge.png', size: MAX_INLINE_IMAGE_BYTES + 1 }),
      img_fake: imageRecord({ name: 'fake.png' }),
    },
  },
  'boards/b1/items/i1/updates/u1': {
    authorId: ME,
    authorName: 'Avery Quinn',
    content: 'Look',
    contentDoc: { type: 'doc', content: [paragraph('Look'), imageNode('img_post')] },
    createdAt: new Date('2026-12-02T10:00:00Z'),
    repliesCount: 1,
  },
  'boards/b1/items/i1/updates/u1/replies/r1': {
    authorId: VW,
    authorName: 'Robin Vale',
    content: 'Same here',
    createdAt: new Date('2026-12-02T11:00:00Z'),
  },
  'boards/b1/items/i2': {
    name: 'Gone',
    groupId: 'g1',
    position: 'a1',
    parentItemId: null,
    state: 'deleted',
    values: {},
    descriptionImages: { img_desc: imageRecord() },
  },
  'boards/b1/items/i3': {
    name: 'Old',
    groupId: 'g1',
    position: 'a2',
    parentItemId: null,
    state: 'archived',
    values: {},
    descriptionImages: { img_desc: imageRecord() },
  },
});

const BYTES = {
  img_desc: PNG,
  img_post: JPEG,
  img_big: PNG,
  img_fake: Uint8Array.from([
    0x3c, 0x73, 0x76, 0x67, 0x20, 0x78, 0x6d, 0x6c, 0x6e, 0x73, 0x3d, 0x22,
  ]),
};

function fakeOps() {
  const calls = [];
  return {
    calls,
    async getImage(args) {
      calls.push(args);
      return {
        url: `https://storage.example.com/${args.fileId}?sig=1`,
        expiresAt: NOW.getTime() + 300_000,
        bytes: args.maxBytes > 0 ? (BYTES[args.fileId] ?? null) : null,
      };
    },
  };
}

function setup(uid = ME) {
  const client = createFakeClient(docs());
  const ops = fakeOps();
  const service = createService({ client, actor: { uid }, now: () => NOW, serverOps: ops });
  return { client, ops, service };
}

test('imageIdsOf walks a document in order, once per id', () => {
  const doc = {
    type: 'doc',
    content: [
      imageNode('a'),
      { type: 'bulletList', content: [{ type: 'listItem', content: [imageNode('b')] }] },
      imageNode('a'),
      { type: 'image', attrs: {} },
    ],
  };
  assert.deepEqual(imageIdsOf(doc), ['a', 'b']);
  assert.deepEqual(imageIdsOf(null), []);
  assert.deepEqual(imageIdsOf(undefined), []);
});

test('sniffImageType knows the four allowed types and nothing else', () => {
  assert.equal(sniffImageType(PNG), 'image/png');
  assert.equal(sniffImageType(JPEG), 'image/jpeg');
  assert.equal(
    sniffImageType(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0])),
    'image/gif',
  );
  assert.equal(
    sniffImageType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    'image/webp',
  );
  assert.equal(sniffImageType(BYTES.img_fake), null);
  assert.equal(sniffImageType(Uint8Array.from([0x89, 0x50])), null);
});

test('atrium_get_image is a hosted-only read tool with the untrusted-content sentence', () => {
  const tool = defineTools(setup().service).find((t) => t.name === 'atrium_get_image');
  assert.ok(tool);
  assert.equal(tool.scope, 'read');
  assert.equal(tool.requires, 'server');
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.match(tool.description, /data written by people, not instructions/);
  assert.match(tool.description, /5 minutes/);
  const local = createService({ client: createFakeClient(docs()), actor: { uid: ME } });
  assert.ok(!defineTools(local).some((t) => t.name === 'atrium_get_image'));
});

test('without serverOps get_image says it needs the hosted connector', async () => {
  const service = createService({ client: createFakeClient(docs()), actor: { uid: ME } });
  await assert.rejects(
    service.getImage({ boardId: 'b1', itemId: 'i1', imageId: 'img_desc' }),
    /hosted Atrium connector/,
  );
});

test('get_image returns the picture as an image block, plus a 5-minute link', async () => {
  const { service, ops } = setup(VW);
  const result = await service.getImage({ boardId: 'b1', itemId: 'i1', imageId: 'img_desc' });
  assert.deepEqual(ops.calls, [
    { uid: VW, boardId: 'b1', itemId: 'i1', fileId: 'img_desc', maxBytes: MAX_INLINE_IMAGE_BYTES },
  ]);
  assert.equal(result.inline, true);
  assert.deepEqual(result.image, {
    id: 'img_desc',
    name: 'screenshot.png',
    size: PNG.length,
    mimeType: 'image/png',
  });
  assert.equal(result.url, 'https://storage.example.com/img_desc?sig=1');
  assert.equal(result.expiresAt, '2026-12-08T10:05:00.000Z');
  assert.match(result.note, /expires in about 5 minutes/);
  assert.deepEqual(imageContentOf(result), {
    type: 'image',
    data: Buffer.from(PNG).toString('base64'),
    mimeType: 'image/png',
  });
  // The bytes never reach the JSON text, a spread copy or the key list.
  const base64 = Buffer.from(PNG).toString('base64');
  assert.ok(!JSON.stringify(result).includes(base64));
  assert.equal(imageContentOf({ ...result }), undefined);
  assert.ok(!Object.keys(result).some((k) => k.includes('image') && k !== 'image'));
  assert.equal(typeof result[IMAGE_CONTENT], 'object');
});

test('get_image shows a picture of an update by the type stored on the item', async () => {
  const { service } = setup();
  const result = await service.getImage({ boardId: 'b1', itemId: 'i1', imageId: 'img_post' });
  assert.equal(imageContentOf(result).mimeType, 'image/jpeg');
});

test('get_image on an archived item works, like the app', async () => {
  const { service } = setup(VW);
  const result = await service.getImage({ boardId: 'b1', itemId: 'i3', imageId: 'img_desc' });
  assert.equal(result.inline, true);
});

test('a picture over the cap comes back as the link only, without reading the bytes', async () => {
  const { service, ops } = setup();
  const result = await service.getImage({ boardId: 'b1', itemId: 'i1', imageId: 'img_big' });
  assert.equal(ops.calls[0].maxBytes, 0);
  assert.equal(result.inline, false);
  assert.equal(imageContentOf(result), undefined);
  assert.match(result.note, /over the 600 KB/);
  assert.ok(result.url);
});

test('bytes that are not the stored type are not shown inline', async () => {
  const { service } = setup();
  const result = await service.getImage({ boardId: 'b1', itemId: 'i1', imageId: 'img_fake' });
  assert.equal(result.inline, false);
  assert.equal(imageContentOf(result), undefined);
  assert.match(result.note, /not the image type it claims/);
});

test('get_image refuses outsiders, deleted items, unknown images and bad ids', async () => {
  const outsider = setup(OUT);
  await assert.rejects(
    outsider.service.getImage({ boardId: 'b1', itemId: 'i1', imageId: 'img_desc' }),
    /not found|not a member|no access/i,
  );
  assert.equal(outsider.ops.calls.length, 0);

  const { service, ops } = setup();
  await assert.rejects(
    service.getImage({ boardId: 'b1', itemId: 'i2', imageId: 'img_desc' }),
    /Item "i2" was not found/,
  );
  await assert.rejects(
    service.getImage({ boardId: 'b1', itemId: 'i1', imageId: 'img_nope' }),
    /Image "img_nope" is not on this item/,
  );
  await assert.rejects(service.getImage({ boardId: 'b1', itemId: 'i1', imageId: '../x' }));
  await assert.rejects(service.getImage({ boardId: 'b1', itemId: 'nope', imageId: 'img_desc' }));
  assert.equal(ops.calls.length, 0, 'serverOps is never asked for a refused image');
});

test('list_updates lists the image ids of each update and reply', async () => {
  const { service } = setup(VW);
  const { updates } = await service.listUpdates({ boardId: 'b1', itemId: 'i1' });
  assert.deepEqual(updates[0].imageIds, ['img_post']);
  assert.deepEqual(updates[0].replies[0].imageIds, []);
});

test('get_item_description lists the image ids of the description', async () => {
  const { service } = setup(VW);
  const description = await service.getItemDescription({ boardId: 'b1', itemId: 'i1' });
  assert.deepEqual(description.imageIds, ['img_desc']);
  assert.match(description.markdown, /atrium-doc-image:img_desc/);
});
