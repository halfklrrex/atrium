import {
  NOTIFICATION_LIMITS,
  columnsForItem,
  isImportedPost,
  resolveBoardRole,
  type BoardAccessInput,
  type Notification,
  type NotificationKind,
  type NotificationPrefs,
  type WorkspaceRole,
} from '@atrium/shared';

/**
 * The bell inbox (P4). Cloud Functions write `users/{uid}/notifications/{id}` for three events:
 * someone is added to a People column, someone replies to your update, someone @mentions you.
 * Clients never create them (Firestore rules). The pure logic below takes an injected store so it
 * can be unit-tested; `admin-notifications.ts` adapts the Admin SDK to it.
 *
 * - One doc per recipient per event, with the deterministic id `${kind}-${eventId}-${uid}`, written
 *   with `create`: a retried trigger finds the doc already there and leaves it (and its `readAt`)
 *   alone.
 * - Recipients are filtered here, on the server: never the actor, only users who can read the board,
 *   only kinds the user has not switched off. A forged mention of a non-member notifies nobody.
 */

/** What a notification doc carries when it is created; the adapter adds `createdAt` and `readAt`. */
export type NewNotification = Omit<Notification, 'createdAt' | 'readAt'>;

/** The slice of a board document the notifications need. */
export interface NotificationBoard extends BoardAccessInput {
  name: string;
  workspaceId: string;
  columns: ReadonlyArray<{ id: string; type: string }>;
}

export interface ActorProfile {
  name: string;
  photoURL: string | null;
}

/** The slice of `workspaces/{ws}/teams/{id}` the assigned notifications need (TEAMS PR 3). */
export interface WorkspaceTeam {
  id: string;
  name: string;
  memberUids: readonly string[];
}

/** Narrow data-access interface. Every method is a read except `createNotification`. */
export interface NotificationStore {
  /** `null` when the board no longer exists. */
  getBoard(boardId: string): Promise<NotificationBoard | null>;
  /** The workspace's `roles` map (uid to role); empty when the workspace is gone. */
  getWorkspaceRoles(workspaceId: string): Promise<Record<string, WorkspaceRole>>;
  /** `users/{uid}.notificationPrefs`, `undefined` when unset (all kinds on). */
  getPrefs(uid: string): Promise<Partial<NotificationPrefs> | undefined>;
  /** The workspace member's display name and photo, `null` when there is no member document. */
  getMemberProfile(workspaceId: string, uid: string): Promise<ActorProfile | null>;
  /** The item's name, `null` when the item is gone. */
  getItemName(boardId: string, itemId: string): Promise<string | null>;
  /** The author of an update, `null` when the update is gone. */
  getUpdateAuthorId(boardId: string, itemId: string, updateId: string): Promise<string | null>;
  /** The workspace's teams (id, name, members); empty when it has none. One read per call. */
  getWorkspaceTeams(workspaceId: string): Promise<WorkspaceTeam[]>;
  /** Creates the doc. Resolves `false` (no error) when it already exists, `true` when created. */
  createNotification(uid: string, id: string, data: NewNotification): Promise<boolean>;
}

/**
 * Overwrite-style write for the Inbox kinds (ADMIN-4): one doc per thread per person, `set` with a
 * fresh `createdAt` and `readAt: null`, so a long exchange keeps one card that moves to the top and
 * turns unread again. Every other kind keeps the create-only `createNotification`.
 */
export interface NotificationUpsertStore {
  upsertNotification(uid: string, id: string, data: NewNotification): Promise<void>;
}

export const notificationId = (kind: NotificationKind, eventId: string, uid: string): string =>
  `${kind}-${eventId}-${uid}`;

/** The first characters of an update or reply, whitespace trimmed. */
export const makeSnippet = (content: string): string =>
  content.trim().slice(0, NOTIFICATION_LIMITS.snippet);

/** A mention beats a reply beats an assignment when one person qualifies for several. */
const KIND_PRIORITY: Record<NotificationKind, number> = {
  mention: 4,
  reply: 3,
  assigned: 2,
  button: 1,
  automation: 1,
  automation_disabled: 1,
  account_request: 0,
  account_approved: 0,
  inbox_new: 0,
  inbox_reply: 0,
  webhook_disabled: 0,
  friend_request: 0,
};

