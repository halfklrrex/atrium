import {
  calendarFeedKindSchema,
  INBOX_ADMIN_LABEL,
  PERSONAL_DATA_EXPORT_FORMAT,
  PERSONAL_DATA_EXPORT_LIMITS,
  PERSONAL_DATA_EXPORT_VERSION,
  accountStatusSchema,
  apiTokenScopeSchema,
  effectivePhotoUrl,
  friendRequestStatusSchema,
  identityOverrideOf,
  inboxCategorySchema,
  inboxKindSchema,
  inboxStatusSchema,
  mcpScopeSchema,
  personalDataExportSchema,
  themePreferenceSchema,
  normalizeEmail,
  workspaceRoleSchema,
  type AccountStatus,
  type PersonalDataExport,
} from '@atrium/shared';
import { HttpsError } from 'firebase-functions/v2/https';

/**
 * Personal data export (GDPR-2 G1, docs/specs/GDPR-2-export-and-deletion.md). Pure logic over a narrow
 * `ExportStore` that returns RAW documents, so the whitelisting of fields happens here and is unit
 * tested: a store that hands over a push token, a token hash or another member's email still cannot
 * get it into the file. `admin-data-export.ts` adapts the Admin SDK to the store.
 *
 * Never in the output: push token values or their document ids, API token secrets or hashes, MCP token
 * data, webhook signing secrets, outgoing URLs beyond the host, incoming hook URLs or hashes, another
 * member's email or personal data, any admin identity in Inbox messages.
 */

/** Most rows read per list section (a family-scale cap; the 8 MB rule still applies on top). */
export const EXPORT_SECTION_CAP = 1000;
/** Most Inbox threads read (each has at most 200 messages). */
export const EXPORT_INBOX_THREAD_CAP = 500;

const ABOUT =
  'Your account, settings and messages in Atrium. Board content (items, updates, files) is exported per board with Export to CSV or Excel.';

/** A stored document with its id; `data` holds Firestore values (Timestamps or Dates for times). */
export interface RawDoc {
  id: string;
  data: Record<string, unknown>;
}
/** A document that lives under a workspace or a board, with that parent's id. */
export interface RawChildDoc extends RawDoc {
  parentId: string;
}

export interface AuthRecord {
  providers: string[];
  createdAt: string | null;
  lastSignInAt: string | null;
}

export type ExportClaim = { claimed: true } | { claimed: false; retryAfterMs: number };

