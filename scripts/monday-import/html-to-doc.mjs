// monday.com update HTML -> the rich-text document Atrium's update composer stores (`contentDoc`,
// ProseMirror JSON) plus its plain-text mirror (`content`), built the way the web app builds them
// (apps/web/src/components/item-card/update-doc.ts).
//
// No HTML parser dependency: a small tolerant tokenizer builds an element tree, and only the nodes
// and marks Atrium's renderer knows are produced (paragraph, heading level 2, bullet and ordered
// lists, blockquote, code block, divider, table, image, hard break; bold, italic, underline, strike,
// code, link). Everything else keeps its text. monday @mentions become plain "@Name" text, never
// mention chips: a chip would notify the person when the post is written.
import { docToText, isEmptyDoc } from '@atrium/shared';

const VOID = new Set(['br', 'img', 'hr', 'input', 'meta', 'link', 'col', 'wbr', 'source']);
const SKIP = new Set(['script', 'style', 'head', 'title', 'template', 'svg', 'iframe', 'object']);
const BLOCK = new Set([
  'p',
  'div',
  'section',
  'article',
  'header',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'hr',
  'img',
  'figure',
  'figcaption',
  'dl',
  'dt',
  'dd',
]);
const MARK_TAGS = {
  strong: 'bold',
  b: 'bold',
  em: 'italic',
  i: 'italic',
  u: 'underline',
  s: 'strike',
  strike: 'strike',
  del: 'strike',
  code: 'code',
};

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  times: '×',
  rarr: '→',
  larr: '←',
  laquo: '«',
  raquo: '»',
  zwj: '‍',
  zwnj: '‌',
};

/** Decodes HTML character references (named, decimal and hex). Unknown names stay as written. */
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, ref) => {
    if (ref[0] === '#') {
      const code =
        ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : Number(ref.slice(1));
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    return NAMED_ENTITIES[ref.toLowerCase()] ?? whole;
  });
}

const ATTR = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const TOKEN =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/\s*([a-zA-Z][a-zA-Z0-9-]*)\s*>|<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^>]*?)?)\s*(\/?)>|[^<]+|</g;

function parseAttrs(source) {
  const attrs = {};
  for (const match of (source ?? '').matchAll(ATTR)) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
  }
  return attrs;
}

/** HTML -> `{ tag: '#root', children }` element tree. Tolerant of unclosed and stray tags. */
export function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  let skipDepth = 0;
  for (const match of String(html ?? '').matchAll(TOKEN)) {
    const [whole, closing, opening, attrSource, selfClose] = match;
    if (whole.startsWith('<!')) continue;
    if (closing) {
      const tag = closing.toLowerCase();
      if (skipDepth > 0) {
        if (SKIP.has(tag)) skipDepth -= 1;
        continue;
      }
      const at = stack.findLastIndex((n) => n.tag === tag);
      if (at > 0) stack.length = at;
      continue;
    }
    if (opening) {
      const tag = opening.toLowerCase();
      if (skipDepth > 0 || SKIP.has(tag)) {
        if (SKIP.has(tag) && !selfClose) skipDepth += 1;
        continue;
      }
      const node = { tag, attrs: parseAttrs(attrSource), children: [] };
      // A new list item or paragraph closes an open one at the same level, as browsers do.
      if (tag === 'li' || tag === 'p' || tag === 'tr' || tag === 'td' || tag === 'th') {
        const closes =
          tag === 'li' ? ['li'] : tag === 'p' ? ['p'] : tag === 'tr' ? ['tr'] : ['td', 'th'];
        const top = stack.at(-1);
        if (closes.includes(top.tag)) stack.pop();
      }
      stack.at(-1).children.push(node);
      if (!VOID.has(tag) && !selfClose) stack.push(node);
      continue;
    }
    if (skipDepth > 0) continue;
    stack.at(-1).children.push({ text: decodeEntities(whole) });
  }
  return root;
}

const isMention = (node) => {
  const type = (node.attrs['data-mention-type'] ?? '').toLowerCase();
  const cls = node.attrs.class ?? '';
  return type === 'user' || type === 'team' || /\buser_mention\b|\bmention\b/.test(cls);
};

const sameMarks = (a = [], b = []) => JSON.stringify(a) === JSON.stringify(b);

/** Adds a text node, merging it into the previous one when the marks are the same. */
function pushText(inline, text, marks) {
  if (!text) return;
  const last = inline.at(-1);
  if (last && last.type === 'text' && sameMarks(last.marks, marks)) {
    last.text += text;
    return;
  }
  inline.push(marks.length ? { type: 'text', text, marks } : { type: 'text', text });
}

