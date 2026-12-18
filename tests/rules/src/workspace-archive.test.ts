import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { workspaceSchema } from '@atrium/shared';
import {
  MAIN_BOARD,
  PRIVATE_BOARD,
  USERS,
  WS,
  boardDoc,
  createTestEnv,
  itemDoc,
  newWorkspacePayload,
  replyDocData,
  seedFixture,
  updateDocData,
  workspaceDoc,
} from './helpers';

/**
 * WS-archive-1 (docs/specs/WS-archive-1-archive-workspaces.md, D3): while `archivedAt` is set on a
 * workspace, every client write inside it is refused for every role, every read still works, and
 * clients can never write `archivedAt` or `archivedBy` themselves. A workspace without the stamp
 * behaves exactly as before.
 */

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await createTestEnv();
});

afterAll(async () => {
  await env.cleanup();
});

type Db = ReturnType<ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']>;
const as = (uid: string) => env.authenticatedContext(uid, { acct: 'approved' }).firestore();

const seedTs = Timestamp.fromMillis(1_700_000_000_000);
const ROLES = [USERS.owner, USERS.admin, USERS.member, USERS.viewer] as const;
const SHAREABLE_BOARD = 'boardShare';
const DASHBOARD = 'dash1';
const DOC = 'doc1';
const FUTURE = () => Timestamp.fromMillis(Date.now() + 30 * 60 * 1000);

/** The server stamp, written with rules disabled (standing in for the callable). */
async function archive(by: string = USERS.owner) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(
      doc(ctx.firestore(), 'workspaces', WS),
      { archivedAt: seedTs, archivedBy: by },
      { merge: true },
    );
  });
}

async function restore() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(
      doc(ctx.firestore(), 'workspaces', WS),
      { archivedAt: null, archivedBy: null },
      { merge: true },
    );
  });
}

const touch = (uid: string, extra: Record<string, unknown> = {}) => ({
  ...extra,
  updatedAt: serverTimestamp(),
  updatedBy: uid,
});

const viewData = (uid: string, ownerId: string | null = null) => ({
  name: 'Main table',
  type: 'table',
  position: 'a0',
  ownerId,
  settings: { filter: {}, hiddenColumnIds: [] },
  createdAt: seedTs,
  createdBy: USERS.owner,
  updatedAt: serverTimestamp(),
  updatedBy: uid,
});

const presenceData = (uid: string) => ({
  uid,
  lastActiveAt: serverTimestamp(),
  expiresAt: FUTURE(),
});

const recipe = (uid: string, stamped: boolean) => ({
  name: 'Done means archived',
  enabled: true,
  trigger: { type: 'status_changed', columnId: 'status', toLabelId: 1 },
  conditions: [],
  actions: [{ type: 'archive_item' }],
  runAs: uid,
  disabledReason: null,
  createdBy: uid,
  createdAt: stamped ? serverTimestamp() : seedTs,
  updatedBy: uid,
  updatedAt: stamped ? serverTimestamp() : seedTs,
});