/** The prefs switch behind a kind: `automation_disabled` follows the `automation` switch. */
const prefKeyOf = (kind: NotificationKind): keyof NotificationPrefs | null => {
  // The account kinds have no switch (the prefs map is strict and its rules are a hot spot); they
  // are written by the account code, not by `deliverNotifications`. The Inbox kinds (ADMIN-4) too.
  if (
    kind === 'account_request' ||
    kind === 'account_approved' ||
    kind === 'inbox_new' ||
    kind === 'inbox_reply' ||
    kind === 'webhook_disabled' ||
    kind === 'friend_request'
  ) {
    return null;
  }
  return kind === 'automation_disabled' ? 'automation' : kind;
};

export interface NotificationCandidate {
  uid: string;
  kind: NotificationKind;
  /** Assigned only: the People column the person was added to. */
  columnId?: string;
  /** Assigned through a team (TEAMS PR 3): the team's id and name for the card ("via Kids"). */
  viaTeamId?: string;
  viaTeamName?: string;
}

export interface DeliveryEvent {
  /** The trigger's `event.id`; part of every notification id. */
  eventId: string;
  boardId: string;
  itemId: string;
  actorId: string;
  /** Used when the actor has no workspace member document (the update's own author fields). */
  actorFallback?: Partial<ActorProfile>;
  /** Skips the item read when the trigger already has the item. */
  itemName?: string;
  /** Skips the board read when the trigger already loaded it. */
  board?: NotificationBoard;
  updateId?: string | null;
  replyId?: string | null;
  snippet?: string;
  /** Button clicks: the label shown on the card. */
  buttonLabel?: string;
  /** Automation kinds: the recipe name shown on the card. */
  recipeName?: string;
  /**
   * Lets the actor receive their own notification. An automation's notification names its creator
   * as the actor, and the creator is also the one it notifies.
   */
  includeActor?: boolean;
  candidates: ReadonlyArray<NotificationCandidate>;
}

const clip = (value: string, max: number): string => value.slice(0, max);

/**
 * Filters the candidates and creates one notification per remaining recipient. Returns the number
 * of docs created (already-existing ones from a retry don't count). Reads the board, workspace,
 * item and actor once per event, and each recipient's prefs once.
 */
export async function deliverNotifications(
  store: NotificationStore,
  event: DeliveryEvent,
): Promise<number> {
  // One notification per person: the strongest kind wins; the actor never notifies themselves.
  const byUid = new Map<string, NotificationCandidate>();
  for (const candidate of event.candidates) {
    if (candidate.uid === event.actorId && !event.includeActor) continue;
    const current = byUid.get(candidate.uid);
    if (!current || KIND_PRIORITY[candidate.kind] > KIND_PRIORITY[current.kind]) {
      byUid.set(candidate.uid, candidate);
    }
  }
  if (byUid.size === 0) return 0;

  const board = event.board ?? (await store.getBoard(event.boardId));
  if (!board) return 0;
  const roles = await store.getWorkspaceRoles(board.workspaceId);

  const recipients: NotificationCandidate[] = [];
  for (const candidate of byUid.values()) {
    if (resolveBoardRole(board, candidate.uid, roles[candidate.uid]) === null) continue;
    const prefs = await store.getPrefs(candidate.uid);
    const prefKey = prefKeyOf(candidate.kind);
    if (prefKey && prefs?.[prefKey] === false) continue;
    recipients.push(candidate);
  }
  if (recipients.length === 0) return 0;

  const itemName = event.itemName ?? (await store.getItemName(event.boardId, event.itemId)) ?? '';
  const member = await store.getMemberProfile(board.workspaceId, event.actorId);
  const actorName = member?.name || event.actorFallback?.name || 'Someone';
  const actorPhotoURL = member ? member.photoURL : (event.actorFallback?.photoURL ?? null);

  let created = 0;
  for (const recipient of recipients) {
    const doc: NewNotification = {
      kind: recipient.kind,
      actorId: event.actorId,
      actorName: clip(actorName, 200),
      actorPhotoURL,
      workspaceId: board.workspaceId,
      boardId: event.boardId,
      boardName: clip(board.name, 200),
      itemId: event.itemId,
      itemName: clip(itemName, 500),
      updateId: event.updateId ?? null,
      replyId: event.replyId ?? null,
      columnId: recipient.columnId ?? null,
      snippet: event.snippet ?? '',
      ...(recipient.viaTeamId
        ? {
            viaTeamId: recipient.viaTeamId,
            viaTeamName: clip(recipient.viaTeamName ?? '', NOTIFICATION_LIMITS.teamName),
          }
        : {}),
      ...(event.buttonLabel !== undefined ? { buttonLabel: clip(event.buttonLabel, 50) } : {}),
      ...(event.recipeName !== undefined ? { recipeName: clip(event.recipeName, 80) } : {}),
    };
    const id = notificationId(recipient.kind, event.eventId, recipient.uid);
    if (await store.createNotification(recipient.uid, id, doc)) created += 1;
  }
  return created;
}

