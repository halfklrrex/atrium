// monday.com -> Atrium mapping: deterministic ids, colors, column types and settings, cell values
// and link rewriting. Pure functions; no I/O.
import { createHash } from 'node:crypto';
import { columnRegistry, slugify } from '@atrium/shared';

// ---- ids ----------------------------------------------------------------------------------------

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

function digest(parts) {
  return createHash('sha256').update(parts.map(String).join('\u0000')).digest();
}

/**
 * A Firestore-style document id (20 letters and digits) derived from `parts`. The same seed and
 * parts always give the same id, so a re-run writes the same documents. Never contains `-` (the web
 * app reads the id after the last dash of a `<slug>-<id>` URL segment).
 */
export function docId(...parts) {
  const bytes = digest(parts);
  let out = '';
  for (let i = 0; i < 20; i += 1) out += BASE62[bytes[i] % 62];
  return out;
}

/** A short column or group id (10 lower-case letters and digits), deterministic like `docId`. */
export function slugId(...parts) {
  const bytes = digest(parts);
  let out = '';
  for (let i = 0; i < 10; i += 1) out += (bytes[i] % 36).toString(36);
  return out;
}

// ---- colors -------------------------------------------------------------------------------------

/** monday's palette names (`var_name` / style names) -> hex. */
export const MONDAY_COLORS = {
  green: '#00c875',
  done_green: '#00c875',
  'grass-green': '#037f4c',
  grass_green: '#037f4c',
  dark_green: '#037f4c',
  lime: '#9cd326',
  lime_green: '#9cd326',
  saladish: '#cab641',
  yellow: '#ffcb00',
  egg_yolk: '#ffcb00',
  orange: '#fdab3d',
  working_orange: '#fdab3d',
  dark_orange: '#ff642e',
  peach: '#ffadad',
  sunset: '#ff7575',
  red: '#df2f4a',
  stuck_red: '#df2f4a',
  dark_red: '#bb3354',
  'dark-red': '#bb3354',
  pink: '#ff158a',
  sofia_pink: '#ff158a',
  lipstick: '#ff5ac4',
  bubble: '#faa1f1',
  purple: '#a25ddc',
  dark_purple: '#784bd1',
  'dark-purple': '#784bd1',
  berry: '#7e3b8a',
  indigo: '#5559df',
  navy: '#225091',
  bright_blue: '#579bfc',
  'bright-blue': '#579bfc',
  blue: '#579bfc',
  dark_blue: '#0086c0',
  'dark-blue': '#0086c0',
  aquamarine: '#4eccc6',
  chili_blue: '#66ccff',
  river: '#68a1bd',
  sky: '#a1e3f6',
  winter: '#9aadbd',
  explosive: '#c4c4c4',
  grey: '#c4c4c4',
  gray: '#c4c4c4',
  default_grey: '#c4c4c4',
  american_gray: '#808080',
  american_grey: '#808080',
  blackish: '#333333',
  brown: '#7f5347',
  tan: '#bca58a',
  coffee: '#cd9282',
  dark_indigo: '#401694',
  steel: '#a9bee8',
  lilac: '#9d99b9',
  pecan: '#563e3e',
  orchid: '#e484bd',
};

/** Fallback colors, in monday's order, for labels without a known color. */
const CYCLE = [
  '#fdab3d',
  '#00c875',
  '#df2f4a',
  '#579bfc',
  '#a25ddc',
  '#ff158a',
  '#ffcb00',
  '#4eccc6',
];

/** A `#rrggbb` for a monday color (hex, `{color}` object or palette name), or `null`. */
export function hexOf(color) {
  if (color && typeof color === 'object') return hexOf(color.color ?? color.var_name);
  if (typeof color !== 'string') return null;
  const value = color.trim();
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    return `#${[...value.slice(1)].map((c) => c + c).join('')}`.toLowerCase();
  }
  return MONDAY_COLORS[value.toLowerCase()] ?? null;
}

export const fallbackColor = (i) => CYCLE[i % CYCLE.length];

// ---- settings -----------------------------------------------------------------------------------

/** monday column `settings` (JSON scalar; older API versions return a string). */
export function settingsOf(column) {
  const raw = column.settings ?? column.settings_str;
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return {};
}

const clip = (text, max) => {
  const chars = [...String(text ?? '')];
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('');
};

