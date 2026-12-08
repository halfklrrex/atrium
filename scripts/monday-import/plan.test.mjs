import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  boardSchema,
  columnRegistry,
  itemSchema,
  itemUpdateSchema,
  updateReplySchema,
} from '@atrium/shared';
import { IMPORT_VIA, buildPlan, formatReport, signedBy } from './plan.mjs';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const snapshot = () => JSON.parse(readFileSync(join(FIXTURES, 'snapshot.json'), 'utf8'));
export const planOptions = (extra = {}) => ({
  seed: 'test-seed',
  workspaceId: 'ws1',
  ownerUid: 'owner1',
  profiles: {
    owner1: { displayName: 'Avery Quinn', photoURL: null },
    ai1: { displayName: 'Atrium AI', photoURL: null },
  },
  rootPositions: ['a0', 'a1'],
  appOrigin: 'https://app.example.com',
  readAsset: (asset) => readFileSync(join(FIXTURES, asset.file)),
  now: new Date('2026-12-08T00:00:00Z'),
  ...extra,
});

const byPath = (list) => new Map(list.map((d) => [d.path, d]));
const ts = (v) => ({
  ...v,
  toDate: () => new Date(v.seconds * 1000),
  toMillis: () => v.seconds * 1000,
});

test('signatures: start, end and model forms; ordinary mentions of the names are not signatures', () => {
  assert.equal(signedBy('Ophelia: merged the PR'), 'Ophelia');
  assert.equal(signedBy('**Ophelia** here, done.'), 'Ophelia');
  assert.equal(signedBy('All done.\n\n- Ava'), 'Ava');
  assert.equal(signedBy('Shipped it — Ophelia'), 'Ophelia');
  assert.equal(signedBy('Note from the lead\nOphelia (Claude Opus 5.5) reviewed this'), 'Ophelia');
  assert.equal(signedBy("Can Ava's PR wait until tomorrow?"), null);
  assert.equal(signedBy('Please ask Ophelia about this'), null);
  assert.equal(signedBy("Ava's branch needs a rebase"), null);
  assert.equal(signedBy(''), null);
});

test('the fixture plans into valid documents with the right counts', () => {
  const { plan, report } = buildPlan(snapshot(), planOptions());
  assert.deepEqual(report.totals, {
    boards: 2,
    items: 3,
    subitems: 1,
    updates: 4,
    replies: 1,
    pictures: 1,
    pictureBytes: plan.images[0].size,
    documents: 2 + 2 + 4 + 5,
  });
  for (const board of plan.boards) assert.ok(boardSchema.safeParse(board.data).success, board.path);
  for (const item of plan.items) {
    const parsed = itemSchema.safeParse({
      ...item.data,
      createdAt: ts(item.data.createdAt),
      updatedAt: ts(item.data.updatedAt),
    });
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
    assert.equal(item.data.updatedVia, IMPORT_VIA);
    for (const column of plan.boards.find((b) => item.path.startsWith(b.path)).data.columns) {
      const value = item.data.values[column.id];
      if (value !== undefined)
        assert.equal(columnRegistry.validateCell(column, value).ok, true, column.title);
    }
  }
  for (const post of plan.posts) {
    const { id: _id, ...doc } = post.data;
    const schema = post.kind === 'update' ? itemUpdateSchema : updateReplySchema;
    assert.ok(
      schema.safeParse({ ...doc, createdAt: ts(doc.createdAt), updatedAt: ts(doc.updatedAt) })
        .success,
    );
    assert.match(doc.importedFrom, /^monday:\d+$/);
    assert.equal(doc.mentions, undefined);
    assert.ok(!JSON.stringify(doc.contentDoc ?? {}).includes('"mention"'), 'no mention chips');
    assert.deepEqual(doc.likes, []);
  }
  assert.ok(formatReport(report).length > 10);
});

test('boards: names, positions after the existing ones, columns, labels, groups in monday order', () => {
  const { plan } = buildPlan(snapshot(), planOptions());
  const [garden, choices] = plan.boards;
  assert.equal(garden.data.name, 'Garden Plan');
  assert.equal(garden.data.workspaceId, 'ws1');
  assert.deepEqual(garden.data.access, { owner1: 'owner' });
  assert.deepEqual(garden.data.derivedColumnIds, []);
  assert.ok(garden.data.position > 'a1' && choices.data.position > garden.data.position);
  assert.deepEqual(
    garden.data.groups.map((g) => [g.title, g.color]),
    [
      ['Now', '#00c875'],
      ['Later', '#a25ddc'],
    ],
  );
  assert.deepEqual(
    garden.data.columns.map((c) => [c.title, c.type]),
    [
      ['Status', 'status'],
      ['Priority', 'status'],
      ['Owner', 'people'],
      ['Due', 'date'],
      ['Spec', 'link'],
      ['Notes', 'long_text'],
      ['Area', 'dropdown'],
      ['Tags', 'tags'],
      ['Mirror', 'text'],
    ],
  );
  const status = garden.data.columns[0].settings.labels;
  assert.deepEqual(
    status.map((l) => l.label),
    ['Done', 'Working on it', 'Stuck', ''],
  );
  assert.equal(status[0].isDone, true);
  assert.deepEqual(
    garden.data.columns[7].settings.tags.map((t) => t.name),
    ['spring', 'outdoor'],
  );
});

