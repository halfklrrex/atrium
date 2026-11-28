import {
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SERVER_OWNED_USER_FIELDS } from '@atrium/shared';
import {
  MAIN_BOARD,
  PRIVATE_BOARD,
  USERS,
  WS,
  boardDoc,
  createTestEnv,
  itemDoc,
  seedFixture,
  updateDocData,
  replyDocData,
  workspaceDoc,
} from './helpers';

/**
 * GDPR-2 PR 2 (docs/specs/GDPR-2-export-and-deletion.md, "Rules"): `deletionJobs/**` and
 * `system/**` are Functions only, the seal (`memberIds: []`, `roles: {}`) leaves a workspace
 * invisible and read-only-nothing to its former members, and the server-only fields can't be
 * written by a client.
 */

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await createTestEnv();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedFixture(env);
});

type Db = ReturnType<ReturnType<RulesTestEnvironment['authenticatedContext']>['firestore']>;
const as = (uid: string, claims: Record<string, unknown> = {}) =>
  env.authenticatedContext(uid, claims).firestore();
const anon = () => env.unauthenticatedContext().firestore();

const seedTs = Timestamp.fromMillis(1_700_000_000_000);
const ROLES = [USERS.owner, USERS.admin, USERS.member, USERS.viewer] as const;

// ---------------------------------------------------------------------------
// deletionJobs and system: nobody
// ---------------------------------------------------------------------------

describe('deletionJobs and system/deletionAudit are Functions only', () => {
  const paths: string[][] = [
    ['deletionJobs', 'account-member'],
    ['deletionJobs', 'workspace-ws1'],
    ['deletionJobs', 'account-member', 'boards', 'b1'],
    ['system', 'deletionAudit', 'entries', 'e1'],
    ['system', 'accountAudit'],
    ['system', 'mcpAudit'],
  ];

  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (const p of paths) {
        const [first, ...rest] = p;
        await setDoc(doc(db, first as string, ...rest), {
          kind: 'account',
          uid: USERS.member,
          email: 'avery@example.com',
          status: 'running',
          counts: { boards: 1 },
        });
      }
    });
  });

  const actors: Array<[string, () => Db]> = [
    ['the person the job is about', () => as(USERS.member)],
    ['the workspace owner', () => as(USERS.owner)],
    ['a site admin', () => as(USERS.admin, { admin: true })],
    ['a pending account', () => as(USERS.member, { acct: 'pending' })],
    ['a signed-out visitor', () => anon()],
  ];

  describe.each(actors)('%s', (_label, db) => {
    it.each(paths.map((p) => [p.join('/'), p] as const))(
      'cannot read or write %s',
      async (_n, p) => {
        const [first, ...rest] = p;
        const ref = doc(db(), first as string, ...rest);
        await assertFails(getDoc(ref));
        await assertFails(setDoc(ref, { status: 'failed' }));
        await assertFails(updateDoc(ref, { status: 'failed' }));
        await assertFails(deleteDoc(ref));
      },
    );

    it('cannot create a job or an audit row', async () => {
      await assertFails(setDoc(doc(db(), 'deletionJobs', 'account-new'), { status: 'running' }));
      await assertFails(
        setDoc(doc(db(), 'system', 'deletionAudit', 'entries', 'new'), { kind: 'account' }),
      );
      await assertFails(
        setDoc(doc(db(), 'deletionJobs', 'account-new', 'boards', 'b9'), { done: false }),
      );
    });

    it('cannot list them', async () => {
      await assertFails(getDocs(collection(db(), 'deletionJobs')));
      await assertFails(
        getDocs(query(collection(db(), 'deletionJobs'), where('status', '==', 'running'))),
      );
      await assertFails(getDocs(collection(db(), 'deletionJobs', 'account-member', 'boards')));
      await assertFails(getDocs(collection(db(), 'system', 'deletionAudit', 'entries')));
    });
  });
});

// ---------------------------------------------------------------------------
// Server-only fields
// ---------------------------------------------------------------------------

