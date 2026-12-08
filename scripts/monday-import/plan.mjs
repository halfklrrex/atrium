// Snapshot of the monday boards -> every Atrium document and picture the import writes, plus the
// verification report. Pure: the caller passes in the picture bytes reader, the profiles and the
// existing board positions; nothing is read or written here.
import {
  DESCRIPTION_IMAGE_MAX_BYTES,
  DESCRIPTION_IMAGE_MAX_PER_ITEM,
  UPDATE_CONTENT_DOC_MAX_BYTES,
  IMPORT_VIA_PREFIX,
  itemSchema,
  itemUpdateSchema,
  updateReplySchema,
  columnRegistry,
} from '@atrium/shared';
import {
  buildBoardDoc,
  buildItemDoc,
  evenPositions,
  positionAfter,
  sniffImageType,
  ts,
} from '@atrium/mcp-core';
import { htmlToDoc, mirrorText } from './html-to-doc.mjs';
import { assetIdOf } from './monday-api.mjs';
import {
  SIGNATURE_NAME,
  countNameMentions,
  rewriteDocSignatures,
  rewriteTextSignatures,
  signedBy,
} from './signature.mjs';
import {
  convertCell,
  createLinkRewriter,
  docId,
  fallbackColor,
  hexOf,
  mapColumn,
  slugId,
} from './map.mjs';

/** `updatedVia` of every imported item; `importedFrom` of posts is `monday:<monday post id>`. */
export const IMPORT_VIA = `${IMPORT_VIA_PREFIX}monday`;
const POST_CONTENT_MAX = 50_000;
const EMPTY_POST_TEXT = '[Empty update]';

const size = (bytes) => `${bytes} bytes (${Math.round(bytes / 1024)} KB)`;
const clip = (text, max) => [...String(text ?? '')].slice(0, max).join('');
const dateOf = (value, fallback) => {
  const parsed = value ? new Date(value) : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : fallback;
};

export { signedBy } from './signature.mjs';

/**
 * @param {object} snapshot  from `fetchSnapshot`
 * @param {object} options
 * @param {string} options.seed  makes every id deterministic for one target (project, database,
 *   workspace and run label): the same seed always gives the same ids, another seed new ones
 * @param {string} options.workspaceId
 * @param {string} options.ownerUid
 * @param {string} [options.aiUid]  posts signed "Ophelia" or "Ava" are attributed to this uid
 * @param {Record<string, {displayName?: string, photoURL?: string|null}>} options.profiles
 * @param {string[]} options.rootPositions  positions of the workspace's root boards
 * @param {string} [options.namePrefix]  put before each board name (scratch runs)
 * @param {string} options.appOrigin  for the rewritten links
 * @param {(asset: object) => Buffer|null} options.readAsset  the downloaded picture bytes
 * @param {Date} options.now
 */
