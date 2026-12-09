import { z } from 'zod';
import { accountStatusSchema } from './account';
import { apiTokenScopeSchema } from './api-tokens';
import { calendarFeedKindSchema } from './calendar-feeds';
import { mcpScopeSchema } from './mcp';
import { idSchema, uidSchema } from './schemas/common';
import { inboxCategorySchema, inboxKindSchema, inboxStatusSchema } from './schemas/inbox';
import { birthdaySchema } from './schemas/profile';
import { themePreferenceSchema, workspaceRoleSchema } from './roles';

/**
 * Personal data export (GDPR-2 G1, docs/specs/GDPR-2-export-and-deletion.md): the callable name, the
 * shape of the file and the failure reasons, shared so client and server cannot drift.
 */

/** Name of the callable that builds the export. */
export const EXPORT_MY_DATA_CALLABLE = 'exportMyData';
/** Name of the callable that deletes the caller's account (actions `plan` and `start`). */
export const DELETE_ACCOUNT_CALLABLE = 'deleteAccount';
/** Name of the callable that deletes a workspace the caller owns. */
export const DELETE_WORKSPACE_CALLABLE = 'deleteWorkspace';

/** Value of `format` in the file. */
export const PERSONAL_DATA_EXPORT_FORMAT = 'atrium-personal-data';
/** Bump when the file's shape changes in a way a reader would notice. */
export const PERSONAL_DATA_EXPORT_VERSION = 1;

/**
 * What every deleted person is called where their name was copied into other people's data
 * (updates, replies, activity, notifications, invites). The photo copy becomes `null`.
 */
export const DELETED_USER_NAME = 'Deleted user';

/** Limits of the export and the rules around it. */
export const PERSONAL_DATA_EXPORT_LIMITS = {
  /** Minimum time between two exports of the same person. */
  minIntervalMs: 5 * 60 * 1000,
  /** Newest notifications kept in the file. */
  maxNotifications: 2000,
  /** The serialized file never exceeds this many bytes. */
  maxBytes: 8 * 1024 * 1024,
} as const;

/** Reasons in `HttpsError.details.reason` of the three privacy callables, so the web shows exact messages. */
export const PRIVACY_ERROR_REASONS = [
  /** Export: the last one was less than five minutes ago (`retryAfter` seconds in the details). */
  'export-too-soon',
  /** Export: still over 8 MB after dropping notifications. */
  'export-too-large',
  /** Deletion: the typed confirmation does not match. */
  'confirm-mismatch',
  /** Account deletion: the sign-in is older than ten minutes. */
  'recent-sign-in',
  /** Account deletion: the person's workspaces or members changed since the plan was made. */
  'plan-changed',
  /** Account deletion: the caller is the only site admin. */
  'last-site-admin',
  /** Deletion: the caller is not the owner of the workspace. */
  'not-owner',
  /** `bootstrapUser`: a deletion of this account is running. */
  'account-deleting',
] as const;
export type PrivacyErrorReason = (typeof PRIVACY_ERROR_REASONS)[number];
export const privacyErrorReasonSchema = z.enum(PRIVACY_ERROR_REASONS);

/** Request of `exportMyData`: no input. */
export const exportMyDataRequestSchema = z.object({}).strict();
export type ExportMyDataRequest = z.infer<typeof exportMyDataRequestSchema>;

/** An ISO 8601 timestamp, or null when the source has none. */
const isoSchema = z.string().max(40);
const optionalIsoSchema = isoSchema.nullable();

