import { createHash } from 'node:crypto';

/**
 * The id of a row in the sender's outbox (`users/{uid}/sentFriendRequests/{key}`): sha256 hex of the
 * normalized (trimmed, lower-cased) email. The same email always gives the same row, so asking twice
 * refreshes it and cancel can find it again.
 */
export function friendOutboxKey(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}