export function buildPlan(snapshot, options) {
  const {
    seed,
    workspaceId,
    ownerUid,
    aiUid,
    profiles = {},
    rootPositions = [],
    namePrefix = '',
    appOrigin,
    readAsset,
    now,
  } = options;
  const mondayOwnerId = snapshot.me?.id ? String(snapshot.me.id) : null;
  const people = (mondayUserId) => (mondayUserId === mondayOwnerId ? ownerUid : null);

  // ---- ids and links first: posts and cells link to any imported item ----
  const boardsById = new Map();
  const itemsById = new Map();
  let lastPosition = [...rootPositions];
  for (const board of snapshot.boards) {
    const id = docId(seed, 'board', board.id);
    const name = clip(`${namePrefix}${board.name}`.trim() || 'Imported board', 120);
    const position = positionAfter(lastPosition);
    lastPosition = [...lastPosition, position];
    boardsById.set(String(board.id), { id, name, position });
    for (const item of board.items) {
      itemsById.set(String(item.id), {
        mondayBoardId: String(board.id),
        itemId: docId(seed, 'item', item.id),
      });
      for (const sub of item.subitems ?? []) {
        itemsById.set(String(sub.id), {
          mondayBoardId: String(board.id),
          itemId: docId(seed, 'item', sub.id),
        });
      }
    }
  }
  const links = createLinkRewriter({ items: itemsById, boards: boardsById, appOrigin });

  const plan = { boards: [], items: [], posts: [], images: [], counters: [] };
  const report = {
    boards: [],
    links: links.stats,
    pictures: { imported: 0, bytes: 0, unresolved: [] },
    authors: { owner: 0, ai: 0, aiNames: {} },
    signatures: {
      posts: 0,
      rewritten: 0,
      byName: {},
      missed: [],
      otherMentions: 0,
      aiUid: Boolean(aiUid),
    },
    attributions: [],
    problems: [],
  };

  for (const board of snapshot.boards) {
    const target = boardsById.get(String(board.id));
    const boardReport = {
      mondayId: String(board.id),
      atriumId: target.id,
      name: target.name,
      groups: [],
      columns: [],
      items: 0,
      subitems: 0,
      archived: 0,
      skipped: [],
      updates: 0,
      replies: 0,
      pictures: 0,
      pictureBytes: 0,
    };
    report.boards.push(boardReport);

    // ---- columns ----
    const columnPositions = evenPositions(board.columns.length || 1);
    const mapped = [];
    board.columns.forEach((column, i) => {
      if (column.archived) {
        boardReport.columns.push({
          title: column.title,
          mondayType: column.type,
          skipped: 'archived in monday',
        });
        return;
      }
      const m = mapColumn(column, { seed: `${seed}/${board.id}`, position: columnPositions[i] });
      if (!m) return;
      m.mondayId = column.id;
      m.stats = { nonEmpty: 0, imported: 0, refused: [], partial: [] };
      m.tags = [];
      mapped.push(m);
    });

    // ---- groups (monday order) ----
    const groupsSorted = [...board.groups]
      .filter((g) => !g.archived && !g.deleted)
      .sort((a, b) => Number(a.position) - Number(b.position));
    const groupPositions = evenPositions(Math.max(groupsSorted.length, 1));
    const groups = groupsSorted.map((g, i) => ({
      id: slugId(`${seed}/${board.id}`, 'group', g.id),
      title: clip(String(g.title ?? '').trim() || 'Group', 120),
      color: hexOf(g.color) ?? fallbackColor(i),
      position: groupPositions[i],
    }));
    const groupIdOf = new Map(groupsSorted.map((g, i) => [String(g.id), groups[i].id]));
    let fallbackGroup = null;
    const groupFor = (mondayGroupId) => {
      const known = groupIdOf.get(String(mondayGroupId));
      if (known) return known;
      if (!fallbackGroup) {
        fallbackGroup = {
          id: slugId(`${seed}/${board.id}`, 'group', '__imported'),
          title: 'Imported (no group)',
          color: '#c4c4c4',
          position: positionAfter(groups.map((g) => g.position)),
        };
        groups.push(fallbackGroup);
        report.problems.push(
          `${target.name}: items whose monday group is archived or missing went to "Imported (no group)"`,
        );
      }
      return fallbackGroup.id;
    };

    // ---- items: positions per group in monday's order, numbers in creation order ----
    const active = board.items.filter((item) => {
      if (item.state === 'deleted') {
        boardReport.skipped.push(`${item.name} (deleted in monday)`);
        return false;
      }
      return true;
    });
    const byGroup = new Map();
    for (const item of active) {
      const g = groupFor(item.group?.id);
      byGroup.set(g, [...(byGroup.get(g) ?? []), item]);
    }
    const positionOf = new Map();
    for (const list of byGroup.values()) {
      const positions = evenPositions(list.length);
      list.forEach((item, i) => positionOf.set(String(item.id), positions[i]));
    }
    const byCreation = (a, b) =>
      dateOf(a.created_at, now) - dateOf(b.created_at, now) || Number(a.id) - Number(b.id);
    const boardSeqOf = new Map();
    [...active].sort(byCreation).forEach((item, i) => boardSeqOf.set(String(item.id), i + 1));
    const subitemsAll = active.flatMap((item) =>
      (item.subitems ?? []).filter((s) => s.state !== 'deleted').map((s) => ({ s, parent: item })),
    );
    [...subitemsAll]
      .sort((a, b) => byCreation(a.s, b.s))
      .forEach(({ s }, i) => boardSeqOf.set(String(s.id), i + 1));

    const writeItem = (item, { parent }) => {
      const atrium = itemsById.get(String(item.id));
      const isSub = Boolean(parent);
      const values = {};
      if (!isSub) {
        const cells = new Map((item.column_values ?? []).map((c) => [c.id, c]));
        for (const m of mapped) {
          const cell = cells.get(m.mondayId);
          if (!cell || (!cell.text && (cell.value === null || cell.value === undefined))) continue;
          const result = convertCell(m, cell, {
            rewriteText: links.rewriteText,
            rewriteUrl: links.rewriteUrl,
            people,
            tags: m.tags,
          });
          if (result.empty) continue;
          m.stats.nonEmpty += 1;
          if (result.refused) {
            m.stats.refused.push(`${item.name}: ${result.refused} ("${clip(cell.text, 60)}")`);
            continue;
          }
          if (result.partial) m.stats.partial.push(`${item.name}: ${result.partial}`);
          m.stats.imported += 1;
          values[m.def.id] = result.value;
        }
      } else if ((item.column_values ?? []).some((c) => c.text)) {
        report.problems.push(
          `${target.name}: subitem "${item.name}" has cell values, which are not imported (subitems keep their name and posts)`,
        );
      }

      // Posts and their pictures.
      const descriptionImages = {};
      const updates = item.updates ?? [];
      for (const update of updates) {
        const updateId = docId(seed, 'update', update.id);
        writePost(update, {
          kind: 'update',
          path: `boards/${target.id}/items/${atrium.itemId}/updates/${updateId}`,
          id: updateId,
          itemId: atrium.itemId,
          repliesCount: (update.replies ?? []).length,
        });
        boardReport.updates += 1;
        for (const reply of update.replies ?? []) {
          const replyId = docId(seed, 'reply', reply.id);
          writePost(reply, {
            kind: 'reply',
            path: `boards/${target.id}/items/${atrium.itemId}/updates/${updateId}/replies/${replyId}`,
            id: replyId,
            updateId,
          });
          boardReport.replies += 1;
        }
      }

      function writePost(post, where) {
        const plainText = String(post.text_body ?? '');
        // Signed by an AI agent: the AI account is the author (when --ai-uid is given) and the
        // signature becomes "Ada" either way (owner decision, 2026-12-08).
        const signer = signedBy(plainText);
        const authorId = signer && aiUid ? aiUid : ownerUid;
        if (signer && aiUid) {
          report.authors.ai += 1;
          report.authors.aiNames[signer] = (report.authors.aiNames[signer] ?? 0) + 1;
        } else report.authors.owner += 1;
        const created = dateOf(post.created_at, now);
        const converted = htmlToDoc(post.body, {
          rewriteHref: links.rewriteUrl,
          rewriteText: links.rewriteText,
          resolveImage: (src) => {
            const assetId = assetIdOf(src);
            const asset = assetId ? snapshot.assets?.[assetId] : null;
            if (!asset?.file) {
              report.pictures.unresolved.push(
                `${item.name}: ${asset?.error ?? 'not downloaded'} (${clip(src, 100)})`,
              );
              return null;
            }
            const bytes = readAsset(asset);
            const mimeType = bytes ? sniffImageType(bytes) : null;
            if (!bytes || !mimeType) {
              report.pictures.unresolved.push(
                `${item.name}: "${asset.name}" is not a PNG, JPEG, GIF or WebP picture`,
              );
              return null;
            }
            if (bytes.length > DESCRIPTION_IMAGE_MAX_BYTES) {
              report.pictures.unresolved.push(`${item.name}: "${asset.name}" is over 10 MB`);
              return null;
            }
            const fileId = docId(seed, 'image', atrium.itemId, assetId);
            if (!descriptionImages[fileId]) {
              if (Object.keys(descriptionImages).length >= DESCRIPTION_IMAGE_MAX_PER_ITEM) {
                report.pictures.unresolved.push(
                  `${item.name}: more than ${DESCRIPTION_IMAGE_MAX_PER_ITEM} pictures on one item`,
                );
                return null;
              }
              descriptionImages[fileId] = {
                name: clip(asset.name || `image-${assetId}`, 255),
                size: bytes.length,
                mimeType,
                uploadedAt: created.toISOString(),
                uploadedBy: authorId,
              };
              plan.images.push({
                storagePath: `boards/${target.id}/items/${atrium.itemId}/description/${fileId}`,
                file: asset.file,
                mimeType,
                size: bytes.length,
              });
              report.pictures.imported += 1;
              report.pictures.bytes += bytes.length;
              boardReport.pictures += 1;
              boardReport.pictureBytes += bytes.length;
            }
            return { fileId };
          },
        });
        let contentDoc = converted.doc;
        let rewritten = 0;
        let missed = 0;
        if (signer) {
          ({
            doc: contentDoc,
            rewritten,
            missed,
          } = rewriteDocSignatures(contentDoc, SIGNATURE_NAME));
        }
        let content = mirrorText(contentDoc);
        if (!content) {
          // Nothing in the HTML: fall back to monday's own text, then to a marker.
          let text = links.rewriteText(plainText).trim();
          if (signer) ({ text, rewritten } = rewriteTextSignatures(text, SIGNATURE_NAME));
          missed = 0;
          content = text || EMPTY_POST_TEXT;
          contentDoc = {
            type: 'doc',
            content: content
              .split('\n')
              .map((line) =>
                line
                  ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
                  : { type: 'paragraph' },
              ),
          };
          if (content === EMPTY_POST_TEXT)
            report.problems.push(
              `${item.name}: an empty monday post was imported as "${EMPTY_POST_TEXT}"`,
            );
        }
        if (
          JSON.stringify(contentDoc).length > UPDATE_CONTENT_DOC_MAX_BYTES ||
          content.length > POST_CONTENT_MAX
        ) {
          content = clip(content, POST_CONTENT_MAX);
          contentDoc = {
            type: 'doc',
            content: content
              .split('\n')
              .map((line) =>
                line
                  ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
                  : { type: 'paragraph' },
              ),
          };
          if (JSON.stringify(contentDoc).length > UPDATE_CONTENT_DOC_MAX_BYTES)
            contentDoc = undefined;
          report.problems.push(`${item.name}: a very long post was imported as plain text`);
        }
        if (signer) {
          report.signatures.posts += 1;
          report.signatures.rewritten += rewritten;
          report.signatures.byName[signer] = (report.signatures.byName[signer] ?? 0) + 1;
          if (rewritten === 0 || missed > 0) {
            report.signatures.missed.push(
              `monday post ${post.id} (${signer}): ${missed || 'no'} signature${missed === 1 ? '' : 's'} left as written`,
            );
          }
          report.attributions.push({
            mondayPostId: String(post.id),
            name: signer,
            rewritten,
            author: aiUid ? 'ai' : 'owner',
            firstLine: clip(content.split('\n')[0], 80),
          });
        }
        report.signatures.otherMentions += countNameMentions(content);
        const profile = profiles[authorId] ?? {};
        const stamp = ts(created);
        const doc = {
          ...(where.kind === 'update' ? { itemId: where.itemId } : { updateId: where.updateId }),
          authorId,
          ...(profile.displayName ? { authorName: clip(profile.displayName, 200) } : {}),
          ...(profile.photoURL !== undefined ? { authorPhotoUrl: profile.photoURL ?? null } : {}),
          content,
          ...(contentDoc ? { contentDoc } : {}),
          importedFrom: `monday:${post.id}`,
          likes: [],
          ...(where.kind === 'update' ? { repliesCount: where.repliesCount } : {}),
          createdAt: stamp,
          updatedAt: stamp,
        };
        const schema = where.kind === 'update' ? itemUpdateSchema : updateReplySchema;
        const parsed = schema.safeParse(doc);
        if (!parsed.success) {
          throw new Error(
            `The ${where.kind} for monday post ${post.id} is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
          );
        }
        // The web app also stores the id inside the document.
        plan.posts.push({ kind: where.kind, path: where.path, data: { id: where.id, ...doc } });
      }

      const name = clip(String(item.name ?? '').trim(), 500) || '(untitled)';
      const doc = buildItemDoc({
        uid: ownerUid,
        name,
        groupId: isSub ? groupFor(parent.group?.id) : groupFor(item.group?.id),
        position: isSub ? item.__position : positionOf.get(String(item.id)),
        values,
        now: dateOf(item.created_at, now),
        parentItemId: isSub ? itemsById.get(String(parent.id)).itemId : null,
        via: IMPORT_VIA,
      });
      doc.updatedAt = ts(dateOf(item.updated_at, dateOf(item.created_at, now)));
      if (item.state === 'archived') {
        doc.state = 'archived';
        boardReport.archived += 1;
      }
      doc.updatesCount = updates.length;
      doc.boardSeq = boardSeqOf.get(String(item.id));
      if (Object.keys(descriptionImages).length) doc.descriptionImages = descriptionImages;
      const checked = itemSchema.safeParse(doc);
      if (!checked.success) {
        throw new Error(
          `Item for monday ${item.id} is not valid: ${checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
        );
      }
      plan.items.push({
        path: `boards/${target.id}/items/${atrium.itemId}`,
        boardId: target.id,
        isSubitem: isSub,
        createdAt: dateOf(item.created_at, now),
        data: doc,
      });
      if (isSub) boardReport.subitems += 1;
      else boardReport.items += 1;
    };

    for (const item of active) {
      writeItem(item, {});
      const subs = (item.subitems ?? []).filter((s) => s.state !== 'deleted');
      const positions = evenPositions(subs.length || 1);
      subs.forEach((s, i) => {
        s.__position = positions[i];
        writeItem(s, { parent: item });
      });
    }

    // Tags seen in the cells become the column's tags.
    for (const m of mapped) {
      if (m.def.type === 'tags') m.def.settings = { tags: m.tags };
      const check = columnRegistry.parseSettings(m.def.type, m.def.settings);
      if (!check.success)
        throw new Error(`Column "${m.def.title}": settings not valid (${check.error})`);
    }
    for (const g of groups) {
      boardReport.groups.push({
        title: g.title,
        items: active.filter((item) => groupFor(item.group?.id) === g.id).length,
      });
    }
    for (const m of mapped) {
      boardReport.columns.push({
        title: m.def.title,
        mondayType: m.mondayType,
        atriumType: m.def.type,
        kind: m.kind,
        nonEmpty: m.stats.nonEmpty,
        imported: m.stats.imported,
        refused: m.stats.refused,
        partial: m.stats.partial,
        notes: m.notes,
        labels: m.def.type === 'status' ? m.def.settings.labels.length : undefined,
      });
    }

    const boardDoc = buildBoardDoc({
      workspaceId,
      uid: ownerUid,
      name: target.name,
      description: clip(board.description ?? '', 1000),
      position: target.position,
      now,
      structure: {
        columns: mapped.map((m) => m.def),
        groups: groups.length
          ? groups
          : [{ id: slugId(seed, board.id, 'g'), title: 'Group', color: '#579bfc', position: 'a0' }],
        itemTerminology: 'item',
      },
    });
    plan.boards.push({ path: `boards/${target.id}`, mondayId: String(board.id), data: boardDoc });
    const subCount = boardReport.subitems;
    plan.counters.push({
      path: `boards/${target.id}/counters/items`,
      data: { nextItem: active.length, nextSubitem: subCount },
    });
  }

  report.totals = {
    boards: plan.boards.length,
    items: plan.items.filter((i) => !i.isSubitem).length,
    subitems: plan.items.filter((i) => i.isSubitem).length,
    updates: plan.posts.filter((p) => p.kind === 'update').length,
    replies: plan.posts.filter((p) => p.kind === 'reply').length,
    pictures: plan.images.length,
    pictureBytes: plan.images.reduce((sum, i) => sum + i.size, 0),
    documents: plan.boards.length + plan.counters.length + plan.items.length + plan.posts.length,
  };
  return { plan, report };
}

/** The report as text lines (printed, and saved under .private/ with names in it). */
export function formatReport(report, { verbose = false } = {}) {
  const lines = [];
  const t = report.totals;
  lines.push(
    `Totals: ${t.boards} boards, ${t.items} items (+${t.subitems} subitems), ${t.updates} updates, ${t.replies} replies, ` +
      `${t.pictures} pictures (${size(t.pictureBytes)}), ${t.documents} documents`,
  );
  for (const b of report.boards) {
    lines.push('', `Board "${b.name}" (monday ${b.mondayId} -> boards/${b.atriumId})`);
    lines.push(
      `  items ${b.items} (+${b.subitems} subitems, ${b.archived} archived), updates ${b.updates}, replies ${b.replies}, pictures ${b.pictures} (${size(b.pictureBytes)})`,
    );
    lines.push(`  groups (${b.groups.length}):`);
    for (const g of b.groups) lines.push(`    ${String(g.items).padStart(4)}  ${g.title}`);
    lines.push(`  columns (${b.columns.filter((c) => !c.skipped).length}):`);
    for (const c of b.columns) {
      if (c.skipped) {
        lines.push(`    ${c.title}: skipped (${c.skipped})`);
        continue;
      }
      const labels = c.labels ? `, ${c.labels} labels` : '';
      lines.push(
        `    ${c.title}: ${c.mondayType} -> ${c.atriumType}${labels}; ${c.imported}/${c.nonEmpty} cells${c.refused.length ? `, ${c.refused.length} refused` : ''}${c.partial.length ? `, ${c.partial.length} partial` : ''}`,
      );
      for (const note of c.notes) lines.push(`      note: ${note}`);
      for (const r of verbose ? c.refused : c.refused.slice(0, 5))
        lines.push(`      refused: ${r}`);
      for (const p of verbose ? c.partial : c.partial.slice(0, 5))
        lines.push(`      partial: ${p}`);
    }
    for (const s of b.skipped) lines.push(`  skipped: ${s}`);
  }
  lines.push(
    '',
    `Authors: ${report.authors.owner} posts by the owner, ${report.authors.ai} by the AI account${
      report.authors.ai
        ? ` (${Object.entries(report.authors.aiNames)
            .map(([n, c]) => `${n} ${c}`)
            .join(', ')})`
        : ''
    }`,
  );
  const sig = report.signatures;
  lines.push(
    `Signatures: ${sig.posts} posts signed by an AI agent${
      sig.posts
        ? ` (${Object.entries(sig.byName)
            .map(([n, c]) => `${n} ${c}`)
            .join(', ')})`
        : ''
    }, ` +
      `${sig.rewritten} signatures rewritten to "${SIGNATURE_NAME}", ${sig.otherMentions} other mentions of the names left as written`,
  );
  if (sig.posts && !sig.aiUid)
    lines.push(
      '  note: no --ai-uid given, so the signed posts stay under the owner (signatures are still rewritten)',
    );
  for (const m of verbose ? sig.missed : sig.missed.slice(0, 10))
    lines.push(`  not rewritten: ${m}`);
  lines.push(
    `Links: ${report.links.rewritten} monday links rewritten, ${report.links.unresolved.length} unresolved`,
  );
  for (const u of verbose ? report.links.unresolved : report.links.unresolved.slice(0, 10))
    lines.push(`  unresolved: ${u}`);
  lines.push(
    `Pictures: ${report.pictures.imported} imported (${size(report.pictures.bytes)}), ${report.pictures.unresolved.length} not imported`,
  );
  for (const u of report.pictures.unresolved) lines.push(`  not imported: ${u}`);
  for (const p of report.problems) lines.push(`Problem: ${p}`);
  return lines;
}
