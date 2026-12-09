/**
 * The single place that knows Firestore paths and converters (architecture section 4).
 * Components and hooks never build paths by hand - they use `refs`, `queries` and `writes`.
 */
import {
  MAX_RECENTS,
  createBoardInputSchema,
  createWorkspaceInputSchema,
  defaultBoardStructure,
  saveTemplateInputSchema,
  templateDetailsSchema,
  templateFromBoard,
  withoutServerColumnFields,
  duplicateBoardName,
  folderInputSchema,
  type Board,
  type BoardStructure,
  type BoardTemplate,
  type BoardView,
  type BoardKind,
  type CreateBoardInput,
  type CreateWorkspaceInput,
  type EntityState,
  type Favorite,
  type Friend,
  type FriendRequest,
  type FriendRequestState,
  type SentFriendRequest,
  type Folder,
  type FolderInput,
  type Item,
  type ItemUpdate,
  type ApiToken,
  type CalendarFeed,
  type IncomingHook,
  type Webhook,
  type McpGrant,
  type Notification,
  type Recent,
  type SaveTemplateInput,
  type TemplateDetailsInput,
  type TemplateSampleItem,
  type TemplateStructure,
  type UpdateReply,
  type User,
  type UserProfileUpdate,
  type Workspace,
  type WorkspaceInvite,
  type WorkspaceMember,
} from '@atrium/shared';
import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  deleteField,
  updateDoc,
  where,
  writeBatch,
  type CollectionReference,
  type DocumentData,
  type DocumentReference,
  type FirestoreDataConverter,
  type Query,
} from 'firebase/firestore';
import { newSlugId } from '../lib/ids';
import { auth, db } from '../lib/firebase';
import { newBoardSeedItems, type NewItemInput } from './seed-items';
import { sampleItemsToInputs } from './template-items';
import type {
  BoardDoc,
  BoardViewDoc,
  FavoriteDoc,
  FolderDoc,
  FriendDoc,
  FriendRequestDoc,
  FriendRequestStateDoc,
  SentFriendRequestDoc,
  ItemDoc,
  InviteDoc,
  ItemUpdateDoc,
  ApiTokenDoc,
  CalendarFeedDoc,
  IncomingHookDoc,
  WebhookDoc,
  McpGrantDoc,
  MemberDoc,
  NotificationDoc,
  RecentDoc,
  TemplateDoc,
  UpdateReplyDoc,
  UserDoc,
  WithId,
  WorkspaceDoc,
} from './model';

/**
 * Reads are typed by trusting the writers (security rules + callable functions validate on the way in).
 * `serverTimestamps: 'estimate'` keeps timestamps defined for pending local writes.
 */
function converter<T extends object>(): FirestoreDataConverter<WithId<T>, DocumentData> {
  return {
    toFirestore: ({ id: _id, ...data }) => data as DocumentData,
    fromFirestore: (snapshot, options) =>
      ({
        ...(snapshot.data({ ...options, serverTimestamps: 'estimate' }) as T),
        id: snapshot.id,
      }) as WithId<T>,
  };
}

const userConverter = converter<User>();
const workspaceConverter = converter<Workspace>();
const folderConverter = converter<Folder>();
const boardConverter = converter<Board>();
const viewConverter = converter<BoardView>();
const itemConverter = converter<Item>();
const itemUpdateConverter = converter<ItemUpdate>();
const updateReplyConverter = converter<UpdateReply>();
const favoriteConverter = converter<Favorite>();
const recentConverter = converter<Recent>();
const notificationConverter = converter<Notification>();
const mcpGrantConverter = converter<McpGrant>();
const friendConverter = converter<Friend>();
const friendRequestConverter = converter<FriendRequest>();
const friendRequestStateConverter = converter<FriendRequestState>();
const sentFriendRequestConverter = converter<SentFriendRequest>();
const apiTokenConverter = converter<ApiToken>();
const calendarFeedConverter = converter<CalendarFeed>();
const webhookConverter = converter<Webhook>();
const incomingHookConverter = converter<IncomingHook>();
const memberConverter = converter<WorkspaceMember>();
const inviteConverter = converter<WorkspaceInvite>();
const templateConverter = converter<BoardTemplate>();