// -- Button clicks -------------------------------------------------------------------------------

export interface ButtonClickDelivery {
  /** The click's activity entry id: the event id, so a retried call overwrites nothing. */
  activityId: string;
  boardId: string;
  itemId: string;
  actorId: string;
  columnId: string;
  buttonLabel: string;
  itemName: string;
  targets: ReadonlyArray<{ uid: string; message: string }>;
}

/**
 * Delivers `notify`-action targets: one notification of `kind` per person. People are grouped by
 * message because a delivery carries one snippet. `event` holds the fields that differ per caller
 * (`eventId`, `actorId`, `buttonLabel` or `recipeName`, `includeActor`, ...). Returns how many
 * were created.
 */
async function deliverNotifyTargets(
  store: NotificationStore,
  event: Omit<DeliveryEvent, 'candidates' | 'snippet'>,
  targets: ReadonlyArray<{ uid: string; message: string }>,
  candidate: (uid: string) => NotificationCandidate,
): Promise<number> {
  const byMessage = new Map<string, string[]>();
  for (const { uid, message } of targets) {
    byMessage.set(message, [...(byMessage.get(message) ?? []), uid]);
  }
  let created = 0;
  for (const [message, uids] of byMessage) {
    created += await deliverNotifications(store, {
      ...event,
      snippet: makeSnippet(message),
      candidates: uids.map(candidate),
    });
  }
  return created;
}

/**
 * `clickButton`, after the transaction committed: one `button` notification per person the
 * `notify` actions named (board readers only, prefs respected, never the clicker). People are
 * grouped by message because a delivery carries one snippet. Returns how many were created.
 */
export async function deliverButtonNotifications(
  store: NotificationStore,
  click: ButtonClickDelivery,
): Promise<number> {
  return await deliverNotifyTargets(
    store,
    {
      eventId: click.activityId,
      boardId: click.boardId,
      itemId: click.itemId,
      actorId: click.actorId,
      itemName: click.itemName,
      buttonLabel: click.buttonLabel,
    },
    click.targets,
    (uid) => ({ uid, kind: 'button', columnId: click.columnId }),
  );
}

// -- Automations ---------------------------------------------------------------------------------

export interface AutomationDelivery {
  /** `${automationId}-${activityEventId}`: part of every notification id, so a retry overwrites nothing. */
  eventId: string;
  boardId: string;
  itemId: string;
  /** The recipe's creator (`runAs`): named as the actor and, for a disabled notice, the recipient. */
  creatorUid: string;
  recipeName: string;
  itemName: string;
  targets: ReadonlyArray<{ uid: string; message: string }>;
}

/**
 * An automation run, after its transaction committed: one `automation` notification per person the
 * `notify` actions named (board readers only, prefs respected). The creator is the actor and is not
 * skipped as such. Returns how many were created.
 */
export async function deliverAutomationNotifications(
  store: NotificationStore,
  run: AutomationDelivery,
): Promise<number> {
  return await deliverNotifyTargets(
    store,
    {
      eventId: run.eventId,
      boardId: run.boardId,
      itemId: run.itemId,
      actorId: run.creatorUid,
      includeActor: true,
      itemName: run.itemName,
      recipeName: run.recipeName,
    },
    run.targets,
    (uid) => ({ uid, kind: 'automation' }),
  );
}