const exportAccountSchema = z
  .object({
    uid: uidSchema,
    googleName: z.string().max(200).nullable(),
    displayNameOverride: z.string().max(200).nullable(),
    /** Version of the picture set in Atrium; null means the Google picture is used (PROFILE-1). */
    photoVersion: z.number().int().nonnegative().nullable(),
    /** The picture people see: the Atrium picture when one is set, otherwise the Google one. */
    effectivePhotoURL: z.string().max(2048).nullable(),
    /** Times (ms since 1970) of the name or picture changes in the last hour, used to limit changes. */
    identityChangeTimesMs: z.array(z.number().int().nonnegative()).max(100),
    email: z.string().max(320).nullable(),
    photoURL: z.string().max(2048).nullable(),
    timezone: z.string().max(64).nullable(),
    locale: z.string().max(32).nullable(),
    theme: themePreferenceSchema.nullable(),
    notificationPrefs: z.record(z.string(), z.unknown()),
    accountStatus: accountStatusSchema,
    createdAt: optionalIsoSchema,
    lastWorkspaceId: idSchema.nullable(),
  })
  .strict();

const exportSignInSchema = z
  .object({
    providers: z.array(z.string().max(100)),
    createdAt: optionalIsoSchema,
    lastSignInAt: optionalIsoSchema,
  })
  .strict();

const exportProfileSchema = z
  .object({
    title: z.string().max(80).nullable(),
    about: z.string().max(500).nullable(),
    location: z.string().max(80).nullable(),
    birthday: birthdaySchema.nullable(),
    showLocalTime: z.boolean(),
  })
  .strict();

const exportMembershipSchema = z
  .object({
    workspaceId: idSchema,
    workspaceName: z.string().max(80),
    role: workspaceRoleSchema,
    joinedAt: optionalIsoSchema,
    /** What the person's own member doc shows to the other members. */
    profileShownToMembers: z
      .object({
        displayName: z.string().max(200).nullable(),
        photoURL: z.string().max(2048).nullable(),
        email: z.string().max(320).nullable(),
      })
      .strict(),
  })
  .strict();

const exportTeamSchema = z
  .object({
    workspaceId: idSchema,
    workspaceName: z.string().max(80),
    teamId: idSchema,
    teamName: z.string().max(60),
  })
  .strict();

const exportBoardRefSchema = z
  .object({
    boardId: idSchema,
    workspaceId: idSchema,
  })
  .strict();

const exportApiTokenSchema = z
  .object({
    name: z.string().max(100),
    prefix: z.string().max(16),
    scopes: z.array(apiTokenScopeSchema),
    createdAt: optionalIsoSchema,
    lastUsedAt: optionalIsoSchema,
    expiresAt: optionalIsoSchema,
    revokedAt: optionalIsoSchema,
  })
  .strict();

const exportConnectedAppSchema = z
  .object({
    appName: z.string().max(100),
    scopes: z.array(mcpScopeSchema),
    createdAt: optionalIsoSchema,
    lastUsedAt: optionalIsoSchema,
    revokedAt: optionalIsoSchema,
  })
  .strict();

const exportWebhookSchema = z
  .object({
    workspaceId: idSchema,
    boardId: idSchema,
    name: z.string().max(100),
    events: z.array(z.string().max(100)),
    /** Host of the target URL only: never the full URL, a path or a secret. */
    urlHost: z.string().max(253).nullable(),
    enabled: z.boolean(),
    createdAt: optionalIsoSchema,
  })
  .strict();

const exportIncomingHookSchema = z
  .object({
    workspaceId: idSchema,
    boardId: idSchema,
    name: z.string().max(100),
    enabled: z.boolean(),
    createdAt: optionalIsoSchema,
    lastUsedAt: optionalIsoSchema,
  })
  .strict();

const exportDocSchema = z
  .object({
    docId: idSchema,
    workspaceId: idSchema,
    workspaceName: z.string().max(80),
    title: z.string().max(200),
    createdAt: optionalIsoSchema,
  })
  .strict();

/** A calendar feed (CAL-1): never the secret, its prefix, the hash or the URL. */
const exportCalendarFeedSchema = z
  .object({
    name: z.string().max(100),
    kind: calendarFeedKindSchema,
    boardId: idSchema.nullable(),
    boardName: z.string().max(200).nullable(),
    workspaceId: idSchema.nullable(),
    workspaceName: z.string().max(80).nullable(),
    columnIds: z.array(idSchema).max(200).nullable(),
    includeDone: z.boolean(),
    createdAt: optionalIsoSchema,
    lastFetchedAt: optionalIsoSchema,
    pausedAt: optionalIsoSchema,
  })
  .strict();

