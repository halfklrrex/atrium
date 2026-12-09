import { z } from 'zod';
import { timestampSchema, uidSchema, type WriteDoc } from './common';
import { isSafeUid } from './identity';
import { inviteEmailSchema } from './membership';

/**
 * FRIENDS-1 (docs/specs/FRIENDS-1-befriend-people.md): befriend people to invite them to boards more
 * easily. Shared by the callables, the rules tests and the web so none can drift.
 *
 * The one rule behind the layout: nothing a SENDER can read may depend on whether the email they
 * typed belongs to an account. So:
 * - `users/{fromUid}/sentFriendRequests/{sha256(email)}`: the sender's outbox. One row for EVERY valid
 *   email they asked (account or not, declined or not). Their Sent list reads only this.
 * - `friendRequestJobs/{id}`: server-only work queue; a trigger looks the email up and delivers.
 * - `friendRequests/{fromUid}_{toUid}`: the delivered request. Readable ONLY by the recipient; the
 *   sender can't read it, and a decline never changes it.
 * - `users/{toUid}/friendRequestStates/{requestId}`: the recipient's own "declined" marker.
 * - `friendRequestCooldowns/{requestId}`: server-only: decline cooldown and last-notified time.
 * - `users/{uid}/friends/{friendUid}`: one doc per friend on each side, written only by Functions.
 */

export const SEND_FRIEND_REQUEST_CALLABLE = 'sendFriendRequest';
export const RESPOND_FRIEND_REQUEST_CALLABLE = 'respondFriendRequest';
export const CANCEL_FRIEND_REQUEST_CALLABLE = 'cancelFriendRequest';
export const REMOVE_FRIEND_CALLABLE = 'removeFriend';

const DAY_MS = 24 * 60 * 60 * 1000;

export const FRIEND_LIMITS = {
  /** Most friends one person can have. */
  maxFriends: 100,
  /** Most rows in the sender's outbox that are still pending (not expired); unknown emails count too. */
  maxOutgoingPending: 20,
  /** Notify the recipient of requests from the same person at most this often (survives cancel and resend). */
  notifyIntervalMs: 14 * DAY_MS,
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
  /** The caller already has 20 requests waiting in their outbox. */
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

/** The id of an outbox row: sha256 hex of the normalized (trimmed, lower-cased) email. */
export const outboxKeySchema = z.string().regex(/^[0-9a-f]{64}$/, 'Not a valid request key.');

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
 * `friendRequests/{id}`. Written only by Functions; ONLY the recipient reads it.
 * `expiresAt` is the TTL field: when pending, 14 days after `createdAt` (also after a decline, which the
 * sender must not be able to see); when accepted, a day after the answer.
 */
export const friendRequestSchema = z.object({
  fromUid: uidSchema,
  toUid: uidSchema,
  fromName: z.string().max(200),
  fromPhotoURL: z.string().max(2048).nullable(),
  /** sha256 hex of the email the sender typed: server use only (cancel finds the request by it). */
  outboxKey: outboxKeySchema,
  status: friendRequestStatusSchema,
  createdAt: timestampSchema,
  expiresAt: timestampSchema,
});
export type FriendRequest = z.infer<typeof friendRequestSchema>;
export type FriendRequestWrite = WriteDoc<FriendRequest>;

/**
 * `users/{fromUid}/sentFriendRequests/{outboxKey}`: the sender's own record of a request they sent.
 * One row for every valid email they asked, so it says nothing about who has an account. Written only
 * by Functions; the sender reads it. `expiresAt` is the TTL field (14 days after it was sent).
 */
export const sentFriendRequestSchema = z.object({
  toEmail: z.string().max(320),
  status: z.literal('pending'),
  createdAt: timestampSchema,
  expiresAt: timestampSchema,
});
export type SentFriendRequest = z.infer<typeof sentFriendRequestSchema>;
export type SentFriendRequestWrite = WriteDoc<SentFriendRequest>;

/** `friendRequestJobs/{id}`: server-only. One per request to deliver; the trigger deletes it. */
export const friendRequestJobSchema = z.object({
  fromUid: uidSchema,
  email: z.string().max(320),
  createdAt: timestampSchema,
  /** Safety TTL: a job that was never processed goes away. */
  expiresAt: timestampSchema,
});
export type FriendRequestJob = z.infer<typeof friendRequestJobSchema>;
export type FriendRequestJobWrite = WriteDoc<FriendRequestJob>;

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
 * `friendRequestCooldowns/{requestId}`: server-only, never readable by a client. `cooldownUntil`: after
 * a decline, the sender's new requests are not delivered until then. `lastNotifiedAt`: the recipient
 * is notified at most once per pair per 14 days, even after cancel and resend. `expiresAt` (TTL) is
 * whichever of those ends last.
 */
export const friendRequestCooldownSchema = z.object({
  fromUid: uidSchema,
  toUid: uidSchema,
  cooldownUntil: timestampSchema.nullable(),
  lastNotifiedAt: timestampSchema.nullable(),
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

/** `cancelFriendRequest({ key })`: the key is the id of the outbox row (sha256 of the email). */
export const cancelFriendRequestRequestSchema = z.object({ key: outboxKeySchema }).strict();
export type CancelFriendRequestRequest = z.input<typeof cancelFriendRequestRequestSchema>;

export const removeFriendRequestSchema = z.object({ friendUid: friendUidSchema }).strict();
export type RemoveFriendRequest = z.input<typeof removeFriendRequestSchema>;

/** Cancel and remove are silent and idempotent: the answer is always this. */
export const friendOkResultSchema = z.object({ ok: z.literal(true) }).strict();
export type FriendOkResult = z.infer<typeof friendOkResultSchema>;
