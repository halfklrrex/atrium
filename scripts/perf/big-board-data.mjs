// PERF-1: pure data builder for the big-board performance seed. Fictional data only (example.com).
// Everything is a pure function of (size, ids, now), so two runs build the same board.
import { generateNKeysBetween } from 'fractional-indexing';
import { columnRegistry, itemIndexFields } from '@atrium/shared';

// 8,000 is the largest board the Firestore emulator can serve: its listen stream aborts above
// 10,000 queued messages, so a 10,000-item board (12,000 documents with subitems) never loads there.
export const BOARD_SIZES = [1000, 5000, 8000, 10000];
export const KANBAN_VIEW_ID = 'perf-kanban';
export const CALENDAR_VIEW_ID = 'perf-calendar';
export const GROUP_COUNT = 5;
/** Every tenth item gets this many subitems. */
const SUBITEM_EVERY = 10;
const SUBITEMS_PER_PARENT = 2;
/** The owner's uid is the only assignee that is a real user; the rest are fictional people. */
const FAKE_PEOPLE = ['perf-user-1', 'perf-user-2', 'perf-user-3', 'perf-user-4'];

const ADJECTIVES = ['Quick', 'Careful', 'Shared', 'Draft', 'Final', 'Weekly', 'Urgent', 'Calm'];
const NOUNS = ['report', 'review', 'plan', 'budget', 'invite', 'checklist', 'summary', 'backlog'];
const TOPICS = ['garden', 'kitchen', 'trip', 'budget', 'school', 'photos', 'repairs', 'party'];

/** Stable board id for a size, dash-free like Firestore auto ids (the app reads the id after the last dash). */
export const perfBoardId = (size) => `perfBoard${size}`;

/** A small deterministic PRNG (mulberry32), so a run is repeatable. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function column(id, type, title, position, settings) {
  return {
    id,
    type,
    title,
    position,
    settings: settings ?? columnRegistry.defaultSettings(type),
  };
}

export function perfStructure() {
  const status = {
    labels: [
      { id: 'working', index: 0, label: 'Working on it', color: '#fdab3d' },
      { id: 'done', index: 1, label: 'Done', color: '#00c875', isDone: true },
      { id: 'stuck', index: 2, label: 'Stuck', color: '#df2f4a' },
      { id: 'review', index: 3, label: 'In review', color: '#579bfc' },
      { id: 'default_grey', index: 5, label: '', color: '#c4c4c4' },
    ],
  };
  const priority = {
    labels: [
      { id: 'high', index: 0, label: 'High', color: '#df2f4a' },
      { id: 'medium', index: 1, label: 'Medium', color: '#579bfc' },
      { id: 'low', index: 2, label: 'Low', color: '#00c875' },
      { id: 'default_grey', index: 5, label: '', color: '#c4c4c4' },
    ],
  };
  const columns = [
    column('status', 'status', 'Status', 'a0', status),
    column('priority', 'status', 'Priority', 'a1', priority),
    column('person', 'people', 'Owner', 'a2'),
    column('due', 'date', 'Due date', 'a3'),
    column('budget', 'numbers', 'Budget', 'a4', {
      unit: { symbol: '$', direction: 'left' },
      decimals: null,
    }),
    column('area', 'dropdown', 'Area', 'a5', {
      limitSelect: false,
      labels: TOPICS.map((label, id) => ({ id, label })),
    }),
    column('note', 'text', 'Note', 'a6'),
    column('flag', 'checkbox', 'Reviewed', 'a7'),
    column('double', 'formula', 'Double budget', 'a8', {
      expression: '{Budget} * 2',
      outputType: 'number',
    }),
  ];
  const groups = Array.from({ length: GROUP_COUNT }, (_, i) => ({
    id: `perf-g${i + 1}`,
    title: `Group ${i + 1}`,
    color: ['#579bfc', '#00c875', '#fdab3d', '#9d50dd', '#ff5ac4'][i],
    position: `a${i}`,
  }));
  return { columns, subitemColumns: [], groups, itemTerminology: 'item' };
}

/** Item names look like real task titles, so name search and token prefixes behave realistically. */
function itemName(random, n) {
  const adjective = ADJECTIVES[Math.floor(random() * ADJECTIVES.length)];
  const noun = NOUNS[Math.floor(random() * NOUNS.length)];
  const topic = TOPICS[Math.floor(random() * TOPICS.length)];
  return `${adjective} ${topic} ${noun} ${n}`;
}