/** What the export reads. Every method is read-only except `claimExport`. */
export interface ExportStore {
  /** The rate limit: in ONE transaction on `users/{uid}`, refuse when too recent, else record `nowMs`. */
  claimExport(uid: string, nowMs: number, minIntervalMs: number): Promise<ExportClaim>;
  getUser(uid: string): Promise<Record<string, unknown> | null>;
  getAuthRecord(uid: string): Promise<AuthRecord | null>;
  /** Workspaces whose `memberIds` contain the uid. */
  listWorkspacesOf(uid: string, limit: number): Promise<RawDoc[]>;
  /** The caller's own member doc in each workspace (null when missing); never anybody else's. */
  getOwnMemberDocs(
    workspaceIds: string[],
    uid: string,
  ): Promise<Array<{ workspaceId: string; data: Record<string, unknown> | null }>>;
  /** Teams (any workspace) whose `memberUids` contain the uid; `parentId` is the workspace id. */
  listTeamsOf(uid: string, limit: number): Promise<RawChildDoc[]>;
  /** Workspace names by id (missing ids are absent). */
  getWorkspaceNames(workspaceIds: string[]): Promise<Record<string, string>>;
  listFavorites(uid: string, limit: number): Promise<RawDoc[]>;
  listRecents(uid: string, limit: number): Promise<RawDoc[]>;
  /** Newest first. */
  listNotifications(uid: string, limit: number): Promise<RawDoc[]>;
  /** The adapter reads everything except the token field; this logic never outputs it either way. */
  listPushDevices(uid: string, limit: number): Promise<RawDoc[]>;
  /** Pending invites to a normalized email; `parentId` is the workspace id. */
  listPendingInvitesFor(email: string, limit: number): Promise<RawChildDoc[]>;
  listInboxThreads(uid: string, limit: number): Promise<RawDoc[]>;
  /** Messages of one thread ordered by `seq`. */
  listInboxMessages(threadId: string, limit: number): Promise<RawDoc[]>;
  listApiTokens(uid: string, limit: number): Promise<RawDoc[]>;
  listMcpGrants(uid: string, limit: number): Promise<RawDoc[]>;
  /** Webhooks created by the uid on any board; `parentId` is the board id. */
  listWebhooksBy(uid: string, limit: number): Promise<RawChildDoc[]>;
  listIncomingHooksBy(uid: string, limit: number): Promise<RawChildDoc[]>;
  /** Workspace id of each board (missing boards are absent). */
  getBoardWorkspaceIds(boardIds: string[]): Promise<Record<string, string>>;
  listDocsCreatedBy(uid: string, limit: number): Promise<RawDoc[]>;
  /** The caller's own `users/{uid}/calendarFeeds` (CAL-1); the adapter never selects the secret fields. */
  listCalendarFeeds(uid: string, limit: number): Promise<RawDoc[]>;
  /** Board names by id (missing boards are absent). */
  getBoardNames(boardIds: string[]): Promise<Record<string, string>>;
  /** The caller's own `users/{uid}/friends` (FRIENDS-1). */
  listFriends(uid: string, limit: number): Promise<RawDoc[]>;
  /**
   * Requests sent TO the caller (`friendRequests` with `toUid` the caller). Never requests the caller
   * sent: those exist only for real accounts, so listing them would say who has an account.
   */
  listFriendRequests(uid: string, limit: number): Promise<RawDoc[]>;
  /** The caller's own outbox (`users/{uid}/sentFriendRequests`): one row per email they asked. */
  listSentFriendRequests(uid: string, limit: number): Promise<RawDoc[]>;
  /** Ids of the requests the caller declined (`users/{uid}/friendRequestStates`). */
  listDeclinedRequestIds(uid: string, limit: number): Promise<string[]>;
}

export interface ExportCaller {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  /** From the verified token; the fallback when the user doc has no status. */
  accountStatus: AccountStatus;
}

// -- small helpers -------------------------------------------------------------------------------

const MAX_BYTES = PERSONAL_DATA_EXPORT_LIMITS.maxBytes;

/** Milliseconds of a Firestore Timestamp, a Date, a number or null. */
function toMillis(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'object' && value !== null) {
    const v = value as { toMillis?: unknown; toDate?: unknown };
    if (typeof v.toMillis === 'function') return (v.toMillis as () => number)();
    if (typeof v.toDate === 'function') return (v.toDate as () => Date)().getTime();
  }
  return null;
}

/** An ISO 8601 string, or null when the value is not a time. */
export function isoOf(value: unknown): string | null {
  const ms = toMillis(value);
  return ms === null || Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** The same value with every Timestamp or Date replaced by an ISO string (plain data only). */
function deepIso(value: unknown): unknown {
  if (value instanceof Date) return isoOf(value);
  if (typeof value === 'object' && value !== null) {
    if (typeof (value as { toDate?: unknown }).toDate === 'function') return isoOf(value);
    if (Array.isArray(value)) return value.map(deepIso);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepIso(v)]));
  }
  return value;
}

/** A string clamped to `max`, or null when the value is not a string. */
function text(value: unknown, max: number): string | null {
  return typeof value === 'string' ? value.slice(0, max) : null;
}
const textOr = (value: unknown, max: number, fallback = ''): string => text(value, max) ?? fallback;

function parsed<T>(schema: { safeParse(v: unknown): { success: boolean; data?: T } }, v: unknown) {
  const r = schema.safeParse(v);
  return r.success ? (r.data as T) : null;
}

function scopesOf<T extends string>(
  value: unknown,
  schema: { safeParse(v: unknown): { success: boolean; data?: T } },
): T[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((s) => {
    const p = parsed<T>(schema, s);
    return p === null ? [] : [p];
  });
}

const sortByTime = <T>(rows: T[], key: (row: T) => string | null): T[] =>
  [...rows].sort((a, b) => (key(a) ?? '').localeCompare(key(b) ?? ''));

function hostOf(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    return new URL(url).hostname.slice(0, 253) || null;
  } catch {
    return null;
  }
}

// -- the rate limit ------------------------------------------------------------------------------