async function seedContents() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'workspaces', WS, 'templates', 'tpl1'), {
      name: 'Template',
      description: '',
      structure: {
        columns: [],
        subitemColumns: [],
        groups: [{ id: 'g1' }],
        itemTerminology: 'item',
      },
      sampleItems: [],
      itemCount: 0,
      createdBy: USERS.member,
      createdAt: seedTs,
      updatedAt: seedTs,
    });
    await setDoc(doc(db, 'workspaces', WS, 'teams', 'team1'), {
      name: 'Kids',
      color: '#579bfc',
      memberUids: [USERS.member],
      createdAt: seedTs,
      createdBy: USERS.owner,
      updatedAt: seedTs,
      updatedBy: USERS.owner,
    });
    await setDoc(
      doc(db, 'boards', SHAREABLE_BOARD),
      boardDoc({
        kind: 'shareable',
        name: 'Shared',
        access: {
          [USERS.owner]: 'owner',
          [USERS.admin]: 'editor',
          [USERS.member]: 'editor',
          [USERS.viewer]: 'viewer',
        },
      }),
    );
    // PRIVATE_BOARD from the fixture: give every role a board role so each one reads it.
    await setDoc(
      doc(db, 'boards', PRIVATE_BOARD),
      boardDoc({
        kind: 'private',
        name: 'Secret',
        access: {
          [USERS.owner]: 'owner',
          [USERS.admin]: 'editor',
          [USERS.member]: 'editor',
          [USERS.viewer]: 'viewer',
        },
      }),
    );
    await setDoc(doc(db, 'boards', SHAREABLE_BOARD, 'items', 'i1'), itemDoc());
    for (const b of [PRIVATE_BOARD, SHAREABLE_BOARD]) {
      await setDoc(
        doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1'),
        updateDocData({ authorId: USERS.owner }),
      );
      await setDoc(
        doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1', 'replies', 'r1'),
        replyDocData({ authorId: USERS.owner }),
      );
    }
    for (const b of [MAIN_BOARD, PRIVATE_BOARD, SHAREABLE_BOARD]) {
      await setDoc(doc(db, 'boards', b, 'views', 'main'), viewData(USERS.owner));
      await setDoc(doc(db, 'boards', b, 'views', 'mine'), viewData(USERS.member, USERS.member));
      await setDoc(doc(db, 'boards', b, 'presence', USERS.owner), {
        uid: USERS.owner,
        lastActiveAt: seedTs,
        expiresAt: FUTURE(),
      });
      await setDoc(doc(db, 'boards', b, 'automations', 'a1'), recipe(USERS.owner, false));
    }
    await setDoc(doc(db, 'dashboards', DASHBOARD), {
      workspaceId: WS,
      folderId: null,
      name: 'Dash',
      kind: 'main',
      access: { [USERS.owner]: 'owner' },
      accessUids: [USERS.owner],
      position: 'a0',
      icon: null,
      boardIds: [],
      widgets: [],
      state: 'active',
      deletedAt: null,
      createdAt: seedTs,
      createdBy: USERS.owner,
      updatedAt: seedTs,
    });
    await setDoc(doc(db, 'docs', DOC), {
      workspaceId: WS,
      folderId: null,
      name: 'Plan',
      kind: 'main',
      access: { [USERS.owner]: 'owner' },
      accessUids: [USERS.owner],
      position: 'a0',
      icon: null,
      state: 'active',
      deletedAt: null,
      createdAt: seedTs,
      createdBy: USERS.owner,
      updatedAt: seedTs,
    });
    await setDoc(doc(db, 'docs', DOC, 'content', 'body'), {
      doc: { type: 'doc', content: [] },
      text: '',
      rev: 1,
      updatedAt: seedTs,
      updatedBy: USERS.owner,
    });
    await setDoc(doc(db, 'docs', DOC, 'presence', USERS.owner), {
      uid: USERS.owner,
      lastActiveAt: seedTs,
      expiresAt: FUTURE(),
    });
  });
}

beforeEach(async () => {
  await env.clearFirestore();
  await seedFixture(env);
  await seedContents();
});

interface Surface {
  name: string;
  ref: (db: Db) => ReturnType<typeof doc>;
  /** An update the owner may make while the workspace is active (the control). */
  write?: (db: Db, uid: string) => Promise<unknown>;
  /** A create of a NEW document at `newRef`, valid for the owner while active. */
  create?: (db: Db, uid: string) => Promise<unknown>;
  /** The owner may delete the document while the workspace is active. */
  deletable?: boolean;
  /** Deleting your own record stays allowed while archived (presence only clears an avatar). */
  deleteStaysAllowed?: boolean;
}