const exportPushDeviceSchema = z
  .object({
    platform: z.enum(['ios', 'android', 'desktop']),
    userAgent: z.string().max(200),
    createdAt: optionalIsoSchema,
    lastSeenAt: optionalIsoSchema,
  })
  .strict();

const exportInviteSchema = z
  .object({
    workspaceName: z.string().max(80),
    role: workspaceRoleSchema,
    createdAt: optionalIsoSchema,
    expiresAt: optionalIsoSchema,
  })
  .strict();

const exportInboxMessageSchema = z
  .object({
    /** `you` for the person's own messages, the site admin label otherwise: never an admin identity. */
    from: z.string().max(100),
    text: z.string().max(5000),
    createdAt: optionalIsoSchema,
  })
  .strict();

const exportInboxThreadSchema = z
  .object({
    kind: inboxKindSchema,
    category: inboxCategorySchema.nullable(),
    subject: z.string().max(300),
    status: inboxStatusSchema,
    createdAt: optionalIsoSchema,
    messages: z.array(exportInboxMessageSchema),
  })
  .strict();

/**
 * A friend (FRIENDS-1): the name shown and the date. Never the friend's email or picture, which are
 * about them and not about the person downloading.
 */
const exportFriendSchema = z
  .object({
    displayName: z.string().max(200),
    since: optionalIsoSchema,
  })
  .strict();

/**
 * A friend request the person sent or received (FRIENDS-1). A decline is stored only on the
 * recipient's side, so a request they sent is only ever `pending` or `accepted` and carries no
 * information about the recipient. A received one carries the sender's name as the person saw it and
 * reads `declined` when they declined it.
 */
const exportFriendRequestSchema = z
  .object({
    direction: z.enum(['sent', 'received']),
    status: z.enum(['pending', 'accepted', 'declined']),
    /** The sender's name, for a received request; null for a sent one. */
    fromName: z.string().max(200).nullable(),
    createdAt: optionalIsoSchema,
    expiresAt: optionalIsoSchema,
  })
  .strict();

/**
 * The file `exportMyData` returns (GDPR-2 G1). Only the caller's own data. Never present: push token
 * values or their ids, API token secrets or hashes, MCP token values, webhook secrets or signing
 * keys, incoming hook URLs, another member's email, an admin identity.
 */
export const personalDataExportSchema = z
  .object({
    format: z.literal(PERSONAL_DATA_EXPORT_FORMAT),
    version: z.literal(PERSONAL_DATA_EXPORT_VERSION),
    exportedAt: isoSchema,
    about: z.string().max(1000),
    account: exportAccountSchema,
    signIn: exportSignInSchema,
    profile: exportProfileSchema.nullable(),
    memberships: z.array(exportMembershipSchema),
    teams: z.array(exportTeamSchema),
    favorites: z.array(exportBoardRefSchema.extend({ addedAt: optionalIsoSchema }).strict()),
    recents: z.array(exportBoardRefSchema.extend({ visitedAt: optionalIsoSchema }).strict()),
    notifications: z
      .object({
        /** Every stored field of each notification, timestamps as ISO strings. */
        items: z.array(z.record(z.string(), z.unknown())),
        truncated: z.boolean(),
      })
      .strict(),
    pushDevices: z.array(exportPushDeviceSchema),
    invitationsWaitingForYou: z.array(exportInviteSchema),
    inbox: z.array(exportInboxThreadSchema),
    apiTokens: z.array(exportApiTokenSchema),
    connectedApps: z.array(exportConnectedAppSchema),
    webhooks: z.array(exportWebhookSchema),
    incomingHooks: z.array(exportIncomingHookSchema),
    docs: z.array(exportDocSchema),
    calendarFeeds: z.array(exportCalendarFeedSchema),
    friends: z.array(exportFriendSchema),
    friendRequests: z.array(exportFriendRequestSchema),
  })
  .strict();
export type PersonalDataExport = z.infer<typeof personalDataExportSchema>;