/** The decision both store implementations make inside their transaction. */
export function decideExportClaim(
  lastExportMs: number | null,
  nowMs: number,
  minIntervalMs: number = PERSONAL_DATA_EXPORT_LIMITS.minIntervalMs,
): ExportClaim {
  if (lastExportMs !== null && nowMs - lastExportMs < minIntervalMs) {
    // A last export in the future (clock skew) still waits the full interval at most.
    const wait = Math.min(minIntervalMs, minIntervalMs - (nowMs - lastExportMs));
    return { claimed: false, retryAfterMs: Math.max(1, wait) };
  }
  return { claimed: true };
}

// -- the export ----------------------------------------------------------------------------------

/**
 * Claims the rate-limit slot, then builds and validates the file. Throws `resource-exhausted` with
 * reason `export-too-soon` (and `retryAfter` seconds) or `export-too-large`.
 */
export async function exportMyData(
  store: ExportStore,
  caller: ExportCaller,
  nowMs: number,
): Promise<PersonalDataExport> {
  const claim = await store.claimExport(
    caller.uid,
    nowMs,
    PERSONAL_DATA_EXPORT_LIMITS.minIntervalMs,
  );
  if (!claim.claimed) {
    const retryAfter = Math.max(1, Math.ceil(claim.retryAfterMs / 1000));
    throw new HttpsError(
      'resource-exhausted',
      `You can download your data once every 5 minutes. Try again in ${retryAfter} seconds.`,
      { reason: 'export-too-soon', retryAfter },
    );
  }
  return buildExport(store, caller, nowMs);
}