/**
 * Status labels from monday settings, in monday's display order, keeping monday's indexes (cell
 * values reference them), colors and done flags. Handles both the list form
 * (`labels: [{ id, label, color, index, is_done }]`) and the older map form
 * (`labels: { "1": "Done" }`, `labels_colors`, `labels_positions_v2`, `done_colors`).
 */
export function statusLabelsOf(settings) {
  const out = [];
  const notes = [];
  if (Array.isArray(settings.labels)) {
    const list = settings.labels
      .filter((l) => l && Number.isInteger(Number(l.id ?? l.index)))
      .map((l, i) => ({
        index: Number(l.id ?? l.index),
        order: Number.isFinite(Number(l.index)) ? Number(l.index) : i,
        label: String(l.label ?? l.name ?? ''),
        // The current API sends `color` as a palette number and the real color in `hex`.
        color: l.hex ?? l.color ?? l.style,
        done: l.is_done === true || l.isDone === true,
      }));
    list.sort((a, b) => a.order - b.order);
    out.push(...list);
  } else if (settings.labels && typeof settings.labels === 'object') {
    const positions = settings.labels_positions_v2 ?? {};
    const colors = settings.labels_colors ?? {};
    const done = new Set((settings.done_colors ?? []).map(Number));
    const list = Object.entries(settings.labels).map(([key, label]) => ({
      index: Number(key),
      order: Number.isFinite(Number(positions[key])) ? Number(positions[key]) : Number(key),
      label: String(label ?? ''),
      color: colors[key],
      done: done.has(Number(key)),
    }));
    list.sort((a, b) => a.order - b.order || a.index - b.index);
    out.push(...list);
  }
  const labels = [];
  const seen = new Set();
  out.forEach((l, i) => {
    if (!Number.isInteger(l.index) || l.index < 0 || seen.has(l.index)) return;
    seen.add(l.index);
    let color = hexOf(l.color);
    if (!color) {
      color = l.label.trim() === '' ? '#c4c4c4' : fallbackColor(i);
      if (l.color !== undefined) notes.push(`label "${l.label}": unknown color, used ${color}`);
    }
    if ([...l.label].length > 60) notes.push(`label "${l.label}": cut to 60 characters`);
    labels.push({
      id: `m${l.index}`,
      index: l.index,
      label: clip(l.label, 60),
      color,
      ...(l.done ? { isDone: true } : {}),
    });
  });
  if (labels.length === 0) {
    labels.push({ id: 'm5', index: 5, label: '', color: '#c4c4c4' });
    notes.push('no labels in the monday settings: only the empty label was created');
  }
  if (labels.length > 40) {
    notes.push(`${labels.length} labels: only the first 40 kept`);
    labels.length = 40;
  }
  return { labels, notes };
}

/** Dropdown labels `{ id, label }` from monday settings (`labels: [{ id, name }]` or `{ id, label }`). */
export function dropdownLabelsOf(settings) {
  const list = Array.isArray(settings.labels) ? settings.labels : [];
  const labels = [];
  const seen = new Set();
  for (const l of list) {
    const id = Number(l?.id);
    const label = clip(String(l?.name ?? l?.label ?? '').trim(), 60);
    if (!Number.isInteger(id) || id < 0 || seen.has(id) || !label) continue;
    seen.add(id);
    labels.push({ id, label });
  }
  return labels.slice(0, 200);
}

// ---- column types -------------------------------------------------------------------------------

/** monday column types imported as the Atrium type of the same meaning. */
const SAME_TYPE = new Set([
  'status',
  'text',
  'long_text',
  'link',
  'date',
  'people',
  'dropdown',
  'tags',
  'numbers',
  'checkbox',
  'email',
  'phone',
  'timeline',
]);
/** monday types whose Atrium counterpart is computed: nothing is stored. */
const DERIVED_SAME = {
  item_id: 'item_id',
  creation_log: 'creation_log',
  last_updated: 'last_updated',
};
/** monday columns that are not columns in Atrium (the item name, the subitems column). */
const NOT_COLUMNS = new Set(['name', 'subtasks', 'subitems']);

