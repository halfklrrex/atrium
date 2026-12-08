// AI signatures in monday posts (owner decision, 2026-12-08): a post or reply signed "Ophelia" or
// "Ava" is attributed to the AI account, and the signature itself becomes "Ada". Only signatures
// change; other mentions of the names in the prose stay as written (and are counted for the report).
//
// A signature is the agent's name
// - at the start of the first line or of one of the last two lines, followed by ":", "here", a dash
//   or the end of the line ("Ophelia: done", "**Ophelia** here", "- Ava", "Ava"), by a date in
//   brackets ("Ophelia (2026-01-31): done") or by an arrow to the recipient ("Ophelia → Ava: ...");
// - at the end of one of those lines after a dash ("Shipped it - Ophelia");
// - anywhere, followed by a model or product in brackets ("Ophelia (Claude Opus)").
// "Ophelia, can you ..." (the owner addressing her) and "Ava's branch" are not signatures.

export const AI_NAMES = ['Ophelia', 'Ava'];
export const SIGNATURE_NAME = 'Ada';

const patterns = (name) => ({
  start: new RegExp(
    `^[\\s*_~>\\-–—]*(?:from\\s+|signed[,:]?\\s+)?(${name})\\b(?!'s)(?=[*_]*\\s*(?::|here\\b|→|\\(\\s*\\d{4}-\\d{2}-\\d{2}|[-–—](?:\\s|$)|$))`,
    'id',
  ),
  end: new RegExp(`[-–—]\\s*[*_]*(${name})[*_]*\\s*[.!]?$`, 'id'),
  model: new RegExp(
    `\\b(${name})[*_]*\\s*\\((?:[^)]*\\b)?(?:Claude|Opus|Sonnet|Antigravity|Gemini)\\b`,
    'gid',
  ),
});

/**
 * The signature spans in a list of lines: `{ line, start, end, name }` (the name's own characters),
 * at most one per position. `lines` are the non-empty lines of a post, in order.
 */
export function signatureSpans(lines, names = AI_NAMES) {
  const spans = [];
  const seen = new Set();
  const add = (line, match, name) => {
    const [start, end] = match.indices[1];
    const key = `${line}:${start}`;
    if (seen.has(key)) return;
    seen.add(key);
    spans.push({ line, start, end, name });
  };
  const edges = [...new Set([0, lines.length - 2, lines.length - 1].filter((i) => i >= 0))];
  for (const name of names) {
    const p = patterns(name);
    for (const i of edges) {
      const text = lines[i];
      const start = p.start.exec(text);
      if (start) add(i, start, name);
      const end = p.end.exec(text);
      if (end) add(i, end, name);
    }
    lines.forEach((text, i) => {
      for (const match of text.matchAll(p.model)) add(i, match, name);
    });
  }
  return spans.sort((a, b) => a.line - b.line || a.start - b.start);
}

const plainLines = (text) =>
  String(text ?? '')
    .split('\n')
    .filter((l) => l.trim());

/** Which AI agent signed a plain-text post (the first signature found), or null. */
export function signedBy(text, names = AI_NAMES) {
  const spans = signatureSpans(plainLines(text), names);
  return spans[0]?.name ?? null;
}

/** Every mention of the AI names in a text (signatures included), for the report. */
export function countNameMentions(text, names = AI_NAMES) {
  const re = new RegExp(`\\b(?:${names.join('|')})\\b`, 'gi');
  return (String(text ?? '').match(re) ?? []).length;
}

/** Rewrites the signatures of a plain text; returns `{ text, rewritten }`. */
export function rewriteTextSignatures(text, newName = SIGNATURE_NAME, names = AI_NAMES) {
  const all = String(text ?? '').split('\n');
  const keep = all.map((l, i) => [l, i]).filter(([l]) => l.trim());
  const spans = signatureSpans(
    keep.map(([l]) => l),
    names,
  );
  for (const span of [...spans].reverse()) {
    const at = keep[span.line][1];
    const line = all[at];
    all[at] = `${line.slice(0, span.start)}${newName}${line.slice(span.end)}`;
  }
  return { text: all.join('\n'), rewritten: spans.length };
}

/** The lines of a ProseMirror doc as lists of its text nodes (blocks and hard breaks end a line). */
function docLines(doc) {
  const lines = [];
  let current = [];
  const breakLine = () => {
    if (current.length) lines.push(current);
    current = [];
  };
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'text' && typeof node.text === 'string') {
      current.push(node);
      return;
    }
    if (node.type === 'hardBreak') {
      breakLine();
      return;
    }
    breakLine();
    for (const child of node.content ?? []) walk(child);
    breakLine();
  };
  walk(doc);
  breakLine();
  return lines
    .map((nodes) => ({ nodes, text: nodes.map((n) => n.text).join('') }))
    .filter((l) => l.text.trim());
}

/**
 * Rewrites the signatures of a stored post document (a copy; the input is not changed). Returns
 * `{ doc, rewritten, missed }`: `missed` counts signatures that span two differently formatted text
 * nodes and were left alone.
 */
export function rewriteDocSignatures(doc, newName = SIGNATURE_NAME, names = AI_NAMES) {
  const copy = structuredClone(doc);
  const lines = docLines(copy);
  const spans = signatureSpans(
    lines.map((l) => l.text),
    names,
  );
  let rewritten = 0;
  let missed = 0;
  for (const span of [...spans].reverse()) {
    let offset = 0;
    let done = false;
    for (const node of lines[span.line].nodes) {
      const from = offset;
      offset += node.text.length;
      if (span.start >= from && span.end <= offset) {
        const s = span.start - from;
        const e = span.end - from;
        node.text = `${node.text.slice(0, s)}${newName}${node.text.slice(e)}`;
        done = true;
        break;
      }
    }
    if (done) rewritten += 1;
    else missed += 1;
  }
  return { doc: copy, rewritten, missed };
}