const COLLECTIONS = {
  users: 'users',
  workspaces: 'workspaces',
  folders: 'folders',
  members: 'members',
  invites: 'invites',
  templates: 'templates',
  boards: 'boards',
  items: 'items',
  views: 'views',
  updates: 'updates',
  replies: 'replies',
  favorites: 'favorites',
  recents: 'recents',
  notifications: 'notifications',
  mcpGrants: 'mcpGrants',
  friends: 'friends',
  friendRequests: 'friendRequests',
  friendRequestStates: 'friendRequestStates',
  sentFriendRequests: 'sentFriendRequests',
  apiTokens: 'apiTokens',
  calendarFeeds: 'calendarFeeds',
} as const;

/**
 * The signed-in user's uid for the `updatedBy` stamp every board update carries (rules require it
 * to equal the caller; the activity log attributes board changes to it).
 */
export function requireUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Sign in to continue.');
  return uid;
}

export const refs = {
  user: (uid: string): DocumentReference<UserDoc> =>
    doc(db, COLLECTIONS.users, uid).withConverter(userConverter),
  favorites: (uid: string): CollectionReference<FavoriteDoc> =>
    collection(db, COLLECTIONS.users, uid, COLLECTIONS.favorites).withConverter(favoriteConverter),
  recents: (uid: string): CollectionReference<RecentDoc> =>
    collection(db, COLLECTIONS.users, uid, COLLECTIONS.recents).withConverter(recentConverter),

  /** Written only by Cloud Functions; the recipient reads them and sets `readAt` or deletes. */
  notifications: (uid: string): CollectionReference<NotificationDoc> =>
    collection(db, COLLECTIONS.users, uid, COLLECTIONS.notifications).withConverter(
      notificationConverter,
    ),

  /** Connected apps (OPS4). Written only by Cloud Functions; the owner reads their own. */
  mcpGrants: (uid: string): CollectionReference<McpGrantDoc> =>
    collection(db, COLLECTIONS.users, uid, COLLECTIONS.mcpGrants).withConverter(mcpGrantConverter),

  /** Friends (FRIENDS-1). Written only by Cloud Functions; the owner reads their own. */
  friends: (uid: string): CollectionReference<FriendDoc> =>
    collection(db, COLLECTIONS.users, uid, COLLECTIONS.friends).withConverter(friendConverter),

  /** Friend requests (FRIENDS-1). Written only by Cloud Functions; the sender and recipient read them. */
  friendRequests: (): CollectionReference<FriendRequestDoc> =>
    collection(db, COLLECTIONS.friendRequests).withConverter(friendRequestConverter),

  /** The person's own outbox: one row per email they asked, whether or not it has an account. */
  sentFriendRequests: (uid: string): CollectionReference<SentFriendRequestDoc> =>
    collection(db, COLLECTIONS.users, uid, COLLECTIONS.sentFriendRequests).withConverter(
      sentFriendRequestConverter,
    ),

  /** The requests the person declined (FRIENDS-1). Written only by Cloud Functions; only they read them. */
  friendRequestStates: (uid: string): CollectionReference<FriendRequestStateDoc> =>
    collection(db, COLLECTIONS.users, uid, COLLECTIONS.friendRequestStates).withConverter(
      friendRequestStateConverter,
    ),

  /** Personal access tokens (P8). Written only by Cloud Functions; the owner reads their own. */
  apiTokens: (uid: string): CollectionReference<ApiTokenDoc> =>
    collection(db, COLLECTIONS.users, uid, COLLECTIONS.apiTokens).withConverter(apiTokenConverter),

  /** Calendar subscription feeds (CAL-1). Written only by Cloud Functions; the owner reads their own. */
  calendarFeeds: (uid: string): CollectionReference<CalendarFeedDoc> =>
    collection(db, COLLECTIONS.users, uid, COLLECTIONS.calendarFeeds).withConverter(
      calendarFeedConverter,
    ),

  /** Outgoing webhooks of a board (P8). Board owners read them; written only by Cloud Functions. */
  webhooks: (boardId: string): CollectionReference<WebhookDoc> =>
    collection(db, 'boards', boardId, 'webhooks').withConverter(webhookConverter),
  /** Incoming webhooks of a board (P8). Board owners read them; written only by Cloud Functions. */
  incomingHooks: (boardId: string): CollectionReference<IncomingHookDoc> =>
    collection(db, 'boards', boardId, 'incomingHooks').withConverter(incomingHookConverter),

  workspaces: (): CollectionReference<WorkspaceDoc> =>
    collection(db, COLLECTIONS.workspaces).withConverter(workspaceConverter),
  workspace: (workspaceId: string): DocumentReference<WorkspaceDoc> =>
    doc(db, COLLECTIONS.workspaces, workspaceId).withConverter(workspaceConverter),
  folders: (workspaceId: string): CollectionReference<FolderDoc> =>
    collection(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.folders).withConverter(
      folderConverter,
    ),
  members: (workspaceId: string): CollectionReference<MemberDoc> =>
    collection(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.members).withConverter(
      memberConverter,
    ),
  /** Owner/admin only (rules); invitees see theirs through the listMyInvites callable. */
  invites: (workspaceId: string): CollectionReference<InviteDoc> =>
    collection(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.invites).withConverter(
      inviteConverter,
    ),

  /** Saved board templates of a workspace; any member reads (rules). */
  templates: (workspaceId: string): CollectionReference<TemplateDoc> =>
    collection(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.templates).withConverter(
      templateConverter,
    ),

  boards: (): CollectionReference<BoardDoc> =>
    collection(db, COLLECTIONS.boards).withConverter(boardConverter),
  board: (boardId: string): DocumentReference<BoardDoc> =>
    doc(db, COLLECTIONS.boards, boardId).withConverter(boardConverter),
  items: (boardId: string): CollectionReference<ItemDoc> =>
    collection(db, COLLECTIONS.boards, boardId, COLLECTIONS.items).withConverter(itemConverter),
  item: (boardId: string, itemId: string): DocumentReference<ItemDoc> =>
    doc(db, COLLECTIONS.boards, boardId, COLLECTIONS.items, itemId).withConverter(itemConverter),
  views: (boardId: string): CollectionReference<BoardViewDoc> =>
    collection(db, COLLECTIONS.boards, boardId, COLLECTIONS.views).withConverter(viewConverter),
  view: (boardId: string, viewId: string): DocumentReference<BoardViewDoc> =>
    doc(db, COLLECTIONS.boards, boardId, COLLECTIONS.views, viewId).withConverter(viewConverter),
  updates: (boardId: string, itemId: string): CollectionReference<ItemUpdateDoc> =>
    collection(
      db,
      COLLECTIONS.boards,
      boardId,
      COLLECTIONS.items,
      itemId,
      COLLECTIONS.updates,
    ).withConverter(itemUpdateConverter),
  update: (boardId: string, itemId: string, updateId: string): DocumentReference<ItemUpdateDoc> =>
    doc(
      db,
      COLLECTIONS.boards,
      boardId,
      COLLECTIONS.items,
      itemId,
      COLLECTIONS.updates,
      updateId,
    ).withConverter(itemUpdateConverter),
  replies: (
    boardId: string,
    itemId: string,
    updateId: string,
  ): CollectionReference<UpdateReplyDoc> =>
    collection(
      db,
      COLLECTIONS.boards,
      boardId,
      COLLECTIONS.items,
      itemId,
      COLLECTIONS.updates,
      updateId,
      COLLECTIONS.replies,
    ).withConverter(updateReplyConverter),
  reply: (
    boardId: string,
    itemId: string,
    updateId: string,
    replyId: string,
  ): DocumentReference<UpdateReplyDoc> =>
    doc(
      db,
      COLLECTIONS.boards,
      boardId,
      COLLECTIONS.items,
      itemId,
      COLLECTIONS.updates,
      updateId,
      COLLECTIONS.replies,
      replyId,
    ).withConverter(updateReplyConverter),
};