export function parseJson(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * The Atrium column for a monday column: `{ def, kind }` where `kind` is `same`, `derived` or
 * `text` (imported as text from the cell's display text), or `null` for a column that is not one in
 * Atrium. `seed` makes the column id deterministic.
 */
export function mapColumn(column, { seed, position }) {
  const type = String(column.type ?? '').toLowerCase();
  if (NOT_COLUMNS.has(type) || column.id === 'name') return null;
  const settings = settingsOf(column);
  const id = slugId(seed, 'column', column.id);
  const title = clip(String(column.title ?? '').trim() || column.id, 120);
  const base = {
    id,
    title,
    position,
    ...(Number.isInteger(column.width) && column.width >= 40 && column.width <= 1200
      ? { width: column.width }
      : {}),
    ...(column.description ? { description: clip(column.description, 500) } : {}),
  };
  const notes = [];
  let def;
  let kind = 'same';
  if (DERIVED_SAME[type]) {
    kind = 'derived';
    def = {
      ...base,
      type: DERIVED_SAME[type],
      settings: columnRegistry.defaultSettings(DERIVED_SAME[type]),
    };
  } else if (!SAME_TYPE.has(type)) {
    kind = 'text';
    notes.push(`monday type "${type}" has no Atrium match: imported as text`);
    def = { ...base, type: 'text', settings: {} };
  } else if (type === 'status') {
    const status = statusLabelsOf(settings);
    notes.push(...status.notes);
    def = { ...base, type: 'status', settings: { labels: status.labels } };
  } else if (type === 'dropdown') {
    def = {
      ...base,
      type: 'dropdown',
      settings: { labels: dropdownLabelsOf(settings), limitSelect: settings.limit_select === true },
    };
  } else if (type === 'tags') {
    def = { ...base, type: 'tags', settings: { tags: [] } };
  } else {
    def = { ...base, type, settings: columnRegistry.defaultSettings(type) };
  }
  const parsed = columnRegistry.parseSettings(def.type, def.settings);
  if (!parsed.success) {
    notes.push(`settings refused (${parsed.error}): imported as text`);
    kind = 'text';
    def = { ...base, type: 'text', settings: {} };
  } else {
    def.settings = parsed.data;
  }
  return { def, kind, mondayType: type, notes };
}

// ---- cell values --------------------------------------------------------------------------------

/**
 * The Atrium value of one monday cell, as `{ value }`, `{ empty: true }` or `{ refused: reason }`.
 * `ctx`: `rewriteText(text)` and `rewriteUrl(url)` (link rewriting), `people(mondayUserId)` -> uid or
 * null, `tags` (the column's tag list, grown as new tag texts are seen).
 */
export function convertCell(mapped, cell, ctx) {
  const { def, kind } = mapped;
  if (kind === 'derived') return { empty: true };
  const text = typeof cell?.text === 'string' ? cell.text : '';
  const raw = parseJson(cell?.value);
  if (kind === 'text') {
    const value = ctx.rewriteText(text).trim();
    return value ? validated(def, value) : { empty: true };
  }
  switch (def.type) {
    case 'text': {
      const value = ctx.rewriteText(typeof raw === 'string' ? raw : text);
      return value.trim() ? validated(def, value) : { empty: true };
    }
    case 'long_text': {
      const value = ctx.rewriteText(raw?.text ?? text);
      return value.trim() ? validated(def, { text: value }) : { empty: true };
    }
    case 'link': {
      const url = raw?.url ?? '';
      if (!url) return { empty: true };
      const rewritten = ctx.rewriteUrl(url);
      const label = typeof raw?.text === 'string' && raw.text.trim() ? raw.text : undefined;
      return validated(def, {
        url: rewritten,
        ...(label ? { text: clip(label === url ? rewritten : label, 256) } : {}),
      });
    }
    case 'status': {
      if (raw === null || raw.index === undefined || raw.index === null) {
        if (!text) return { empty: true };
        const byText = def.settings.labels.find(
          (l) => l.label.trim().toLowerCase() === text.trim().toLowerCase(),
        );
        return byText ? validated(def, { index: byText.index }) : { refused: `no label "${text}"` };
      }
      const index = Number(raw.index);
      if (!def.settings.labels.some((l) => l.index === index)) {
        return { refused: `label index ${index} is not in the column settings` };
      }
      return validated(def, { index });
    }
    case 'dropdown': {
      const ids = Array.isArray(raw?.ids) ? raw.ids.map(Number) : [];
      if (ids.length === 0) return { empty: true };
      const known = ids.filter((id) => def.settings.labels.some((l) => l.id === id));
      if (known.length !== ids.length)
        return { refused: 'a selected option is not in the settings' };
      return validated(def, { ids: known });
    }
    case 'tags': {
      const names = text
        .split(',')
        .map((t) => clip(t.trim(), 100))
        .filter(Boolean);
      if (names.length === 0) return { empty: true };
      const ids = names.map((name) => {
        let tag = ctx.tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
        if (!tag) {
          tag = { id: ctx.tags.length + 1, name };
          ctx.tags.push(tag);
        }
        return tag.id;
      });
      return { value: { tag_ids: [...new Set(ids)] } };
    }
    case 'date': {
      const date = raw?.date;
      if (!date) return { empty: true };
      const time = typeof raw.time === 'string' && raw.time ? raw.time : null;
      return validated(def, time ? { date, time } : { date });
    }
    case 'timeline': {
      if (!raw?.from || !raw?.to) return { empty: true };
      return validated(def, { from: raw.from, to: raw.to });
    }
    case 'numbers': {
      const n =
        typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : text.trim();
      return n ? validated(def, n) : { empty: true };
    }
    case 'checkbox': {
      const checked = raw?.checked === true || raw?.checked === 'true';
      return checked ? validated(def, { checked: 'true' }) : { empty: true };
    }
    case 'email': {
      const email = raw?.email ?? '';
      if (!email) return { empty: true };
      return validated(def, { email, text: clip(raw.text || email, 256) });
    }
    case 'phone': {
      const phone = raw?.phone ?? '';
      if (!phone) return { empty: true };
      return validated(def, {
        phone,
        ...(raw.countryShortName ? { countryShortName: raw.countryShortName } : {}),
      });
    }
    case 'people': {
      const list = Array.isArray(raw?.personsAndTeams) ? raw.personsAndTeams : [];
      if (list.length === 0) return { empty: true };
      const persons = [];
      const unresolved = [];
      for (const entry of list) {
        const uid = entry.kind === 'person' ? ctx.people(String(entry.id)) : null;
        if (uid) persons.push({ id: uid, kind: 'person' });
        else unresolved.push(`${entry.kind ?? 'person'} ${entry.id}`);
      }
      if (persons.length === 0)
        return { refused: `nobody in it is mapped (${unresolved.join(', ')})` };
      const result = validated(def, { personsAndTeams: persons });
      return unresolved.length
        ? { ...result, partial: `not mapped: ${unresolved.join(', ')}` }
        : result;
    }
    default:
      return { refused: `type ${def.type} is not handled` };
  }
}

function validated(def, value) {
  const check = columnRegistry.validateCell(def, value);
  return check.ok ? { value } : { refused: check.message ?? 'refused by the column schema' };
}

// ---- links --------------------------------------------------------------------------------------

/** A monday item or board address: `https://<account>.monday.com/boards/<b>[/views/<v>][/pulses|items/<i>[/posts/<u>]]`. */
const MONDAY_URL =
  /https?:\/\/[a-z0-9-]+\.monday\.com\/boards\/(\d+)(?:\/views\/\d+)?(?:\/(?:pulses|items)\/(\d+)(?:\/posts\/\d+)?)?(?:[/?#][^\s"'<>)\]]*)?/gi;

/**
 * Link rewriting. `items`: monday item id -> `{ boardId, itemId }` (Atrium ids), `boards`: monday
 * board id -> `{ id, name }`. Counts what it did in `stats` (`rewritten`, `unresolved` with the
 * addresses).
 */
export function createLinkRewriter({ items, boards, appOrigin }) {
  const stats = { rewritten: 0, unresolved: [] };
  const origin = appOrigin.replace(/\/+$/, '');
  const boardUrl = (board) => `${origin}/boards/${slugify(board.name, 'board')}-${board.id}`;

  function replace(url, mondayBoardId, mondayItemId) {
    if (mondayItemId) {
      const target = items.get(String(mondayItemId));
      if (target) {
        stats.rewritten += 1;
        return `${boardUrl(boards.get(target.mondayBoardId))}/items/${target.itemId}`;
      }
    } else {
      const board = boards.get(String(mondayBoardId));
      if (board) {
        stats.rewritten += 1;
        return boardUrl(board);
      }
    }
    stats.unresolved.push(url);
    return url;
  }

  return {
    stats,
    /** One address (a link column, an `href`). */
    rewriteUrl(url) {
      const trimmed = String(url).trim();
      MONDAY_URL.lastIndex = 0;
      const match = MONDAY_URL.exec(trimmed);
      if (!match || match.index !== 0 || match[0].length !== trimmed.length) return url;
      return replace(trimmed, match[1], match[2]);
    },
    /** Every monday address inside a text. */
    rewriteText(text) {
      return String(text).replace(MONDAY_URL, (url, b, i) => replace(url, b, i));
    },
  };
}