/** The circuit breaker switched a recipe off: one `automation_disabled` notice to its creator. */
export async function deliverAutomationDisabled(
  store: NotificationStore,
  notice: Omit<AutomationDelivery, 'targets'> & { reason: string },
): Promise<number> {
  return await deliverNotifications(store, {
    eventId: notice.eventId,
    boardId: notice.boardId,
    itemId: notice.itemId,
    actorId: notice.creatorUid,
    includeActor: true,
    itemName: notice.itemName,
    recipeName: notice.recipeName,
    snippet: makeSnippet(notice.reason),
    candidates: [{ uid: notice.creatorUid, kind: 'automation_disabled' }],
  });
}

// -- Assigned ---------------------------------------------------------------------------------

/** True when the two `values` maps differ (a cheap check so unrelated item edits cost no reads). */
export function valuesChanged(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): boolean {
  return JSON.stringify(before ?? {}) !== JSON.stringify(after ?? {});
}

function personIds(value: unknown): string[] {
  const list = (value as { personsAndTeams?: unknown } | null | undefined)?.personsAndTeams;
  if (!Array.isArray(list)) return [];
  const ids: string[] = [];
  for (const entry of list as Array<{ id?: unknown; kind?: unknown }>) {
    if (entry && entry.kind === 'person' && typeof entry.id === 'string') ids.push(entry.id);
  }
  return ids;
}

/**
 * People added to a People column by this write: ids in `after` that were not in `before`, for each
 * column of type `people` (a subitem uses `columnsForItem`: the board's columns). On create `before` is
 * empty. A person added to several columns appears once, with the first column.
 */
export function addedPeople(
  board: Pick<NotificationBoard, 'columns'>,
  isSubitem: boolean,
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): NotificationCandidate[] {
  const columns = columnsForItem(board, { parentItemId: isSubitem ? 'sub' : null });
  const added = new Map<string, NotificationCandidate>();
  for (const column of columns) {
    if (column.type !== 'people') continue;
    const previous = new Set(personIds(before?.[column.id]));
    for (const uid of personIds(after?.[column.id])) {
      if (!previous.has(uid) && !added.has(uid)) {
        added.set(uid, { uid, kind: 'assigned', columnId: column.id });
      }
    }
  }
  return [...added.values()];
}

function teamIds(value: unknown): string[] {
  const list = (value as { personsAndTeams?: unknown } | null | undefined)?.personsAndTeams;
  if (!Array.isArray(list)) return [];
  const ids: string[] = [];
  for (const entry of list as Array<{ id?: unknown; kind?: unknown }>) {
    if (entry && entry.kind === 'team' && typeof entry.id === 'string') ids.push(entry.id);
  }
  return ids;
}

/**
 * Teams added to a People column by this write (same rule as `addedPeople`): a team appears once,
 * with the first column it was added to.
 */
export function addedTeams(
  board: Pick<NotificationBoard, 'columns'>,
  isSubitem: boolean,
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): Array<{ teamId: string; columnId: string }> {
  const columns = columnsForItem(board, { parentItemId: isSubitem ? 'sub' : null });
  const added = new Map<string, { teamId: string; columnId: string }>();
  for (const column of columns) {
    if (column.type !== 'people') continue;
    const previous = new Set(teamIds(before?.[column.id]));
    for (const teamId of teamIds(after?.[column.id])) {
      if (!previous.has(teamId) && !added.has(teamId)) {
        added.set(teamId, { teamId, columnId: column.id });
      }
    }
  }
  return [...added.values()];
}

/**
 * Turns the added teams into one `assigned` candidate per member (TEAMS PR 3): never the actor,
 * a person who was also added directly keeps the direct entry, and the whole write stops at
 * `NOTIFICATION_LIMITS.teamFanOut` people. A team that no longer exists adds nobody.
 */