test('items: groups, archived state, subitems, numbers in creation order, monday dates', () => {
  const { plan, report } = buildPlan(snapshot(), planOptions());
  const garden = plan.items.filter((i) => i.path.startsWith(plan.boards[0].path));
  const tomatoes = garden.find((i) => i.data.name === 'Plant tomatoes');
  const hose = garden.find((i) => i.data.name === 'Fix the hose');
  const stakes = garden.find((i) => i.data.name === 'Buy stakes');
  assert.equal(hose.data.state, 'archived');
  assert.equal(hose.data.boardSeq, 1); // created first
  assert.equal(tomatoes.data.boardSeq, 2);
  assert.equal(stakes.data.boardSeq, 1); // subitems have their own sequence
  assert.equal(stakes.data.parentItemId, tomatoes.path.split('/').at(-1));
  assert.equal(stakes.data.groupId, tomatoes.data.groupId);
  assert.equal(tomatoes.data.updatesCount, 2);
  assert.equal(tomatoes.data.createdAt.toMillis(), Date.parse('2026-10-02T09:00:00Z'));
  assert.equal(tomatoes.data.createdBy, 'owner1');
  assert.ok(!garden.some((i) => i.data.name === 'Old idea'));
  assert.deepEqual(report.boards[0].skipped, ['Old idea (deleted in monday)']);
  assert.deepEqual(plan.counters[0].data, { nextItem: 2, nextSubitem: 1 });
});

test('posts: original dates, reply counts, pictures on the item, links rewritten', () => {
  const { plan, report } = buildPlan(snapshot(), planOptions());
  const first = plan.posts.find((p) => p.data.importedFrom === 'monday:4001');
  assert.equal(first.data.createdAt.toMillis(), Date.parse('2026-10-03T10:00:00Z'));
  assert.equal(first.data.repliesCount, 1);
  assert.equal(first.data.authorId, 'owner1');
  assert.equal(first.data.authorName, 'Avery Quinn');
  const image = first.data.contentDoc.content.find((n) => n.type === 'image');
  const tomatoes = plan.items.find((i) => i.data.name === 'Plant tomatoes');
  assert.ok(tomatoes.data.descriptionImages[image.attrs.fileId]);
  assert.equal(tomatoes.data.descriptionImages[image.attrs.fileId].mimeType, 'image/png');
  assert.equal(plan.images[0].storagePath, `${tomatoes.path}/description/${image.attrs.fileId}`);
  assert.match(first.data.content, /\[Image\]/);
  assert.ok(
    JSON.stringify(first.data.contentDoc).includes(`https://app.example.com/boards/garden-plan-`),
  );
  assert.equal(report.links.unresolved.length, 0);
  assert.equal(report.pictures.unresolved.length, 1); // the PDF
  const empty = plan.posts.find((p) => p.data.importedFrom === 'monday:4004');
  assert.equal(empty.data.content, '[Empty update]');
});

test('authors: everything is the owner unless an AI uid is given; then signed posts are the AI', () => {
  const plain = buildPlan(snapshot(), planOptions());
  assert.ok(plain.plan.posts.every((p) => p.data.authorId === 'owner1'));
  assert.equal(plain.report.authors.ai, 0);
  const withAi = buildPlan(snapshot(), planOptions({ aiUid: 'ai1' }));
  const ai = withAi.plan.posts.filter((p) => p.data.authorId === 'ai1');
  assert.deepEqual(ai.map((p) => p.data.importedFrom).sort(), ['monday:4003', 'monday:4101']);
  assert.equal(ai[0].data.authorName, 'Atrium AI');
  assert.deepEqual(withAi.report.authors.aiNames, { Ophelia: 1, Ava: 1 });
  assert.equal(withAi.report.attributions.length, 2);
});

test('signatures become "Ada" in content and contentDoc; the report counts them and the other mentions', () => {
  for (const aiUid of [undefined, 'ai1']) {
    const { plan, report } = buildPlan(snapshot(), planOptions({ aiUid }));
    const post = (start) => plan.posts.find((p) => p.data.content.startsWith(start)).data;
    assert.equal(post('Looks good').content, 'Looks good\n- Ada');
    assert.equal(post('Looks good').contentDoc.content[1].content[0].text, '- Ada');
    assert.match(post('Ada (').content, /^Ada \(Antigravity\) here: leak found\./);
    assert.equal(
      post('Ada (').contentDoc.content[0].content[0].text,
      'Ada (Antigravity) here: leak found.',
    );
    assert.ok(plan.posts.every((p) => !/\b(Ophelia|Ava)\b/.test(p.data.content)));
    assert.deepEqual(
      {
        posts: report.signatures.posts,
        rewritten: report.signatures.rewritten,
        missed: report.signatures.missed,
        other: report.signatures.otherMentions,
      },
      { posts: 2, rewritten: 2, missed: [], other: 0 },
    );
    const text = formatReport(report).join('\n');
    assert.match(
      text,
      /Signatures: 2 posts signed by an AI agent \(Ophelia 1, Ava 1\), 2 signatures rewritten to "Ada", 0 other mentions/,
    );
    assert.equal(/no --ai-uid given/.test(text), !aiUid);
  }
});

test('ids depend only on the seed: same seed same paths, scratch seed other paths', () => {
  const a = buildPlan(snapshot(), planOptions());
  const b = buildPlan(snapshot(), planOptions({ now: new Date('2027-01-01T00:00:00Z') }));
  const c = buildPlan(snapshot(), planOptions({ seed: 'scratch', namePrefix: 'Scratch t1: ' }));
  const paths = (p) =>
    [...p.plan.boards, ...p.plan.items, ...p.plan.posts].map((d) => d.path).sort();
  assert.deepEqual(paths(a), paths(b));
  assert.ok(
    paths(c).every((p) => !byPath([...a.plan.boards, ...a.plan.items, ...a.plan.posts]).has(p)),
  );
  assert.equal(c.plan.boards[0].data.name, 'Scratch t1: Garden Plan');
  for (const p of paths(a)) assert.ok(!p.split('/').some((seg) => seg.includes('-')), p);
});