/** Collapses white space and trims a paragraph's inline content (not inside code). */
function tidyInline(inline) {
  const out = [];
  for (const node of inline) {
    if (node.type !== 'text' || node.marks?.some((m) => m.type === 'code')) {
      out.push(node);
      continue;
    }
    const text = node.text.replace(/[ \t\r\n\f]+/g, ' ');
    const prev = out.at(-1);
    const prevEndsSpace =
      !prev || prev.type === 'hardBreak' || (prev.type === 'text' && /\s$/.test(prev.text));
    const cleaned = prevEndsSpace ? text.replace(/^ /, '') : text;
    if (cleaned) out.push({ ...node, text: cleaned });
  }
  // Trim the end (and spaces right before a hard break).
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const node = out[i];
    const next = out[i + 1];
    if (node.type === 'text' && (!next || next.type === 'hardBreak')) {
      const trimmed = node.text.replace(/ +$/, '');
      if (trimmed) out[i] = { ...node, text: trimmed };
      else out.splice(i, 1);
    }
  }
  while (out.at(-1)?.type === 'hardBreak') out.pop();
  while (out[0]?.type === 'hardBreak') out.shift();
  return out;
}

/**
 * Converts monday update HTML to `{ doc, images, unresolvedImages }`.
 *
 * @param {string} html
 * @param {object} [options]
 * @param {(src: string, alt: string) => ({ fileId: string } | null)} [options.resolveImage]
 *   the stored image for an `<img>` (null: shown as "[Image not imported]" text)
 * @param {(href: string) => string} [options.rewriteHref]  link rewriting (monday item links)
 * @param {(text: string) => string} [options.rewriteText]  the same for addresses inside text
 */