export function teamMemberCandidates(
  added: ReadonlyArray<{ teamId: string; columnId: string }>,
  teams: ReadonlyArray<WorkspaceTeam>,
  direct: ReadonlyArray<NotificationCandidate>,
  actorId: string,
): NotificationCandidate[] {
  const byId = new Map(teams.map((team) => [team.id, team]));
  const taken = new Set(direct.map((candidate) => candidate.uid));
  const out: NotificationCandidate[] = [];
  for (const { teamId, columnId } of added) {
    const team = byId.get(teamId);
    if (!team) continue;
    for (const uid of team.memberUids) {
      if (uid === actorId || taken.has(uid)) continue;
      if (direct.length + out.length >= NOTIFICATION_LIMITS.teamFanOut) return out;
      taken.add(uid);
      out.push({ uid, kind: 'assigned', columnId, viaTeamId: team.id, viaTeamName: team.name });
    }
  }
  return out;
}

export interface ItemWriteChange {
  eventId: string;
  boardId: string;
  itemId: string;
  /** `undefined` on create. */
  before?: { values?: Record<string, unknown> };
  after: {
    name?: string;
    state?: string;
    parentItemId?: string | null;
    values?: Record<string, unknown>;
    updatedBy?: string;
    createdBy?: string;
  };
}

/** `onItemPeopleAssigned`: notifies the people newly added to a People column. */
export async function notifyPeopleAssigned(
  store: NotificationStore,
  change: ItemWriteChange,
): Promise<number> {
  const { before, after } = change;
  if (after.state === 'deleted') return 0;
  if (!valuesChanged(before?.values, after.values)) return 0;
  const actorId =
    (before ? after.updatedBy : after.createdBy) ?? after.updatedBy ?? after.createdBy;
  if (!actorId) return 0;

  const board = await store.getBoard(change.boardId);
  if (!board) return 0;
  const isSubitem = after.parentItemId != null;
  const direct = addedPeople(board, isSubitem, before?.values, after.values);
  // The workspace's teams are read only when a team was added by this write.
  const addedTeamEntries = addedTeams(board, isSubitem, before?.values, after.values);
  const viaTeams =
    addedTeamEntries.length > 0 && board.workspaceId
      ? teamMemberCandidates(
          addedTeamEntries,
          await store.getWorkspaceTeams(board.workspaceId),
          direct,
          actorId,
        )
      : [];
  const candidates = [...direct, ...viaTeams];
  if (candidates.length === 0) return 0;

  return await deliverNotifications(store, {
    eventId: change.eventId,
    boardId: change.boardId,
    itemId: change.itemId,
    actorId,
    board,
    ...(typeof after.name === 'string' ? { itemName: after.name } : {}),
    candidates,
  });
}

// -- Description mentions ----------------------------------------------------------------------

/**
 * The uids of the `mention` nodes in a ProseMirror JSON doc: unique, string `attrs.id` only, at
 * most `NOTIFICATION_LIMITS.mentions`. The server trusts the saved doc, never a client-sent list.
 */
export function mentionedUidsOf(doc: unknown): string[] {
  const found = new Set<string>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object' || found.size >= NOTIFICATION_LIMITS.mentions) return;
    const n = node as { type?: unknown; attrs?: { id?: unknown }; content?: unknown };
    if (n.type === 'mention' && typeof n.attrs?.id === 'string' && n.attrs.id) {
      found.add(n.attrs.id);
    }
    if (Array.isArray(n.content)) n.content.forEach(walk);
  };
  walk(doc);
  return [...found];
}

interface DescriptionLike {
  doc?: unknown;
  text?: unknown;
}

const descriptionOf = (value: unknown): DescriptionLike | undefined =>
  value && typeof value === 'object' ? (value as DescriptionLike) : undefined;

export interface DescriptionWriteChange {
  eventId: string;
  boardId: string;
  itemId: string;
  before?: { description?: unknown };
  after: { name?: string; state?: string; description?: unknown; updatedBy?: string };
}

/**
 * `onItemPeopleAssigned`: members whose mention chip is new in the saved description get a
 * `mention` (no update or reply attached). Reads nothing unless the description changed, and the
 * board only when there is a new uid.
 */