/** Builds the file without the rate limit (exported for the tests of the sections). */
export async function buildExport(
  store: ExportStore,
  caller: ExportCaller,
  nowMs: number,
): Promise<PersonalDataExport> {
  const { uid } = caller;
  const cap = EXPORT_SECTION_CAP;
  const maxNotifications = PERSONAL_DATA_EXPORT_LIMITS.maxNotifications;

  const [
    user,
    auth,
    workspaces,
    teams,
    favorites,
    recents,
    notifications,
    pushDevices,
    invites,
    threads,
    apiTokens,
    grants,
    webhooks,
    incomingHooks,
    docs,
    calendarFeeds,
    friends,
    friendRequests,
    sentFriendRequests,
    declinedRequestIds,
  ] = await Promise.all([
    store.getUser(uid),
    store.getAuthRecord(uid),
    store.listWorkspacesOf(uid, cap),
    store.listTeamsOf(uid, cap),
    store.listFavorites(uid, cap),
    store.listRecents(uid, cap),
    store.listNotifications(uid, maxNotifications + 1),
    store.listPushDevices(uid, cap),
    caller.email && caller.emailVerified
      ? store.listPendingInvitesFor(normalizeEmail(caller.email), cap)
      : Promise.resolve([] as RawChildDoc[]),
    store.listInboxThreads(uid, EXPORT_INBOX_THREAD_CAP),
    store.listApiTokens(uid, cap),
    store.listMcpGrants(uid, cap),
    store.listWebhooksBy(uid, cap),
    store.listIncomingHooksBy(uid, cap),
    store.listDocsCreatedBy(uid, cap),
    store.listCalendarFeeds(uid, cap),
    store.listFriends(uid, cap),
    store.listFriendRequests(uid, cap),
    store.listSentFriendRequests(uid, cap),
    store.listDeclinedRequestIds(uid, cap),
  ]);

  const memberDocs = await store.getOwnMemberDocs(
    workspaces.map((w) => w.id),
    uid,
  );
  const memberByWs = new Map(memberDocs.map((m) => [m.workspaceId, m.data]));

  const wsIdsForNames = [
    ...new Set([
      ...teams.map((t) => t.parentId),
      ...docs.map((d) => textOr(d.data.workspaceId, 128)).filter(Boolean),
      ...calendarFeeds.map((f) => textOr(f.data.workspaceId, 128)).filter(Boolean),
    ]),
  ];
  const boardIds = [...new Set([...webhooks, ...incomingHooks].map((h) => h.parentId))];
  const feedBoardIds = [
    ...new Set(calendarFeeds.map((f) => textOr(f.data.boardId, 128)).filter(Boolean)),
  ];
  const [extraNames, boardWorkspace, boardNames] = await Promise.all([
    store.getWorkspaceNames(wsIdsForNames),
    store.getBoardWorkspaceIds(boardIds),
    store.getBoardNames(feedBoardIds),
  ]);
  const wsNames: Record<string, string> = { ...extraNames };
  for (const w of workspaces) wsNames[w.id] = textOr(w.data.name, 80);

  const userData = user ?? {};
  const override = identityOverrideOf(userData);
  const changeTimes = (
    Array.isArray(userData.identityChangeTimesMs) ? userData.identityChangeTimesMs : []
  )
    .filter((t): t is number => typeof t === 'number' && Number.isInteger(t) && t >= 0)
    .slice(0, 100);

  const account = {
    uid,
    googleName: text(userData.displayName, 200),
    // The name the person set in Settings (PROFILE-1); null means the Google name is shown.
    displayNameOverride: text(userData.displayNameOverride, 200),
    photoVersion: override.photoVersion,
    effectivePhotoURL: effectivePhotoUrl(uid, override, text(userData.photoURL, 2048)),
    identityChangeTimesMs: changeTimes,
    email: text(userData.email, 320) ?? caller.email,
    photoURL: text(userData.photoURL, 2048),
    timezone: text(userData.timezone, 64),
    locale: text(userData.locale, 32),
    theme: parsed(themePreferenceSchema, userData.theme),
    notificationPrefs:
      typeof userData.notificationPrefs === 'object' && userData.notificationPrefs !== null
        ? (deepIso(userData.notificationPrefs) as Record<string, unknown>)
        : {},
    accountStatus: parsed(accountStatusSchema, userData.accountStatus) ?? caller.accountStatus,
    createdAt: isoOf(userData.createdAt),
    lastWorkspaceId: text(userData.lastWorkspaceId, 128) || null,
  };

  const signIn = {
    providers: (auth?.providers ?? []).map((p) => p.slice(0, 100)),
    createdAt: auth?.createdAt ?? null,
    lastSignInAt: auth?.lastSignInAt ?? null,
  };

  const rawProfile = userData.profile as Record<string, unknown> | undefined;
  const birthday = rawProfile?.birthday as { month?: unknown; day?: unknown } | undefined;
  const profile =
    rawProfile && typeof rawProfile === 'object'
      ? {
          title: text(rawProfile.title, 80),
          about: text(rawProfile.about, 500),
          location: text(rawProfile.location, 80),
          birthday:
            birthday && typeof birthday.month === 'number' && typeof birthday.day === 'number'
              ? { month: birthday.month, day: birthday.day }
              : null,
          showLocalTime: rawProfile.showLocalTime === true,
        }
      : null;

  const memberships = workspaces.flatMap((w) => {
    const roles = w.data.roles as Record<string, unknown> | undefined;
    const member = memberByWs.get(w.id) ?? null;
    const role = parsed(workspaceRoleSchema, roles?.[uid] ?? member?.role);
    if (!role) return [];
    return [
      {
        workspaceId: w.id,
        workspaceName: textOr(w.data.name, 80),
        role,
        joinedAt: isoOf(member?.joinedAt),
        // The caller's own member doc only: what the other members see about them.
        profileShownToMembers: {
          displayName: text(member?.displayName, 200),
          photoURL: text(member?.photoURL, 2048),
          email: text(member?.email, 320),
        },
      },
    ];
  });

  const teamRows = teams.map((t) => ({
    workspaceId: t.parentId,
    workspaceName: wsNames[t.parentId] ?? '',
    teamId: t.id,
    teamName: textOr(t.data.name, 60),
  }));

  const favoriteRows = sortByTime(
    favorites.map((f) => ({
      boardId: f.id,
      workspaceId: textOr(f.data.workspaceId, 128),
      addedAt: isoOf(f.data.addedAt),
    })),
    (f) => f.addedAt,
  );
  const recentRows = sortByTime(
    recents.map((r) => ({
      boardId: r.id,
      workspaceId: textOr(r.data.workspaceId, 128),
      visitedAt: isoOf(r.data.visitedAt),
    })),
    (r) => r.visitedAt,
  ).reverse();

  const pushDeviceRows = pushDevices.flatMap((d) => {
    const platform = d.data.platform;
    if (platform !== 'ios' && platform !== 'android' && platform !== 'desktop') return [];
    // Only these four fields. Never `token`, and never the document id (a hash of the token).
    return [
      {
        platform,
        userAgent: textOr(d.data.userAgent, 200),
        createdAt: isoOf(d.data.createdAt),
        lastSeenAt: isoOf(d.data.lastSeenAt),
      },
    ];
  });

  const inviteRows = invites.flatMap((i) => {
    const expiresMs = toMillis(i.data.expiresAt);
    const role = parsed(workspaceRoleSchema, i.data.role);
    if (i.data.status !== 'pending' || !role) return [];
    if (expiresMs !== null && expiresMs <= nowMs) return [];
    // No inviter name, uid or email, and no invited email: the person already knows their own.
    return [
      {
        workspaceName: textOr(i.data.workspaceName, 80),
        role,
        createdAt: isoOf(i.data.createdAt),
        expiresAt: isoOf(i.data.expiresAt),
      },
    ];
  });

  const inbox = await Promise.all(
    threads
      .filter((t) => t.data.senderUid === uid)
      .map(async (t) => {
        const messages = await store.listInboxMessages(t.id, 500);
        return {
          kind: parsed(inboxKindSchema, t.data.kind),
          category: parsed(inboxCategorySchema, t.data.category),
          subject: textOr(t.data.subject, 300),
          status: parsed(inboxStatusSchema, t.data.status),
          createdAt: isoOf(t.data.createdAt),
          messages: messages.map((m) => ({
            // The label alone: an admin's name, photo or uid is never read from the document.
            from: m.data.authorRole === 'admin' ? INBOX_ADMIN_LABEL : 'you',
            text: textOr(m.data.text, 5000),
            createdAt: isoOf(m.data.createdAt),
          })),
        };
      }),
  );
  const inboxRows = inbox.flatMap((t) =>
    t.kind && t.status ? [{ ...t, kind: t.kind, status: t.status }] : [],
  );

  const apiTokenRows = apiTokens.map((t) => ({
    name: textOr(t.data.name, 100),
    prefix: textOr(t.data.prefix, 16),
    scopes: scopesOf(t.data.scopes, apiTokenScopeSchema),
    createdAt: isoOf(t.data.createdAt),
    lastUsedAt: isoOf(t.data.lastUsedAt),
    expiresAt: isoOf(t.data.expiresAt),
    revokedAt: isoOf(t.data.revokedAt),
  }));

  const connectedApps = grants.map((g) => ({
    appName: textOr(g.data.clientName, 100),
    scopes: scopesOf(g.data.scopes, mcpScopeSchema),
    createdAt: isoOf(g.data.createdAt),
    lastUsedAt: isoOf(g.data.lastUsedAt),
    revokedAt: isoOf(g.data.revokedAt),
  }));

  const webhookRows = webhooks.map((h) => ({
    workspaceId: boardWorkspace[h.parentId] ?? '',
    boardId: h.parentId,
    name: textOr(h.data.name, 100),
    events: Array.isArray(h.data.events)
      ? h.data.events.filter((e): e is string => typeof e === 'string').map((e) => e.slice(0, 100))
      : [],
    urlHost: hostOf(h.data.url),
    enabled: h.data.enabled === true,
    createdAt: isoOf(h.data.createdAt),
  }));

  const incomingHookRows = incomingHooks.map((h) => ({
    workspaceId: boardWorkspace[h.parentId] ?? '',
    boardId: h.parentId,
    name: textOr(h.data.name, 100),
    enabled: h.data.enabled === true,
    createdAt: isoOf(h.data.createdAt),
    lastUsedAt: isoOf(h.data.lastUsedAt),
  }));

  const docRows = docs.map((d) => {
    const workspaceId = textOr(d.data.workspaceId, 128);
    return {
      docId: d.id,
      workspaceId,
      workspaceName: wsNames[workspaceId] ?? '',
      title: textOr(d.data.name, 200),
      createdAt: isoOf(d.data.createdAt),
    };
  });

  // Calendar feeds: only the listed fields. The secret's prefix, hash and URL are never read here.
  const calendarFeedRows = calendarFeeds.flatMap((f) => {
    const kind = parsed(calendarFeedKindSchema, f.data.kind);
    if (!kind) return [];
    const boardId = textOr(f.data.boardId, 128) || null;
    const workspaceId = textOr(f.data.workspaceId, 128) || null;
    return [
      {
        name: textOr(f.data.name, 100),
        kind,
        boardId,
        boardName: boardId ? (boardNames[boardId] ?? null) : null,
        workspaceId,
        workspaceName: workspaceId ? (wsNames[workspaceId] ?? null) : null,
        columnIds: Array.isArray(f.data.columnIds)
          ? f.data.columnIds
              .filter((c): c is string => typeof c === 'string')
              .map((c) => c.slice(0, 128))
          : null,
        includeDone: f.data.includeDone === true,
        createdAt: isoOf(f.data.createdAt),
        lastFetchedAt: isoOf(f.data.lastFetchedAt),
        pausedAt: isoOf(f.data.pausedAt),
      },
    ];
  });

  // Friends: the name shown and the date only (never the friend's email or picture).
  const friendRows = friends.map((f) => ({
    displayName: textOr(f.data.displayName, 200),
    since: isoOf(f.data.since),
  }));

  // Friend requests. Received ones carry the sender's name as the person saw it and read declined
  // when the person declined them. Sent ones come from the person's own outbox, which has one row
  // for every email they asked, so the file says nothing about who has an account; it names nobody
  // (the email the person typed is theirs, but the file stays minimal) and every row reads pending.
  const declinedIds = new Set(declinedRequestIds);
  const receivedRows = friendRequests.flatMap((r) => {
    const status = parsed(friendRequestStatusSchema, r.data.status);
    if (!status) return [];
    return [
      {
        direction: 'received' as const,
        status: declinedIds.has(r.id) ? ('declined' as const) : status,
        fromName: textOr(r.data.fromName, 200),
        createdAt: isoOf(r.data.createdAt),
        expiresAt: isoOf(r.data.expiresAt),
      },
    ];
  });
  const sentRows = sentFriendRequests.map((r) => ({
    direction: 'sent' as const,
    status: 'pending' as const,
    fromName: null,
    createdAt: isoOf(r.data.createdAt),
    expiresAt: isoOf(r.data.expiresAt),
  }));
  const friendRequestRows = [...sentRows, ...receivedRows];

  // Notifications: newest first, every stored field, times as ISO strings.
  const allNotifications = notifications.map((n) => deepIso(n.data) as Record<string, unknown>);
  let items = allNotifications.slice(0, maxNotifications);
  let truncated = allNotifications.length > maxNotifications;

  const base = {
    format: PERSONAL_DATA_EXPORT_FORMAT,
    version: PERSONAL_DATA_EXPORT_VERSION,
    exportedAt: new Date(nowMs).toISOString(),
    about: ABOUT,
    account,
    signIn,
    profile,
    memberships,
    teams: teamRows,
    favorites: favoriteRows,
    recents: recentRows,
    notifications: { items: [] as Array<Record<string, unknown>>, truncated },
    pushDevices: pushDeviceRows,
    invitationsWaitingForYou: inviteRows,
    inbox: inboxRows,
    apiTokens: apiTokenRows,
    connectedApps,
    webhooks: webhookRows,
    incomingHooks: incomingHookRows,
    docs: docRows,
    calendarFeeds: calendarFeedRows,
    friends: friendRows,
    friendRequests: friendRequestRows,
  };

  // The 8 MB rule: keep the newest notifications that fit; drop the oldest first.
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');
  // Measured with `truncated: true` (one byte longer than `false`), so the final file always fits.
  const baseBytes = bytes({ ...base, notifications: { items: [], truncated: true } });
  if (baseBytes > MAX_BYTES) throw tooLarge();
  let used = baseBytes;
  let keep = 0;
  for (const item of items) {
    const next = used + bytes(item) + (keep > 0 ? 1 : 0);
    if (next > MAX_BYTES) break;
    used = next;
    keep += 1;
  }
  if (keep < items.length) {
    items = items.slice(0, keep);
    truncated = true;
  }

  const result = personalDataExportSchema.parse({ ...base, notifications: { items, truncated } });
  if (bytes(result) > MAX_BYTES) throw tooLarge();
  return result;
}

function tooLarge(): HttpsError {
  return new HttpsError(
    'resource-exhausted',
    'Your data is too large to download in one file. Please contact the site admins.',
    { reason: 'export-too-large' },
  );
}