export function htmlToDoc(
  html,
  { resolveImage = () => null, rewriteHref = (h) => h, rewriteText = (t) => t } = {},
) {
  const images = [];
  const unresolvedImages = [];
  const tree = parseHtml(html);

  function inlineOf(nodes, marks, inline) {
    for (const node of nodes) {
      if ('text' in node) {
        // monday addresses typed as plain text are rewritten too, not only `href`s.
        pushText(inline, rewriteText(node.text), marks);
        continue;
      }
      const { tag } = node;
      if (tag === 'br') {
        inline.push({ type: 'hardBreak' });
        continue;
      }
      if (tag === 'a' && isMention(node)) {
        const text = flatText(node).trim();
        pushText(inline, text.startsWith('@') || !text ? text : `@${text}`, marks);
        continue;
      }
      let next = marks;
      const mark = MARK_TAGS[tag];
      if (mark && !marks.some((m) => m.type === mark)) next = [...marks, { type: mark }];
      if (tag === 'a' && node.attrs.href && /^(https?:|mailto:)/i.test(node.attrs.href.trim())) {
        const href = rewriteHref(node.attrs.href.trim());
        next = [...next.filter((m) => m.type !== 'link'), { type: 'link', attrs: { href } }];
        // A link whose text is its own address shows the new address.
        if (flatText(node).trim() === node.attrs.href.trim()) {
          pushText(inline, href, next);
          continue;
        }
      }
      inlineOf(node.children, next, inline);
    }
  }

  function flatText(node) {
    if ('text' in node) return node.text;
    if (node.tag === 'br') return '\n';
    return node.children.map(flatText).join('');
  }

  function imageNode(node) {
    const src = (node.attrs.src ?? '').trim();
    const alt = (node.attrs.alt ?? '').trim();
    const resolved = src ? resolveImage(src, alt) : null;
    if (resolved?.fileId) {
      images.push(resolved.fileId);
      return { type: 'image', attrs: { fileId: resolved.fileId, alt: '', width: null } };
    }
    unresolvedImages.push(src);
    return {
      type: 'paragraph',
      content: [{ type: 'text', text: '[Image not imported]', marks: [{ type: 'italic' }] }],
    };
  }

  /** Block children of `nodes`; loose inline content is gathered into paragraphs. */
  function blocksOf(nodes, marks = []) {
    const blocks = [];
    let inline = [];
    const flush = () => {
      const content = tidyInline(inline);
      inline = [];
      if (content.length) blocks.push({ type: 'paragraph', content });
    };
    for (const node of nodes) {
      if ('text' in node || !BLOCK.has(node.tag)) {
        // Inline content, or an unknown wrapper: anything block-level inside it is lifted out.
        if (!('text' in node) && containsBlock(node)) {
          flush();
          blocks.push(...blocksOf(node.children, markOf(node, marks)));
        } else {
          inlineOf([node], marks, inline);
        }
        continue;
      }
      flush();
      blocks.push(...blockNode(node, marks));
    }
    flush();
    return blocks;
  }

  function markOf(node, marks) {
    const mark = MARK_TAGS[node.tag];
    return mark && !marks.some((m) => m.type === mark) ? [...marks, { type: mark }] : marks;
  }

  function containsBlock(node) {
    return node.children?.some((c) => !('text' in c) && (BLOCK.has(c.tag) || containsBlock(c)));
  }

  function paragraphsOrEmpty(nodes, marks) {
    const blocks = blocksOf(nodes, marks);
    return blocks.length ? blocks : [{ type: 'paragraph' }];
  }

  function listItems(node, marks) {
    const items = [];
    for (const child of node.children) {
      if ('text' in child && !child.text.trim()) continue;
      const content =
        !('text' in child) && child.tag === 'li'
          ? paragraphsOrEmpty(child.children, marks)
          : paragraphsOrEmpty([child], marks);
      // A list item starts with a paragraph (the editor's schema).
      if (content[0].type !== 'paragraph') content.unshift({ type: 'paragraph' });
      items.push({ type: 'listItem', content });
    }
    return items;
  }

  function tableRows(node, marks) {
    const rows = [];
    const visit = (n) => {
      for (const child of n.children) {
        if ('text' in child) continue;
        if (child.tag === 'tr') {
          const cells = child.children
            .filter((c) => !('text' in c) && (c.tag === 'td' || c.tag === 'th'))
            .map((c) => {
              const attrs = {};
              const colspan = Number(c.attrs.colspan);
              const rowspan = Number(c.attrs.rowspan);
              if (Number.isInteger(colspan) && colspan > 1) attrs.colspan = colspan;
              if (Number.isInteger(rowspan) && rowspan > 1) attrs.rowspan = rowspan;
              return {
                type: c.tag === 'th' ? 'tableHeader' : 'tableCell',
                ...(Object.keys(attrs).length ? { attrs } : {}),
                content: paragraphsOrEmpty(c.children, marks),
              };
            });
          if (cells.length) rows.push({ type: 'tableRow', content: cells });
        } else if (['thead', 'tbody', 'tfoot'].includes(child.tag)) {
          visit(child);
        }
      }
    };
    visit(node);
    return rows;
  }

  function blockNode(node, marks) {
    switch (node.tag) {
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6': {
        const inline = [];
        inlineOf(node.children, marks, inline);
        const content = tidyInline(inline);
        return content.length ? [{ type: 'heading', attrs: { level: 2 }, content }] : [];
      }
      case 'ul':
      case 'ol': {
        const content = listItems(node, marks);
        if (!content.length) return [];
        if (node.tag === 'ol') {
          const start = Number(node.attrs.start);
          return [
            {
              type: 'orderedList',
              attrs: { start: Number.isInteger(start) && start > 0 ? start : 1 },
              content,
            },
          ];
        }
        return [{ type: 'bulletList', content }];
      }
      case 'li':
        return [{ type: 'bulletList', content: listItems({ children: [node] }, marks) }];
      case 'blockquote':
        return [{ type: 'blockquote', content: paragraphsOrEmpty(node.children, marks) }];
      case 'pre': {
        const text = flatText(node).replace(/\n$/, '');
        return text ? [{ type: 'codeBlock', content: [{ type: 'text', text }] }] : [];
      }
      case 'hr':
        return [{ type: 'horizontalRule' }];
      case 'img':
        return [imageNode(node)];
      case 'table': {
        const rows = tableRows(node, marks);
        return rows.length ? [{ type: 'table', content: rows }] : [];
      }
      default:
        return blocksOf(node.children, marks);
    }
  }

  const content = blocksOf(tree.children);
  // Images are blocks: one inside a paragraph (monday writes `<p><img></p>`) was lifted above.
  return { doc: { type: 'doc', content }, images, unresolvedImages };
}

// ---- the plain-text mirror (as apps/web/src/components/item-card/update-doc.ts) -----------------

/** What an image leaves in the mirror, so an image-only post is not empty (web: IMAGE_MIRROR_TEXT). */
export const IMAGE_MIRROR_TEXT = '[Image]';

function flattenTables(node) {
  if (!node || typeof node !== 'object') return node;
  if (node.type === 'table') {
    const rows = (node.content ?? []).map((row) =>
      (row.content ?? [])
        .map((cell) => docToText(cell).replace(/\s*\n\s*/g, ' '))
        .filter(Boolean)
        .join(' '),
    );
    const text = rows.filter(Boolean).join('\n');
    return { type: 'paragraph', content: text ? [{ type: 'text', text }] : [] };
  }
  return Array.isArray(node.content) ? { ...node, content: node.content.map(flattenTables) } : node;
}

function imagesToText(node) {
  if (!node || typeof node !== 'object') return node;
  if (node.type === 'image') {
    return { type: 'paragraph', content: [{ type: 'text', text: IMAGE_MIRROR_TEXT }] };
  }
  return Array.isArray(node.content) ? { ...node, content: node.content.map(imagesToText) } : node;
}

/** The plain-text mirror of a stored post document, or '' when the doc is empty. */
export function mirrorText(doc) {
  if (isEmptyDoc(doc)) return '';
  return docToText(imagesToText(flattenTables(doc)));
}