/**
 * Untyped document references for writes. The converted `refs` above are for reading; writes that
 * use field paths, `deleteField()` or `serverTimestamp()` do not fit the converter's value types.
 */
export const plainRefs = {
  user: (uid: string): DocumentReference<DocumentData> => doc(db, COLLECTIONS.users, uid),
  notification: (uid: string, id: string): DocumentReference<DocumentData> =>
    doc(db, COLLECTIONS.users, uid, COLLECTIONS.notifications, id),
  board: (boardId: string): DocumentReference<DocumentData> => doc(db, COLLECTIONS.boards, boardId),
  template: (workspaceId: string, templateId: string): DocumentReference<DocumentData> =>
    doc(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.templates, templateId),
  /** A fresh template reference (the id is generated on the client). */
  newTemplate: (workspaceId: string): DocumentReference<DocumentData> =>
    doc(collection(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.templates)),
  item: (boardId: string, itemId: string): DocumentReference<DocumentData> =>
    doc(db, COLLECTIONS.boards, boardId, COLLECTIONS.items, itemId),
  view: (boardId: string, viewId: string): DocumentReference<DocumentData> =>
    doc(db, COLLECTIONS.boards, boardId, COLLECTIONS.views, viewId),
  /** A fresh view reference (the id is generated on the client). */
  newView: (boardId: string): DocumentReference<DocumentData> =>
    doc(collection(db, COLLECTIONS.boards, boardId, COLLECTIONS.views)),
  /** A fresh item reference (the id is generated on the client). */
  newItem: (boardId: string): DocumentReference<DocumentData> =>
    doc(collection(db, COLLECTIONS.boards, boardId, COLLECTIONS.items)),
};