export async function notifyDescriptionMentions(
  store: NotificationStore,
  change: DescriptionWriteChange,
): Promise<number> {
  const { before, after } = change;
  if (after.state === 'deleted') return 0;
  if (JSON.stringify(before?.description ?? null) === JSON.stringify(after.description ?? null)) {
    return 0;
  }
  const previous = new Set(mentionedUidsOf(descriptionOf(before?.description)?.doc));
  const added = mentionedUidsOf(descriptionOf(after.description)?.doc).filter(
    (uid) => !previous.has(uid),
  );
  if (added.length === 0) return 0;
  const actorId = after.updatedBy;
  if (!actorId) return 0;
  const text = descriptionOf(after.description)?.text;
  return await deliverNotifications(store, {
    eventId: change.eventId,
    boardId: change.boardId,
    itemId: change.itemId,
    actorId,
    ...(typeof after.name === 'string' ? { itemName: after.name } : {}),
    updateId: null,
    replyId: null,
    snippet: makeSnippet(typeof text === 'string' ? text : ''),
    candidates: added.map((uid) => ({ uid, kind: 'mention' as const })),
  });
}

// -- Doc mentions (P7 PR 6) -----------------------------------------------------------------------

/** The slice of `docs/{docId}` the mention notifications need. */
export interface NotificationDocMeta extends BoardAccessInput {
  name: string;
  workspaceId: string;
  state?: string;
}

/** The notification store plus the one read a doc body write needs. */
export interface DocNotificationStore extends NotificationStore {
  /** `null` when the doc no longer exists. */
  getDoc(docId: string): Promise<NotificationDocMeta | null>;
}

export interface DocBodyWriteChange {
  eventId: string;
  docId: string;
  before?: { doc?: unknown };
  after: { doc?: unknown; text?: unknown; updatedBy?: string };
}

/**
 * `onDocBodyWritten`: people whose mention chip is new in the saved body get one `mention` that
 * opens the doc. Only people who can read the doc are notified, never the actor, and the `mention`
 * preference applies. Reads nothing unless a new uid appeared. `boardId` and `itemId` hold the doc
 * id so the card and the push link to `/docs/<id>`.
 */
export async function notifyDocMentions(
  store: DocNotificationStore,
  change: DocBodyWriteChange,
): Promise<number> {
  const { before, after } = change;
  const actorId = after.updatedBy;
  if (!actorId) return 0;
  const previous = new Set(mentionedUidsOf(before?.doc));
  const added = mentionedUidsOf(after.doc).filter((uid) => uid !== actorId && !previous.has(uid));
  if (added.length === 0) return 0;

  const doc = await store.getDoc(change.docId);
  if (!doc || doc.state === 'deleted') return 0;
  const roles = await store.getWorkspaceRoles(doc.workspaceId);
  const recipients: string[] = [];
  for (const uid of added.slice(0, NOTIFICATION_LIMITS.mentions)) {
    if (resolveBoardRole(doc, uid, roles[uid]) === null) continue;
    const prefs = await store.getPrefs(uid);
    if (prefs?.mention === false) continue;
    recipients.push(uid);
  }
  if (recipients.length === 0) return 0;

  const member = await store.getMemberProfile(doc.workspaceId, actorId);
  const text = typeof after.text === 'string' ? after.text : '';
  let created = 0;
  for (const uid of recipients) {
    const data: NewNotification = {
      kind: 'mention',
      actorId,
      actorName: clip(member?.name || 'Someone', 200),
      actorPhotoURL: member ? member.photoURL : null,
      workspaceId: doc.workspaceId,
      boardId: change.docId,
      boardName: '',
      itemId: change.docId,
      itemName: '',
      updateId: null,
      replyId: null,
      columnId: null,
      docId: change.docId,
      docName: clip(doc.name, 80),
      snippet: makeSnippet(text),
    };
    if (await store.createNotification(uid, notificationId('mention', change.eventId, uid), data)) {
      created += 1;
    }
  }
  return created;
}

// -- Updates and replies -------------------------------------------------------------------------

export interface PostedContent {
  authorId?: string;
  authorName?: string;
  authorPhotoUrl?: string | null;
  content?: string;
  /** The rich-text doc (ProseMirror JSON); `content` is its plain-text mirror. */
  contentDoc?: unknown;
  mentions?: unknown;
  /** Set on posts an admin import wrote (`importedFromSchema`); those notify nobody. */
  importedFrom?: unknown;
}

const mentionIds = (mentions: unknown): string[] =>
  Array.isArray(mentions) ? mentions.filter((m): m is string => typeof m === 'string') : [];