function itemValues(random, n, ownerUid, day) {
  const values = {
    status: { index: Math.floor(random() * 4) },
    priority: { index: Math.floor(random() * 3) },
    budget: String(Math.round(random() * 5000)),
    area: { ids: [Math.floor(random() * TOPICS.length)] },
  };
  if (random() < 0.8) {
    const who = random() < 0.4 ? ownerUid : FAKE_PEOPLE[Math.floor(random() * FAKE_PEOPLE.length)];
    values.person = { personsAndTeams: [{ id: who, kind: 'person' }] };
  }
  if (random() < 0.85) {
    const date = new Date(day.getTime() + Math.floor(random() * 120 - 30) * 86_400_000);
    values.due = { date: date.toISOString().slice(0, 10) };
  }
  if (random() < 0.5) values.note = `Fictional note ${n} about the ${TOPICS[n % TOPICS.length]}.`;
  if (random() < 0.3) values.flag = { checked: true };
  return values;
}

/**
 * Builds one board and all of its documents.
 * @returns {{ boardId: string, board: object, items: {id: string, data: object}[], views: {id: string, data: object}[], counts: object }}
 */
export function buildBigBoard({ size, ownerUid, workspaceId, now = new Date() }) {
  if (!Number.isInteger(size) || size < 1) throw new Error(`Bad board size: ${size}`);
  const boardId = perfBoardId(size);
  const random = rng(size);
  const structure = perfStructure();
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const indexBoard = { columns: structure.columns };

  const board = {
    workspaceId,
    folderId: null,
    name: `Perf ${size.toLocaleString('en-US')} items`,
    description: '',
    kind: 'main',
    access: { [ownerUid]: 'owner' },
    accessUids: [ownerUid],
    position: 'a9',
    icon: null,
    ...structure,
    derivedColumnIds: [...columnRegistry.derivedColumnIds(structure.columns)].sort(),
    serverManagedColumnIds: [],
    requiredColumnIds: [],
    voteColumnIds: [],
    columnLocks: [],
    state: 'active',
    deletedAt: null,
    createdAt: now,
    createdBy: ownerUid,
    updatedAt: now,
  };

  // Positions are unique per group, in order, like the app's fractional keys.
  const perGroup = Math.ceil(size / GROUP_COUNT);
  const positions = generateNKeysBetween(null, null, perGroup);

  const items = [];
  let seq = 0;
  let subitems = 0;
  for (let n = 0; n < size; n += 1) {
    const group = structure.groups[n % GROUP_COUNT];
    const id = `perf-item-${String(n + 1).padStart(5, '0')}`;
    seq += 1;
    const base = {
      name: itemName(random, n + 1),
      groupId: group.id,
      position: positions[Math.floor(n / GROUP_COUNT)],
      parentItemId: null,
      values: itemValues(random, n + 1, ownerUid, day),
      state: 'active',
      deletedAt: null,
      createdAt: now,
      createdBy: ownerUid,
      updatedAt: now,
      updatedBy: ownerUid,
    };
    items.push({
      id,
      data: { ...base, ...itemIndexFields(indexBoard, base), seq, boardSeq: n + 1 },
    });
    if (n % SUBITEM_EVERY === 0) {
      const subPositions = generateNKeysBetween(null, null, SUBITEMS_PER_PARENT);
      for (let s = 0; s < SUBITEMS_PER_PARENT; s += 1) {
        seq += 1;
        subitems += 1;
        const sub = {
          ...base,
          name: `Step ${s + 1} of ${n + 1}`,
          position: subPositions[s],
          parentItemId: id,
          values: { status: { index: Math.floor(random() * 4) } },
        };
        items.push({
          id: `${id}-sub-${s + 1}`,
          data: { ...sub, ...itemIndexFields(indexBoard, sub), seq, boardSeq: subitems },
        });
      }
    }
  }

  const filter = {
    personIds: [],
    filterGroup: { conjunction: 'and', conditions: [] },
    sortConditions: [],
    groupByColumnId: null,
  };
  const viewBase = {
    ownerId: null,
    createdAt: now,
    createdBy: ownerUid,
    updatedAt: now,
    updatedBy: ownerUid,
  };
  const views = [
    {
      id: KANBAN_VIEW_ID,
      data: {
        ...viewBase,
        position: 'a1',
        name: 'Status board',
        type: 'kanban',
        settings: {
          filter,
          hiddenColumnIds: [],
          kanban: {
            columnId: 'status',
            cardColumnIds: ['person', 'due', 'priority'],
            collapsedLaneIds: [],
            showEmptyLanes: true,
          },
        },
      },
    },
    {
      id: CALENDAR_VIEW_ID,
      data: {
        ...viewBase,
        position: 'a2',
        name: 'Calendar',
        type: 'calendar',
        settings: {
          filter,
          hiddenColumnIds: [],
          calendar: {
            columnId: 'due',
            mode: 'month',
            colorBy: null,
            showWeekends: true,
            firstDayOfWeek: 'monday',
          },
        },
      },
    },
  ];

  return {
    boardId,
    board,
    items,
    views,
    counts: {
      topLevelItems: size,
      subitems,
      documents: 1 + items.length + views.length,
    },
  };
}