describe('server-only deletion and export fields', () => {
  it('a person cannot write lastExportAt on their own user doc', async () => {
    const own = doc(as(USERS.member), 'users', USERS.member);
    await assertSucceeds(updateDoc(own, { timezone: 'Europe/Paris' })); // control: the doc is writable
    await assertFails(updateDoc(own, { lastExportAt: serverTimestamp() }));
    await assertFails(updateDoc(own, { lastExportAt: Timestamp.fromMillis(0) }));
    await assertFails(updateDoc(own, { timezone: 'UTC', lastExportAt: serverTimestamp() }));
  });

  it('nobody can create a user doc carrying lastExportAt', async () => {
    const fresh = doc(as('newcomer'), 'users', 'newcomer');
    await assertFails(
      setDoc(fresh, {
        displayName: 'Avery Quinn',
        email: 'avery@example.com',
        photoURL: null,
        timezone: 'UTC',
        locale: 'en',
        lastWorkspaceId: null,
        theme: 'system',
        createdAt: serverTimestamp(),
        lastExportAt: serverTimestamp(),
      }),
    );
  });

  it('keeps lastExportAt out of the list of fields that clients may change', () => {
    // The users update rule is a whitelist (timezone, locale, lastWorkspaceId, theme,
    // notificationPrefs): the field is protected by omission, not by name. This pins the shared
    // constant so a rename is noticed.
    expect([...SERVER_OWNED_USER_FIELDS]).toEqual([
      'accountStatus',
      'statusChangedAt',
      'statusChangedBy',
    ]);
  });

  it.each(ROLES)('%s cannot write deletingAt or deletionJobId on a workspace', async (uid) => {
    const ref = doc(as(uid), 'workspaces', WS);
    if (uid === USERS.owner || uid === USERS.admin) {
      // Control: owners and admins can rename, so only the two fields are what is refused.
      await assertSucceeds(updateDoc(ref, { name: 'Renamed', updatedAt: serverTimestamp() }));
    }
    await assertFails(
      updateDoc(ref, { deletingAt: serverTimestamp(), updatedAt: serverTimestamp() }),
    );
    await assertFails(
      updateDoc(ref, { deletionJobId: 'workspace-ws1', updatedAt: serverTimestamp() }),
    );
    await assertFails(
      updateDoc(ref, {
        name: 'Renamed again',
        deletingAt: serverTimestamp(),
        deletionJobId: 'workspace-ws1',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('a client cannot create a workspace carrying deletingAt or deletionJobId', async () => {
    const payload = (extra: Record<string, unknown>) => ({
      name: 'Mine',
      description: '',
      icon: 'M',
      color: '#00c875',
      ownerId: 'newcomer',
      memberIds: ['newcomer'],
      roles: { newcomer: 'owner' },
      kind: 'open',
      createdAt: serverTimestamp(),
      createdBy: 'newcomer',
      updatedAt: serverTimestamp(),
      ...extra,
    });
    await assertSucceeds(setDoc(doc(as('newcomer'), 'workspaces', 'wsOk'), payload({}))); // control
    await assertFails(
      setDoc(doc(as('newcomer'), 'workspaces', 'wsA'), payload({ deletingAt: serverTimestamp() })),
    );
    await assertFails(
      setDoc(doc(as('newcomer'), 'workspaces', 'wsB'), payload({ deletionJobId: 'workspace-wsB' })),
    );
  });
});

// ---------------------------------------------------------------------------
// The seal: a sealed workspace is invisible and immutable to everyone who was in it
// ---------------------------------------------------------------------------

const SHAREABLE_BOARD = 'boardShare';
const DASHBOARD = 'dash1';
const DOC = 'doc1';

function viewData(uid: string) {
  return {
    name: 'Main table',
    type: 'table',
    position: 'a0',
    ownerId: null,
    settings: { filter: {}, hiddenColumnIds: [] },
    createdAt: seedTs,
    createdBy: USERS.owner,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };
}

const presenceData = () => ({
  uid: '',
  lastActiveAt: serverTimestamp(),
  expiresAt: Timestamp.fromMillis(Date.now() + 30 * 60 * 1000),
});

/** Everything the seal test checks, on top of `seedFixture` (workspace, folder, two boards, item, update, reply). */
async function seedWorkspaceContents() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'workspaces', WS), workspaceDoc());
    for (const uid of ROLES) {
      await setDoc(doc(db, 'workspaces', WS, 'members', uid), {
        displayName: uid,
        email: `${uid}@example.com`,
        photoURL: null,
        role: workspaceDoc().roles[uid],
        joinedAt: seedTs,
      });
    }
    await setDoc(doc(db, 'workspaces', WS, 'invites', 'inv1'), {
      email: 'invitee@example.com',
      role: 'member',
      status: 'pending',
      invitedBy: USERS.owner,
      createdAt: seedTs,
    });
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
      createdBy: USERS.owner,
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
    // seedFixture's main board and private board, plus a shareable board.
    await setDoc(doc(db, 'boards', MAIN_BOARD), boardDoc());
    await setDoc(
      doc(db, 'boards', PRIVATE_BOARD),
      boardDoc({
        kind: 'private',
        name: 'Secret',
        access: { [USERS.owner]: 'owner', [USERS.member]: 'editor', [USERS.viewer]: 'viewer' },
      }),
    );
    await setDoc(
      doc(db, 'boards', SHAREABLE_BOARD),
      boardDoc({
        kind: 'shareable',
        name: 'Shared',
        access: { [USERS.owner]: 'owner', [USERS.admin]: 'editor', [USERS.member]: 'editor' },
      }),
    );
    for (const b of [MAIN_BOARD, PRIVATE_BOARD, SHAREABLE_BOARD]) {
      await setDoc(doc(db, 'boards', b, 'items', 'i1'), itemDoc());
      await setDoc(
        doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1'),
        updateDocData({ authorId: USERS.owner }),
      );
      await setDoc(
        doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1', 'replies', 'r1'),
        replyDocData({ authorId: USERS.owner }),
      );
      await setDoc(doc(db, 'boards', b, 'activity', 'a1'), {
        kind: 'item_created',
        itemId: 'i1',
        actorId: USERS.owner,
        actorName: 'Owner',
        createdAt: seedTs,
      });
      await setDoc(doc(db, 'boards', b, 'views', 'main'), viewData(USERS.owner));
      await setDoc(doc(db, 'boards', b, 'presence', USERS.owner), {
        uid: USERS.owner,
        lastActiveAt: seedTs,
        expiresAt: Timestamp.fromMillis(Date.now() + 30 * 60 * 1000),
      });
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
      expiresAt: Timestamp.fromMillis(Date.now() + 30 * 60 * 1000),
    });
  });
}