/** Firestore's `array-contains-any` takes at most 30 values. */
export const MY_WORK_TEAM_QUERY_CAP = 30;

export const queries = {
  /** Requests sent to the person (FRIENDS-1). The sender can't read these, so this is the only list. */
  friendRequestsReceived: (uid: string): Query<FriendRequestDoc> =>
    query(refs.friendRequests(), where('toUid', '==', uid)),

  /** The person's connected apps that are still live (OPS4). */
  liveMcpGrants: (uid: string): Query<McpGrantDoc> =>
    query(refs.mcpGrants(uid), where('revokedAt', '==', null)),

  /** The person's personal access tokens that are not revoked (P8); expired ones stay in the list. */
  liveApiTokens: (uid: string): Query<ApiTokenDoc> =>
    query(refs.apiTokens(uid), where('revokedAt', '==', null)),

  /** "My workspaces" - the query the rules are written for. */
  workspacesForMember: (uid: string): Query<WorkspaceDoc> =>
    query(refs.workspaces(), where('memberIds', 'array-contains', uid)),

  /** Pending invites of a workspace (owner/admin). */
  pendingInvites: (workspaceId: string): Query<InviteDoc> =>
    query(refs.invites(workspaceId), where('status', '==', 'pending')),

  /** Listing half 1: main boards of a workspace (visible to every member). */
  mainBoardsInWorkspace: (workspaceId: string): Query<BoardDoc> =>
    query(refs.boards(), where('workspaceId', '==', workspaceId), where('kind', '==', 'main')),

  /** Listing half 2: boards of a workspace that list the user in `accessUids` (private/shareable). */
  myBoardsInWorkspace: (workspaceId: string, uid: string): Query<BoardDoc> =>
    query(
      refs.boards(),
      where('workspaceId', '==', workspaceId),
      where('accessUids', 'array-contains', uid),
    ),

  /** The user's most recently visited boards, newest first. */
  recents: (uid: string): Query<RecentDoc> =>
    query(refs.recents(uid), orderBy('visitedAt', 'desc'), limit(MAX_RECENTS)),

  /** The bell list: newest first, `count` at a time ("Load more" raises it). */
  notifications: (uid: string, count: number): Query<NotificationDoc> =>
    query(refs.notifications(uid), orderBy('createdAt', 'desc'), limit(count)),

  /** Unread ones only, capped so the bell can say "99+" without counting the whole inbox. */
  unreadNotifications: (uid: string, cap: number): Query<NotificationDoc> =>
    query(refs.notifications(uid), where('readAt', '==', null), limit(cap)),

  /** My Work: active items of one board assigned to `uid` (server-maintained `assigneeUids`). */
  assignedItems: (boardId: string, uid: string): Query<ItemDoc> =>
    query(
      refs.items(boardId),
      where('assigneeUids', 'array-contains', uid),
      where('state', '==', 'active'),
    ),

  /**
   * My Work "via team" (TEAMS PR 3): active items of one board assigned to any of the person's
   * teams (server-maintained `assigneeTeamIds`; at most 30 ids, Firestore's `array-contains-any` cap).
   */
  teamAssignedItems: (boardId: string, teamIds: readonly string[]): Query<ItemDoc> =>
    query(
      refs.items(boardId),
      where('assigneeTeamIds', 'array-contains-any', teamIds.slice(0, MY_WORK_TEAM_QUERY_CAP)),
      where('state', '==', 'active'),
    ),

  /** Global search: active items of one board whose server-maintained `nameTokens` has `word`. */
  itemsByNameToken: (boardId: string, word: string, count: number): Query<ItemDoc> =>
    query(
      refs.items(boardId),
      where('nameTokens', 'array-contains', word),
      where('state', '==', 'active'),
      limit(count),
    ),

  activeItems: (boardId: string): Query<ItemDoc> =>
    query(refs.items(boardId), where('state', '==', 'active')),

  /**
   * Views the caller may list: the shared ones and their own personal ones. Two queries, because the
   * rules engine does not accept a single `ownerId in [null, uid]` list (see firestore.rules).
   */
  sharedViews: (boardId: string): Query<BoardViewDoc> =>
    query(refs.views(boardId), where('ownerId', '==', null)),
  personalViews: (boardId: string, uid: string): Query<BoardViewDoc> =>
    query(refs.views(boardId), where('ownerId', '==', uid)),

  deletedItems: (boardId: string): Query<ItemDoc> =>
    query(refs.items(boardId), where('state', '==', 'deleted')),

  archivedItems: (boardId: string): Query<ItemDoc> =>
    query(refs.items(boardId), where('state', '==', 'archived')),

  updates: (boardId: string, itemId: string): Query<ItemUpdateDoc> =>
    query(refs.updates(boardId, itemId), orderBy('createdAt', 'desc')),

  replies: (boardId: string, itemId: string, updateId: string): Query<UpdateReplyDoc> =>
    query(refs.replies(boardId, itemId, updateId), orderBy('createdAt', 'asc')),
};