/**
 * The ids a post mentions: from its `contentDoc` when it has one (the server trusts the saved doc,
 * never the client-sent array), otherwise the `mentions` array.
 */
const postMentionIds = (post: PostedContent): string[] =>
  post.contentDoc != null
    ? mentionedUidsOf(post.contentDoc)
    : mentionIds(post.mentions).slice(0, NOTIFICATION_LIMITS.mentions);

const actorFallbackOf = (post: PostedContent): Partial<ActorProfile> => ({
  ...(post.authorName ? { name: post.authorName } : {}),
  ...(post.authorPhotoUrl !== undefined ? { photoURL: post.authorPhotoUrl } : {}),
});

/** `onUpdateCreated`: each mentioned id gets a `mention`. */
export async function notifyUpdateMentions(
  store: NotificationStore,
  event: {
    eventId: string;
    boardId: string;
    itemId: string;
    updateId: string;
    update: PostedContent;
  },
): Promise<number> {
  const { update } = event;
  const mentions = postMentionIds(update);
  if (!update.authorId || mentions.length === 0) return 0;
  return await deliverNotifications(store, {
    eventId: event.eventId,
    boardId: event.boardId,
    itemId: event.itemId,
    actorId: update.authorId,
    actorFallback: actorFallbackOf(update),
    updateId: event.updateId,
    snippet: makeSnippet(update.content ?? ''),
    candidates: mentions.map((uid) => ({ uid, kind: 'mention' as const })),
  });
}

/**
 * `onReplyCreated`: the parent update's author gets a `reply`, each mentioned id a `mention`. Someone
 * who qualifies for both gets the single `mention`.
 */
export async function notifyReply(
  store: NotificationStore,
  event: {
    eventId: string;
    boardId: string;
    itemId: string;
    updateId: string;
    replyId: string;
    reply: PostedContent;
  },
): Promise<number> {
  const { reply } = event;
  // A reply an admin import wrote notifies nobody (not even the parent post's author).
  if (isImportedPost(reply)) return 0;
  if (!reply.authorId) return 0;
  const parentAuthorId = await store.getUpdateAuthorId(event.boardId, event.itemId, event.updateId);
  const candidates: NotificationCandidate[] = postMentionIds(reply).map((uid) => ({
    uid,
    kind: 'mention' as const,
  }));
  if (parentAuthorId) candidates.push({ uid: parentAuthorId, kind: 'reply' });
  return await deliverNotifications(store, {
    eventId: event.eventId,
    boardId: event.boardId,
    itemId: event.itemId,
    actorId: reply.authorId,
    actorFallback: actorFallbackOf(reply),
    updateId: event.updateId,
    replyId: event.replyId,
    snippet: makeSnippet(reply.content ?? ''),
    candidates,
  });
}

// -- Retention -----------------------------------------------------------------------------------

/** Most docs deleted per batch; Firestore allows 500 writes per batch. */
export const PURGE_BATCH_SIZE = 400;
/** Safety cap on batches per run (the sweep runs daily, so any rest waits for tomorrow). */
const PURGE_MAX_BATCHES = 100;

export interface NotificationPurgeStore {
  /** Up to `limit` notification doc paths whose `createdAt` is before `cutoff`. */
  listExpired(cutoff: Date, limit: number): Promise<string[]>;
  deletePaths(paths: string[]): Promise<void>;
}

export const retentionCutoff = (nowMs: number): Date =>
  new Date(nowMs - NOTIFICATION_LIMITS.retentionDays * 24 * 60 * 60 * 1000);

/** `purgeOldNotifications`: deletes notifications older than the retention window. */
export async function purgeExpiredNotifications(
  store: NotificationPurgeStore,
  nowMs: number,
): Promise<number> {
  const cutoff = retentionCutoff(nowMs);
  let deleted = 0;
  for (let batch = 0; batch < PURGE_MAX_BATCHES; batch += 1) {
    const paths = await store.listExpired(cutoff, PURGE_BATCH_SIZE);
    if (paths.length === 0) break;
    await store.deletePaths(paths);
    deleted += paths.length;
    if (paths.length < PURGE_BATCH_SIZE) break;
  }
  return deleted;
}