/** What the seal writes (with rules disabled, standing in for the Function's transaction). */
async function seal() {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(
      doc(ctx.firestore(), 'workspaces', WS),
      { memberIds: [], roles: {}, deletingAt: seedTs, deletionJobId: `workspace-${WS}` },
      { merge: true },
    );
  });
}

interface Surface {
  name: string;
  ref: (db: Db) => ReturnType<typeof doc>;
  /** A write the owner may make before the seal (the control), valid for the unsealed rules. */
  write: (db: Db, uid: string) => Promise<unknown>;
  /** The owner may also delete it before the seal. */
  deletable?: boolean;
  /** Only Functions write it: even the owner's write is refused before the seal. */
  functionsOnly?: boolean;
}

const touch = (uid: string, extra: Record<string, unknown> = {}) => ({
  ...extra,
  updatedAt: serverTimestamp(),
  updatedBy: uid,
});

const surfaces: Surface[] = [
  {
    name: 'the workspace document',
    ref: (db) => doc(db, 'workspaces', WS),
    write: (db) =>
      updateDoc(doc(db, 'workspaces', WS), { name: 'Renamed', updatedAt: serverTimestamp() }),
  },
  {
    name: 'a member document',
    ref: (db) => doc(db, 'workspaces', WS, 'members', USERS.member),
    write: (db) =>
      updateDoc(doc(db, 'workspaces', WS, 'members', USERS.member), { displayName: 'X' }),
    functionsOnly: true,
  },
  {
    name: 'an invite',
    ref: (db) => doc(db, 'workspaces', WS, 'invites', 'inv1'),
    write: (db) => updateDoc(doc(db, 'workspaces', WS, 'invites', 'inv1'), { status: 'revoked' }),
    functionsOnly: true,
  },
  {
    name: 'a folder',
    ref: (db) => doc(db, 'workspaces', WS, 'folders', 'f1'),
    write: (db) =>
      updateDoc(doc(db, 'workspaces', WS, 'folders', 'f1'), {
        name: 'Renamed',
        updatedAt: serverTimestamp(),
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
    deletable: true,
  },
  {
    name: 'a team',
    ref: (db) => doc(db, 'workspaces', WS, 'teams', 'team1'),
    write: (db, uid) =>
      updateDoc(doc(db, 'workspaces', WS, 'teams', 'team1'), touch(uid, { name: 'Renamed' })),
    deletable: true,
  },
  ...[MAIN_BOARD, PRIVATE_BOARD, SHAREABLE_BOARD].flatMap((b): Surface[] => {
    const label = {
      [MAIN_BOARD]: 'a main board',
      [PRIVATE_BOARD]: 'a private board with explicit access',
      [SHAREABLE_BOARD]: 'a shareable board',
    }[b];
    return [
      {
        name: label as string,
        ref: (db) => doc(db, 'boards', b),
        write: (db, uid) => updateDoc(doc(db, 'boards', b), touch(uid, { name: 'Renamed' })),
      },
      {
        name: `an item of ${label}`,
        ref: (db) => doc(db, 'boards', b, 'items', 'i1'),
        write: (db, uid) =>
          updateDoc(doc(db, 'boards', b, 'items', 'i1'), touch(uid, { name: 'Renamed' })),
        deletable: true,
      },
      {
        name: `an update of ${label}`,
        ref: (db) => doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1'),
        write: (db) =>
          updateDoc(doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1'), {
            content: 'Edited',
            updatedAt: serverTimestamp(),
          }),
        deletable: true,
      },
      {
        name: `a reply of ${label}`,
        ref: (db) => doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1', 'replies', 'r1'),
        write: (db) =>
          updateDoc(doc(db, 'boards', b, 'items', 'i1', 'updates', 'u1', 'replies', 'r1'), {
            content: 'Edited',
            updatedAt: serverTimestamp(),
          }),
        deletable: true,
      },
      {
        name: `an activity entry of ${label}`,
        ref: (db) => doc(db, 'boards', b, 'activity', 'a1'),
        write: (db) => updateDoc(doc(db, 'boards', b, 'activity', 'a1'), { actorName: 'X' }),
        functionsOnly: true,
      },
      {
        name: `a view of ${label}`,
        ref: (db) => doc(db, 'boards', b, 'views', 'main'),
        write: (db, uid) => setDoc(doc(db, 'boards', b, 'views', 'main'), viewData(uid)),
      },
      {
        name: `a presence record of ${label}`,
        ref: (db) => doc(db, 'boards', b, 'presence', USERS.owner),
        write: (db, uid) =>
          setDoc(doc(db, 'boards', b, 'presence', uid), { ...presenceData(), uid }),
        deletable: true,
      },
    ];
  }),
  {
    name: 'a dashboard',
    ref: (db) => doc(db, 'dashboards', DASHBOARD),
    write: (db, uid) =>
      updateDoc(doc(db, 'dashboards', DASHBOARD), touch(uid, { name: 'Renamed' })),
  },
  {
    name: 'a doc',
    ref: (db) => doc(db, 'docs', DOC),
    write: (db, uid) => updateDoc(doc(db, 'docs', DOC), touch(uid, { name: 'Renamed' })),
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
    write: (db, uid) => setDoc(doc(db, 'docs', DOC, 'presence', uid), { ...presenceData(), uid }),
    deletable: true,
  },
];

describe('a sealed workspace', () => {
  beforeEach(async () => {
    await seedWorkspaceContents();
  });

  it.each(surfaces.map((s) => [s.name, s] as const))(
    'control: the owner can use %s before the seal',
    async (_name, s) => {
      const db = as(USERS.owner);
      await assertSucceeds(getDoc(s.ref(db)));
      if (s.functionsOnly) {
        await assertFails(s.write(db, USERS.owner));
        return;
      }
      await assertSucceeds(s.write(db, USERS.owner));
      if (s.deletable) await assertSucceeds(deleteDoc(s.ref(db)));
    },
  );

  describe.each(ROLES)('former %s', (role) => {
    it.each(surfaces.map((s) => [s.name, s] as const))(
      'reads and writes nothing: %s',
      async (_name, s) => {
        await seal();
        const db = as(role);
        await assertFails(getDoc(s.ref(db)));
        await assertFails(s.write(db, role));
        await assertFails(deleteDoc(s.ref(db)));
      },
    );

    it('cannot list anything in the workspace', async () => {
      await seal();
      const db = as(role);
      await assertFails(
        getDocs(
          query(
            collection(db, 'boards'),
            where('workspaceId', '==', WS),
            where('kind', '==', 'main'),
          ),
        ),
      );
      await assertFails(
        getDocs(
          query(
            collection(db, 'boards'),
            where('workspaceId', '==', WS),
            where('accessUids', 'array-contains', role),
          ),
        ),
      );
      await assertFails(
        getDocs(
          query(
            collection(db, 'dashboards'),
            where('workspaceId', '==', WS),
            where('kind', '==', 'main'),
          ),
        ),
      );
      await assertFails(
        getDocs(
          query(
            collection(db, 'docs'),
            where('workspaceId', '==', WS),
            where('kind', '==', 'main'),
          ),
        ),
      );
      await assertFails(getDocs(collection(db, 'workspaces', WS, 'members')));
      await assertFails(getDocs(collection(db, 'workspaces', WS, 'invites')));
      await assertFails(getDocs(collection(db, 'workspaces', WS, 'folders')));
      await assertFails(getDocs(collection(db, 'workspaces', WS, 'templates')));
      await assertFails(getDocs(collection(db, 'workspaces', WS, 'teams')));
      await assertFails(getDocs(collection(db, 'boards', MAIN_BOARD, 'items')));
      await assertFails(getDocs(collection(db, 'boards', MAIN_BOARD, 'activity')));
    });

    it('cannot create anything in it', async () => {
      await seal();
      const db = as(role);
      await assertFails(
        setDoc(doc(db, 'boards', 'newBoard'), {
          ...boardDoc({ access: { [role]: 'owner' }, createdBy: role }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(doc(db, 'boards', MAIN_BOARD, 'items', 'new'), {
          ...itemDoc({ createdBy: role, updatedBy: role }),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
      );
      await assertFails(
        setDoc(doc(db, 'workspaces', WS, 'folders', 'new'), {
          name: 'New',
          parentFolderId: null,
          color: '#ffcb00',
          position: 'a1',
          createdAt: serverTimestamp(),
          createdBy: role,
          updatedAt: serverTimestamp(),
        }),
      );
    });
  });

  it('control: the same checks fail only because of the seal (an unsealed member reads)', async () => {
    await assertSucceeds(getDoc(doc(as(USERS.member), 'workspaces', WS)));
    await assertSucceeds(getDoc(doc(as(USERS.member), 'boards', MAIN_BOARD)));
    await seal();
    await assertFails(getDoc(doc(as(USERS.member), 'workspaces', WS)));
    await assertFails(getDoc(doc(as(USERS.member), 'boards', MAIN_BOARD)));
    expect(true).toBe(true);
  });
});