/** Fields the UI may change on an existing board (a subset of what the rules allow editors/owners). */
export interface BoardPatch {
  name?: string;
  description?: string;
  folderId?: string | null;
  position?: string;
  kind?: BoardKind;
}

export const writes = {
  /** Create a workspace where the caller is the sole owner (the only create the rules permit). */
  async createWorkspace(uid: string, input: CreateWorkspaceInput): Promise<string> {
    const form = createWorkspaceInputSchema.parse(input);
    const created = doc(collection(db, COLLECTIONS.workspaces));
    await setDoc(created, {
      name: form.name,
      description: form.description,
      icon: form.icon,
      color: form.color,
      ownerId: uid,
      memberIds: [uid],
      roles: { [uid]: 'owner' },
      kind: form.kind,
      createdAt: serverTimestamp(),
      createdBy: uid,
      updatedAt: serverTimestamp(),
    });
    return created.id;
  },

  /** Presentation fields an owner/admin may edit (the rules reject anything else). */
  async updateWorkspace(
    workspaceId: string,
    patch: Partial<Pick<Workspace, 'name' | 'description' | 'icon' | 'color'>>,
  ): Promise<void> {
    await updateDoc(doc(db, COLLECTIONS.workspaces, workspaceId), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  },

  /** Update the signed-in user's own editable profile fields. */
  async updateUserProfile(uid: string, patch: UserProfileUpdate): Promise<void> {
    await updateDoc(doc(db, COLLECTIONS.users, uid), patch);
  },

  // ---- Folders ----

  async createFolder(
    uid: string,
    workspaceId: string,
    input: FolderInput,
    position: string,
  ): Promise<string> {
    const form = folderInputSchema.parse(input);
    const created = doc(collection(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.folders));
    await setDoc(created, {
      name: form.name,
      parentFolderId: form.parentFolderId,
      color: form.color,
      ...(form.icon ? { icon: form.icon } : {}),
      position,
      createdAt: serverTimestamp(),
      createdBy: uid,
      updatedAt: serverTimestamp(),
    });
    return created.id;
  },

  async updateFolder(
    workspaceId: string,
    folderId: string,
    patch: Partial<Pick<Folder, 'name' | 'color' | 'position' | 'parentFolderId'>> & {
      /** A new icon, or `null` to go back to the default folder glyph. */
      icon?: string | null;
    },
  ): Promise<void> {
    const { icon, ...rest } = patch;
    await updateDoc(doc(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.folders, folderId), {
      ...rest,
      ...(icon === undefined ? {} : { icon: icon === null ? deleteField() : icon }),
      updatedAt: serverTimestamp(),
    });
  },

  /**
   * Delete a folder after moving what is inside it to the workspace root: its boards (given with
   * fresh root positions) and its sub-folders. One atomic batch.
   */
  async deleteFolder(
    workspaceId: string,
    folderId: string,
    moved: {
      boards: { id: string; position: string }[];
      folders: { id: string; position: string }[];
    },
  ): Promise<void> {
    const batch = writeBatch(db);
    for (const board of moved.boards) {
      batch.update(doc(db, COLLECTIONS.boards, board.id), {
        folderId: null,
        position: board.position,
        updatedAt: serverTimestamp(),
        updatedBy: requireUid(),
      });
    }
    for (const folder of moved.folders) {
      batch.update(doc(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.folders, folder.id), {
        parentFolderId: null,
        position: folder.position,
        updatedAt: serverTimestamp(),
      });
    }
    batch.delete(doc(db, COLLECTIONS.workspaces, workspaceId, COLLECTIONS.folders, folderId));
    await batch.commit();
  },

  // ---- Boards ----

  /** Create a board with monday's default structure (Person, Status, Date and two groups). */
  async createBoard(
    uid: string,
    workspaceId: string,
    input: CreateBoardInput,
    position: string,
  ): Promise<string> {
    const structure = defaultBoardStructure(newSlugId);
    return writes.createBoardFromStructure(
      uid,
      workspaceId,
      input,
      position,
      structure,
      newBoardSeedItems(structure),
    );
  },

  /**
   * Create a board from a structure (columns, groups, terminology) and optional sample items, with
   * the caller as owner. `createBoard` (blank board) and `createBoardFromTemplate` both use it. The
   * board is created with empty `derivedColumnIds` / `serverManagedColumnIds` / `requiredColumnIds` (rules require it; the
   * `onBoardColumnsWritten` Function fills them). Items go in a second write once the board exists.
   */
  async createBoardFromStructure(
    uid: string,
    workspaceId: string,
    input: CreateBoardInput,
    position: string,
    structure: BoardStructure,
    sampleItems: readonly NewItemInput[],
  ): Promise<string> {
    const form = createBoardInputSchema.parse(input);
    const created = doc(collection(db, COLLECTIONS.boards));
    await setDoc(created, {
      workspaceId,
      folderId: form.folderId,
      name: form.name,
      description: '',
      kind: form.kind,
      access: { [uid]: 'owner' },
      accessUids: [uid],
      position,
      icon: null,
      ...structure,
      derivedColumnIds: [],
      serverManagedColumnIds: [],
      requiredColumnIds: [],
      state: 'active',
      deletedAt: null,
      createdAt: serverTimestamp(),
      createdBy: uid,
      updatedAt: serverTimestamp(),
    });

    // monday starts a new board with five sample items. They are a second write because the item
    // rules look the board up (`get()` sees the state before a batch, so a same-batch create fails).
    // If this write fails the board is still fine, just empty, so it is not worth failing the create.
    if (sampleItems.length === 0) return created.id;
    try {
      const batch = writeBatch(db);
      for (const item of sampleItems) {
        batch.set(plainRefs.newItem(created.id), {
          name: item.name,
          groupId: item.groupId,
          position: item.position,
          parentItemId: null,
          values: item.values ?? {},
          state: 'active',
          deletedAt: null,
          createdAt: serverTimestamp(),
          createdBy: uid,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      }
      await batch.commit();
    } catch (error) {
      console.warn('Could not add the sample items to the new board', error);
    }
    return created.id;
  },

  /**
   * Create a board from a built-in or saved template: its columns, groups and (when
   * `includeSampleItems`) its sample items. Group and column ids are kept so sample items resolve.
   */
  async createBoardFromTemplate(
    uid: string,
    workspaceId: string,
    input: CreateBoardInput,
    position: string,
    template: { structure: TemplateStructure; sampleItems: readonly TemplateSampleItem[] },
    options: { includeSampleItems: boolean } = { includeSampleItems: true },
  ): Promise<string> {
    const structure: BoardStructure = {
      columns: withoutServerColumnFields(structuredClone(template.structure.columns)),
      // Templates carry no subitems; subitems share the board's columns.
      subitemColumns: [],
      groups: structuredClone(template.structure.groups),
      itemTerminology: template.structure.itemTerminology,
    };
    const items = options.includeSampleItems
      ? sampleItemsToInputs(structure, template.sampleItems)
      : [];
    return writes.createBoardFromStructure(uid, workspaceId, input, position, structure, items);
  },

  /**
   * Save a board as a template of its workspace. With `includeItems` it reads the board's active
   * top-level items (up to 50, group then position order). Returns the new template id.
   */
  async saveBoardAsTemplate(
    uid: string,
    board: BoardDoc,
    input: SaveTemplateInput,
  ): Promise<string> {
    const form = saveTemplateInputSchema.parse(input);
    const items = form.includeItems
      ? (await getDocs(query(refs.items(board.id), where('state', '==', 'active')))).docs.map((d) =>
          d.data(),
        )
      : [];
    const content = templateFromBoard(board, items, { includeItems: form.includeItems });
    // Firestore documents are capped at 1 MiB; leave headroom for the metadata.
    if (JSON.stringify(content).length > 900_000) {
      throw new Error('This board is too large to save as a template. Try without its items.');
    }
    const created = plainRefs.newTemplate(board.workspaceId);
    await setDoc(created, {
      name: form.name,
      description: form.description,
      structure: content.structure,
      sampleItems: content.sampleItems,
      itemCount: content.sampleItems.length,
      createdBy: uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return created.id;
  },

  /** Rename or re-describe a saved template (its creator or a workspace owner/admin; rules). */
  async updateTemplate(
    workspaceId: string,
    templateId: string,
    details: TemplateDetailsInput,
  ): Promise<void> {
    const form = templateDetailsSchema.parse(details);
    await updateDoc(plainRefs.template(workspaceId, templateId), {
      name: form.name,
      description: form.description,
      updatedAt: serverTimestamp(),
    });
  },

  /** Delete a saved template (its creator or a workspace owner/admin; rules). */
  async deleteTemplate(workspaceId: string, templateId: string): Promise<void> {
    await deleteDoc(plainRefs.template(workspaceId, templateId));
  },

  /** Copy a board's structure (columns, groups, settings) - not its items - with the caller as owner. */
  async duplicateBoard(uid: string, source: BoardDoc, position: string): Promise<string> {
    const created = doc(collection(db, COLLECTIONS.boards));
    await setDoc(created, {
      workspaceId: source.workspaceId,
      folderId: source.folderId,
      name: duplicateBoardName(source.name),
      description: source.description,
      kind: source.kind,
      access: { [uid]: 'owner' },
      accessUids: [uid],
      position,
      icon: null,
      columns: withoutServerColumnFields(source.columns),
      subitemColumns: [],
      groups: source.groups,
      itemTerminology: source.itemTerminology,
      derivedColumnIds: [],
      serverManagedColumnIds: [],
      requiredColumnIds: [],
      state: 'active',
      deletedAt: null,
      createdAt: serverTimestamp(),
      createdBy: uid,
      updatedAt: serverTimestamp(),
    });
    return created.id;
  },

  async updateBoard(boardId: string, patch: BoardPatch): Promise<void> {
    await updateDoc(doc(db, COLLECTIONS.boards, boardId), {
      ...patch,
      updatedAt: serverTimestamp(),
      updatedBy: requireUid(),
    });
  },

  /** Archive / soft-delete / restore. Only board owners may do this (rules). */
  async setBoardState(boardId: string, state: EntityState): Promise<void> {
    await updateDoc(doc(db, COLLECTIONS.boards, boardId), {
      state,
      deletedAt: state === 'deleted' ? serverTimestamp() : null,
      updatedAt: serverTimestamp(),
      updatedBy: requireUid(),
    });
  },

  /** Lock or unlock a column on the board. Only board owners may do this (rules). */
  async toggleColumnLock(boardId: string, columnId: string, locked: boolean): Promise<void> {
    await updateDoc(doc(db, COLLECTIONS.boards, boardId), {
      columnLocks: locked ? arrayUnion(columnId) : arrayRemove(columnId),
      updatedAt: serverTimestamp(),
      updatedBy: requireUid(),
    });
  },

  /** Archive / soft-delete / restore an item. Editors may do this (rules). */
  async setItemState(
    boardId: string,
    itemId: string,
    state: EntityState,
    uid: string,
  ): Promise<void> {
    await updateDoc(doc(db, COLLECTIONS.boards, boardId, COLLECTIONS.items, itemId), {
      state,
      deletedAt: state === 'deleted' ? serverTimestamp() : null,
      updatedBy: uid,
      updatedAt: serverTimestamp(),
    });
  },

  /** Permanently delete an item from Firestore. Editors may do this (rules). */
  async deleteItemPermanently(boardId: string, itemId: string): Promise<void> {
    await deleteDoc(doc(db, COLLECTIONS.boards, boardId, COLLECTIONS.items, itemId));
  },

  // ---- Favourites and recents (self only) ----

  async addFavorite(uid: string, board: BoardDoc, position: string): Promise<void> {
    await setDoc(doc(db, COLLECTIONS.users, uid, COLLECTIONS.favorites, board.id), {
      boardId: board.id,
      workspaceId: board.workspaceId,
      addedAt: serverTimestamp(),
      position,
    });
  },

  async removeFavorite(uid: string, boardId: string): Promise<void> {
    await deleteDoc(doc(db, COLLECTIONS.users, uid, COLLECTIONS.favorites, boardId));
  },

  /** Reorder a favourite: writes `position` only (rules allow nothing else on an update). */
  async moveFavorite(uid: string, boardId: string, position: string): Promise<void> {
    await updateDoc(doc(db, COLLECTIONS.users, uid, COLLECTIONS.favorites, boardId), { position });
  },

  /** Record a visit; one document per board, so re-visits just refresh `visitedAt`. */
  async touchRecent(uid: string, board: Pick<BoardDoc, 'id' | 'workspaceId'>): Promise<void> {
    await setDoc(doc(db, COLLECTIONS.users, uid, COLLECTIONS.recents, board.id), {
      boardId: board.id,
      workspaceId: board.workspaceId,
      visitedAt: serverTimestamp(),
    });
  },
};
