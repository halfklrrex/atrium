import { z } from 'zod';
import { timestampSchema, uidSchema, type WriteDoc } from './common';
import { isSafeUid } from './identity';
import { inviteEmailSchema } from './membership';

/**
 * FRIENDS-1 (docs/specs/FRIENDS-1-befriend-people.md): befriend people to invite them to boards more
 * easily. Shared by the callables, the rules tests and (later) the web so none can drift.
 *
 * Data:
 * - `users/{uid}/friends/{friendUid}`: one doc per friend on each side, written only by Cloud Functions.
 * - `friendRequests/{fromUid}_{toUid}`: one doc per directed pair, written only by Cloud Functions.
 *   The sender reads it, so it NEVER changes when the recipient declines (a decline must not be
 *   learnable from data): it stays `pending` until it expires or is canceled.
 * - `users/{toUid}/friendRequestStates/{requestId}`: the recipient's own marker that they declined
 *   (readable only by them, written only by Functions).
 * - `friendRequestCooldowns/{requestId}`: server-only (no client access); starts the resend cooldown
 *   after a decline.
 */

export const SEND_FRIEND_REQUEST_CALLABLE = 'sendFriendRequest';
export const RESPOND_FRIEND_REQUEST_CALLABLE = 'respondFriendRequest';
export const CANCEL_FRIEND_REQUEST_CALLABLE = 'cancelFriendRequest';
export const REMOVE_FRIEND_CALLABLE = 'removeFriend';

const DAY_MS = 24 * 60 * 60 * 1000;

export const FRIEND_LIMITS = {
  /** Most friends one person can have. */
  maxFriends: 100,
  /** Most outgoing requests that are still pending (not expired). */
  maxOutgoingPending: 20,
  /** New requests per person per hour (every call counts, whatever the email is). */
  requestsPerHour: 10,
  /** A pending request expires after this long. */
  requestExpiryMs: 14 * DAY_MS,
  /** After a decline the same person cannot be asked again for this long (server-only record). */
  resendCooldownMs: 7 * DAY_MS,
  /** An accepted request document is kept this long (a cleanup aid; the friend docs are what counts). */
  acceptedKeepMs: DAY_MS,
} as const;

/** Reasons in `HttpsError.details.reason` that do not depend on which email was asked for. */
export const FRIEND_ERROR_REASONS = [
  /** The caller used up their new requests for the hour. */
  'friend-request-rate-limited',
  /** The caller already has 20 pending outgoing requests. */
  'friend-pending-limit',
  /** The caller already has 100 friends. */
  'friend-limit',
  /** The request was answered or canceled already. */
  'friend-request-closed',
  /** The request expired. */
  'friend-request-expired',
] as const;
export type FriendErrorReason = (typeof FRIEND_ERROR_REASONS)[number];

/** A stored request is only ever `pending` or `accepted`: a decline is recorded elsewhere. */
export const friendRequestStatusSchema = z.enum(['pending', 'accepted']);
export type FriendRequestStatus = z.infer<typeof friendRequestStatusSchema>;

/** `users/{uid}/friends/{friendUid}`: what a person sees about a friend. Written only by Functions. */
export const friendSchema = z.object({
  displayName: z.string().max(200),
  photoURL: z.string().max(2048).nullable(),
  email: z.string().max(320),
  since: timestampSchema,
});
export type Friend = z.infer<typeof friendSchema>;
export type FriendWrite = WriteDoc<Friend>;

/**
 * `friendRequests/{id}`. Written only by Functions; the sender and the recipient read it.
 * `expiresAt` is the TTL field: when pending, 14 days after `createdAt` (also after a decline, which the
 * sender must not be able to see); when accepted, a day after the answer.
 */
export const friendRequestSchema = z.object({
  fromUid: uidSchema,
  toUid: uidSchema,
  fromName: z.string().max(200),
  fromPhotoURL: z.string().max(2048).nullable(),
  /** The email the sender typed (they already know it); lets their Sent list say who it went to. */
  toEmail: z.string().max(320),
  status: friendRequestStatusSchema,
  createdAt: timestampSchema,
  expiresAt: timestampSchema,
});
export type FriendRequest = z.infer<typeof friendRequestSchema>;
export type FriendRequestWrite = WriteDoc<FriendRequest>;

/**
 * `users/{toUid}/friendRequestStates/{requestId}`: the recipient declined this request. Readable only
 * by the recipient; `expiresAt` (TTL) is the request's own expiry.
 */
export const friendRequestStateSchema = z.object({
  state: z.literal('declined'),
  expiresAt: timestampSchema,
});
export type FriendRequestState = z.infer<typeof friendRequestStateSchema>;
export type FriendRequestStateWrite = WriteDoc<FriendRequestState>;

/**
 * `friendRequestCooldowns/{requestId}`: server-only. After a decline, the sender cannot ask the
 * recipient again until `expiresAt` (TTL). Never readable by a client.
 */
export const friendRequestCooldownSchema = z.object({
  fromUid: uidSchema,
  toUid: uidSchema,
  expiresAt: timestampSchema,
});
export type FriendRequestCooldown = z.infer<typeof friendRequestCooldownSchema>;
export type FriendRequestCooldownWrite = WriteDoc<FriendRequestCooldown>;

/** The document id of the request from one person to another. */
export const friendRequestId = (fromUid: string, toUid: string): string => `${fromUid}_${toUid}`;

/** A uid that is safe as a document id (no `/`), so a crafted id cannot reach another path. */
export const friendUidSchema = uidSchema.refine(isSafeUid, 'Not a valid account id.');

/** A request id is `{fromUid}_{toUid}`: letters, digits, `_` and `-` only, so it is a safe document id. */
export const friendRequestIdSchema = z
  .string()
  .min(3)
  .max(257)
  .regex(/^[A-Za-z0-9_-]+$/, 'Not a valid request id.');

/** `sendFriendRequest({ email })`. */
export const sendFriendRequestRequestSchema = z.object({ email: inviteEmailSchema }).strict();
export type SendFriendRequestRequest = z.input<typeof sendFriendRequestRequestSchema>;

/**
 * The one answer of `sendFriendRequest`, whether or not the email belongs to an approved account, to
 * yourself or to an existing friend: nobody can use it to find out who has an account.
 */
export const sendFriendRequestResultSchema = z.object({ ok: z.literal(true) }).strict();
export type SendFriendRequestResult = z.infer<typeof sendFriendRequestResultSchema>;

export const respondFriendRequestRequestSchema = z
  .object({ requestId: friendRequestIdSchema, accept: z.boolean() })
  .strict();
export type RespondFriendRequestRequest = z.input<typeof respondFriendRequestRequestSchema>;

export const respondFriendRequestResultSchema = z
  .object({ status: z.enum(['accepted', 'declined']) })
  .strict();
export type RespondFriendRequestResult = z.infer<typeof respondFriendRequestResultSchema>;

export const cancelFriendRequestRequestSchema = z
  .object({ requestId: friendRequestIdSchema })
  .strict();
export type CancelFriendRequestRequest = z.input<typeof cancelFriendRequestRequestSchema>;

export const removeFriendRequestSchema = z.object({ friendUid: friendUidSchema }).strict();
export type RemoveFriendRequest = z.input<typeof removeFriendRequestSchema>;

/** Cancel and remove are silent and idempotent: the answer is always this. */
export const friendOkResultSchema = z.object({ ok: z.literal(true) }).strict();
export type FriendOkResult = z.infer<typeof friendOkResultSchema>;