const surfaces: Surface[] = [
  {
    name: 'the workspace document (rename)',
    ref: (db) => doc(db, 'workspaces', WS),
    write: (db) =>
      updateDoc(doc(db, 'workspaces', WS), { name: 'Renamed', updatedAt: serverTimestamp() }),
  },
  {
    name: 'a folder',
    ref: (db) => doc(db, 'workspaces', WS, 'folders', 'f1'),
    write: (db) =>
      updateDoc(doc(db, 'workspaces', WS, 'folders', 'f1'), {
        name: 'Renamed',
        updatedAt: serverTimestamp(),
      }),
    create: (db, uid) =>
      setDoc(doc(db, 'workspaces', WS, 'folders', 'fNew'), {
        name: 'New',
        parentFolderId: null,
        color: '#ffcb00',
        position: 'a1',
        createdAt: serverTimestamp(),
        createdBy: uid,
        updatedAt: serverTimestamp(),
      }),
    deletable: true,
  },
  {
    name: 'a team',
    ref: (db) => doc(db, 'workspaces', WS, 'teams', 'team1'),
    write: (db, uid) =>
      updateDoc(doc(db, 'workspaces', WS, 'teams', 'team1'), touch(uid, { name: 'Renamed' })),
    create: (db, uid) =>
      setDoc(doc(db, 'workspaces', WS, 'teams', 'teamNew'), {
        name: 'New',
        color: '#579bfc',
        memberUids: [USERS.member],
        createdAt: serverTimestamp(),
        createdBy: uid,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      }),
    deletable: true,
  },
  {
    name: 'a template',
    ref: (db) => doc(db, 'workspaces', WS, 'templates', 'tpl1'),
    write: (db) =>
      updateDoc(doc(db, 'workspaces', WS, 'templates', 'tpl1'), {
        name: 'Renamed',
        updatedAt: serverTimestamp(),
      }),
    create: (db, uid) =>
      setDoc(doc(db, 'workspaces', WS, 'templates', 'tplNew'), {
        name: 'New',
        description: '',
        structure: {
          columns: [],
          subitemColumns: [],
          groups: [{ id: 'g1', title: 'Group', color: '#579bfc', position: 'a0' }],
          itemTerminology: 'item',
        },
        sampleItems: [],
        itemCount: 0,
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    deletable: true,
  },
  {
    name: 'a dashboard',
    ref: (db) => doc(db, 'dashboards', DASHBOARD),
    write: (db, uid) =>
      updateDoc(doc(db, 'dashboards', DASHBOARD), touch(uid, { name: 'Renamed' })),
    create: (db, uid) =>
      setDoc(doc(db, 'dashboards', 'dashNew'), {
        workspaceId: WS,
        folderId: null,
        name: 'Mine',
        kind: 'main',
        access: { [uid]: 'owner' },
        accessUids: [uid],
        position: 'a0',
        icon: null,
        boardIds: [],
        widgets: [],
        state: 'active',
        deletedAt: null,
        createdAt: serverTimestamp(),
        createdBy: uid,
        updatedAt: serverTimestamp(),
      }),
  },
  {
    name: 'a doc',
    ref: (db) => doc(db, 'docs', DOC),
    write: (db, uid) => updateDoc(doc(db, 'docs', DOC), touch(uid, { name: 'Renamed' })),
    create: (db, uid) =>
      setDoc(doc(db, 'docs', 'docNew'), {
        workspaceId: WS,
        folderId: null,
        name: 'Mine',
        kind: 'main',
        access: { [uid]: 'owner' },
        accessUids: [uid],
        position: 'a0',
        icon: null,
        state: 'active',
        deletedAt: null,
        createdAt: serverTimestamp(),
        createdBy: uid,
        updatedAt: serverTimestamp(),
      }),
  },
  {
    name: 'the body of a doc',
    ref: (db) => doc(db, 'docs', DOC, 'content', 'body'),
    write: (db, uid) =>
      setDoc(doc(db, 'docs', DOC, 'content', 'body'), {
        doc: { type: 'doc', content: [{ type: 'paragraph' }] },
        text: 'Hello',
        rev: 2,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      }),
  },
  {
    name: 'a doc presence record',
    ref: (db) => doc(db, 'docs', DOC, 'presence', USERS.owner),
    write: (db, uid) => setDoc(doc(db, 'docs', DOC, 'presence', uid), presenceData(uid)),
    deleteStaysAllowed: true,
  },
  ...[MAIN_BOARD, PRIVATE_BOARD, SHAREABLE_BOARD].flatMap((b): Surface[] => [
    {
      name: `board ${b}`,
      ref: (db) => doc(db, 'boards', b),
      write: (db, uid) => updateDoc(doc(db, 'boards', b), touch(uid, { name: 'Renamed' })),
    },
    {
      name: `an item of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'items', 'i1'),
      write: (db, uid) =>
        updateDoc(doc(db, 'boards', b, 'items', 'i1'), touch(uid, { name: 'Renamed' })),
      create: (db, uid) =>
        setDoc(doc(db, 'boards', b, 'items', 'iNew'), {
          ...itemDoc({ createdBy: uid, updatedBy: uid }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      deletable: true,
    },
    {
      name: `a subitem of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'items', 'i1'),
      create: (db, uid) =>
        setDoc(doc(db, 'boards', b, 'items', 'subNew'), {
          ...itemDoc({ parentItemId: 'i1', createdBy: uid, updatedBy: uid }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
    },
    {
      name: `the updates counter of an item of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'items', 'i1'),
      write: (db) => updateDoc(doc(db, 'boards', b, 'items', 'i1'), { updatesCount: 1 }),
    },
    {
      name: `an update of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1'),
      write: (db) =>
        updateDoc(doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1'), {
          content: 'Edited',
          updatedAt: serverTimestamp(),
        }),
      create: (db, uid) =>
        setDoc(doc(db, 'boards', b, 'items', 'i1', 'updates', 'uNew'), {
          ...updateDocData({ authorId: uid }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      deletable: true,
    },
    {
      name: `a like on an update of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1'),
      write: (db, uid) =>
        updateDoc(doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1'), { likes: [uid] }),
    },
    {
      name: `a reply of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1', 'replies', 'r1'),
      write: (db) =>
        updateDoc(doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1', 'replies', 'r1'), {
          content: 'Edited',
          updatedAt: serverTimestamp(),
        }),
      create: (db, uid) =>
        setDoc(doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1', 'replies', 'rNew'), {
          ...replyDocData({ authorId: uid }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      deletable: true,
    },
    {
      name: `a shared view of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'views', 'main'),
      write: (db, uid) => setDoc(doc(db, 'boards', b, 'views', 'main'), viewData(uid)),
    },
    {
      name: `a personal view of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'views', 'mine'),
      write: (db, uid) =>
        setDoc(doc(db, 'boards', b, 'views', 'mine'), viewData(uid, USERS.member)),
    },
    {
      name: `a presence record of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'presence', USERS.owner),
      write: (db, uid) => setDoc(doc(db, 'boards', b, 'presence', uid), presenceData(uid)),
      deleteStaysAllowed: true,
    },
    {
      name: `an automation of ${b}`,
      ref: (db) => doc(db, 'boards', b, 'automations', 'a1'),
      write: (db, uid) =>
        updateDoc(doc(db, 'boards', b, 'automations', 'a1'), {
          name: 'Renamed',
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        }),
      create: (db, uid) => setDoc(doc(db, 'boards', b, 'automations', 'aNew'), recipe(uid, true)),
      deletable: true,
    },
  ]),
];

describe('an archived workspace: every write is refused, every read works', () => {
  it.each(surfaces.map((s) => [s.name, s] as const))(
    'control: the owner can write %s while active',
    async (name, s) => {
      // A personal view belongs to the member alone, so its control runs as the member.
      const actor = /personal view/.test(name) ? USERS.member : USERS.owner;
      const adb = as(actor);
      await assertSucceeds(getDoc(s.ref(adb)));
      if (s.write) await assertSucceeds(s.write(adb, actor));
      if (s.create) await assertSucceeds(s.create(adb, actor));
      if (s.deletable) await assertSucceeds(deleteDoc(s.ref(adb)));
    },
  );

  describe.each(ROLES)('as %s', (role) => {
    it.each(surfaces.map((s) => [s.name, s] as const))(
      'reads as before and cannot write: %s',
      async (_name, s) => {
        const db = as(role);
        const readableBefore = await getDoc(s.ref(db)).then(
          () => true,
          () => false,
        );
        await archive();
        if (readableBefore) await assertSucceeds(getDoc(s.ref(db)));
        else await assertFails(getDoc(s.ref(db)));
        if (s.write) await assertFails(s.write(db, role));
        if (s.create) await assertFails(s.create(db, role));
        if (!s.deleteStaysAllowed) await assertFails(deleteDoc(s.ref(db)));
      },
    );

    it('still reads the workspace, its boards and an item', async () => {
      await archive();
      const db = as(role);
      await assertSucceeds(getDoc(doc(db, 'workspaces', WS)));
      await assertSucceeds(getDoc(doc(db, 'boards', MAIN_BOARD)));
      await assertSucceeds(getDoc(doc(db, 'boards', MAIN_BOARD, 'items', 'i1')));
      await assertSucceeds(getDoc(doc(db, 'docs', DOC, 'content', 'body')));
    });
  });

  describe('board creates and per-role controls', () => {
    const newBoard = (uid: string) =>
      boardDoc({
        access: { [uid]: 'owner' },
        createdBy: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    const CREATORS = [USERS.owner, USERS.admin, USERS.member] as const;

    it.each(CREATORS)(
      'control: %s can create a board while the workspace is active',
      async (uid) => {
        await assertSucceeds(setDoc(doc(as(uid), 'boards', 'boardNew'), newBoard(uid)));
      },
    );

    it.each(CREATORS)('%s cannot create a board in an archived workspace', async (uid) => {
      const db = as(uid);
      // Same payload, same role: only the stamp differs.
      await archive();
      await assertFails(setDoc(doc(db, 'boards', 'boardNew'), newBoard(uid)));
      await restore();
      await assertSucceeds(setDoc(doc(db, 'boards', 'boardNew'), newBoard(uid)));
    });

    it.each([USERS.admin, USERS.member] as const)(
      'control: %s can create an item and an update on a shareable board while active',
      async (uid) => {
        const db = as(uid);
        await assertSucceeds(
          setDoc(doc(db, 'boards', SHAREABLE_BOARD, 'items', 'iRole'), {
            ...itemDoc({ createdBy: uid, updatedBy: uid }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
        );
        await assertSucceeds(
          setDoc(doc(db, 'boards', SHAREABLE_BOARD, 'items', 'i1', 'updates', 'uRole'), {
            ...updateDocData({ authorId: uid }),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
        );
        await assertSucceeds(
          updateDoc(
            doc(db, 'boards', SHAREABLE_BOARD, 'items', 'i1'),
            touch(uid, { name: 'Renamed' }),
          ),
        );
      },
    );
  });

  it('keeps per-user favorites and recents writable', async () => {
    await archive();
    const db = as(USERS.member);
    await assertSucceeds(
      setDoc(doc(db, 'users', USERS.member, 'recents', MAIN_BOARD), {
        boardId: MAIN_BOARD,
        workspaceId: WS,
        visitedAt: serverTimestamp(),
      }),
    );
  });

  it('lets people clear their own presence record', async () => {
    await archive();
    await assertSucceeds(
      deleteDoc(doc(as(USERS.owner), 'boards', MAIN_BOARD, 'presence', USERS.owner)),
    );
    await assertSucceeds(deleteDoc(doc(as(USERS.owner), 'docs', DOC, 'presence', USERS.owner)));
  });

  it('restores: the same writes work again once the stamp is cleared', async () => {
    await archive();
    const db = as(USERS.member);
    await assertFails(
      updateDoc(doc(db, 'boards', MAIN_BOARD, 'items', 'i1'), touch(USERS.member, { name: 'X' })),
    );
    await restore();
    await assertSucceeds(
      updateDoc(doc(db, 'boards', MAIN_BOARD, 'items', 'i1'), touch(USERS.member, { name: 'X' })),
    );
    await assertSucceeds(
      updateDoc(doc(as(USERS.owner), 'workspaces', WS), {
        name: 'Back',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('treats an explicit null stamp as active', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(
        doc(ctx.firestore(), 'workspaces', WS),
        { archivedAt: null, archivedBy: null },
        { merge: true },
      );
    });
    await assertSucceeds(
      updateDoc(doc(as(USERS.member), 'boards', MAIN_BOARD, 'items', 'i1'), touch(USERS.member)),
    );
  });
});

describe('clients cannot write the archive fields', () => {
  it.each(ROLES)(
    '%s cannot set or change archivedAt or archivedBy on the workspace',
    async (role) => {
      const ref = doc(as(role), 'workspaces', WS);
      if (role === USERS.owner || role === USERS.admin) {
        // Control: owners and admins can rename, so only the two fields are what is refused.
        await assertSucceeds(updateDoc(ref, { name: 'Renamed', updatedAt: serverTimestamp() }));
      }
      await assertFails(
        updateDoc(ref, { archivedAt: serverTimestamp(), updatedAt: serverTimestamp() }),
      );
      await assertFails(updateDoc(ref, { archivedBy: role, updatedAt: serverTimestamp() }));
      await assertFails(
        updateDoc(ref, {
          name: 'Renamed again',
          archivedAt: serverTimestamp(),
          archivedBy: role,
          updatedAt: serverTimestamp(),
        }),
      );
      // Clearing the stamp on an archived workspace is refused too, even for the owner.
      await archive();
      await assertFails(
        updateDoc(ref, { archivedAt: null, archivedBy: null, updatedAt: serverTimestamp() }),
      );
      await assertFails(updateDoc(ref, { archivedAt: null, updatedAt: serverTimestamp() }));
    },
  );

  it('cannot create a workspace carrying archivedAt or archivedBy', async () => {
    const payload = (extra: Record<string, unknown>) => newWorkspacePayload('newcomer', extra);
    await assertSucceeds(setDoc(doc(as('newcomer'), 'workspaces', 'wsOk'), payload({}))); // control
    await assertFails(
      setDoc(doc(as('newcomer'), 'workspaces', 'wsA'), payload({ archivedAt: serverTimestamp() })),
    );
    await assertFails(
      setDoc(doc(as('newcomer'), 'workspaces', 'wsB'), payload({ archivedAt: null })),
    );
    await assertFails(
      setDoc(doc(as('newcomer'), 'workspaces', 'wsC'), payload({ archivedBy: 'newcomer' })),
    );
  });
});

describe('a workspace that was never archived behaves as before', () => {
  it.each(ROLES)('%s keeps the access its role had', async (role) => {
    const db = as(role);
    await assertSucceeds(getDoc(doc(db, 'boards', MAIN_BOARD)));
    const canEdit = role !== USERS.viewer;
    const write = updateDoc(
      doc(db, 'boards', MAIN_BOARD, 'items', 'i1'),
      touch(role, { name: 'Renamed' }),
    );
    if (canEdit) await assertSucceeds(write);
    else await assertFails(write);
  });

  it('the shared schema accepts both states', () => {
    const base = { ...workspaceDoc(), createdAt: seedTs, updatedAt: seedTs };
    expect(workspaceSchema.safeParse(base).success).toBe(true);
    expect(
      workspaceSchema.safeParse({ ...base, archivedAt: seedTs, archivedBy: USERS.owner }).success,
    ).toBe(true);
    expect(workspaceSchema.safeParse({ ...base, archivedAt: null, archivedBy: null }).success).toBe(
      true,
    );
  });
});
