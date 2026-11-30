import { describeWait } from '../../pages/settings/data-export';

/** What the dialogs do about a failed deletion call (GDPR-2 G2, "Callables as built"). */
export type DeletionFailure =
  | { kind: 'unavailable' }
  | { kind: 'recent-sign-in' }
  | { kind: 'plan-changed' }
  | { kind: 'last-site-admin' }
  | { kind: 'confirm-mismatch' }
  | { kind: 'account-deleting' }
  | { kind: 'account-not-approved' }
  | { kind: 'not-owner' }
  | { kind: 'not-found' }
  | { kind: 'too-many-requests'; retryAfter: number }
  | { kind: 'offline' }
  | { kind: 'other' };

interface ErrorShape {
  code?: unknown;
  message?: unknown;
  details?: { reason?: unknown; retryAfter?: unknown } | null;
}

/** The server's kill-switch answer (`HttpsError('unavailable', ...)`); a network failure has the same code. */
const KILL_SWITCH_MESSAGE = /not available yet/i;

export function classifyDeletionError(error: unknown): DeletionFailure {
  const e = (error ?? {}) as ErrorShape;
  const code = typeof e.code === 'string' ? e.code.replace(/^functions\//, '') : '';
  const reason = typeof e.details?.reason === 'string' ? e.details.reason : '';
  switch (reason) {
    case 'recent-sign-in':
    case 'plan-changed':
    case 'last-site-admin':
    case 'confirm-mismatch':
    case 'account-deleting':
    case 'account-not-approved':
    case 'not-owner':
      return { kind: reason };
    case 'too-many-requests':
      return {
        kind: 'too-many-requests',
        retryAfter: typeof e.details?.retryAfter === 'number' ? e.details.retryAfter : 2,
      };
    default:
      break;
  }
  if (code === 'unavailable') {
    return typeof e.message === 'string' && KILL_SWITCH_MESSAGE.test(e.message)
      ? { kind: 'unavailable' }
      : { kind: 'offline' };
  }
  if (code === 'deadline-exceeded') return { kind: 'offline' };
  if (code === 'not-found') return { kind: 'not-found' };
  return { kind: 'other' };
}

/** Exact text for a failure the person has to read (the dialogs handle reauth and plan changes themselves). */
export function describeDeletionFailure(
  failure: DeletionFailure,
  subject: 'account' | 'workspace',
): string {
  switch (failure.kind) {
    case 'unavailable':
      return subject === 'account'
        ? 'Deleting your account is not available yet. Nothing was changed. Try again later.'
        : 'Deleting a workspace is not available yet. Nothing was changed. Try again later.';
    case 'recent-sign-in':
      return 'Your last sign-in was too long ago. Sign in with Google again, then continue.';
    case 'plan-changed':
      return 'Something changed in your workspaces. Check your choices and continue.';
    case 'last-site-admin':
      return "You're the only site admin. Another account must be made a site admin before you can delete yours.";
    case 'confirm-mismatch':
      return subject === 'account'
        ? 'The confirmation does not match. Type DELETE in capital letters.'
        : 'The name does not match. Type the workspace name exactly.';
    case 'account-deleting':
      return 'This account is already being deleted.';
    case 'account-not-approved':
      return "Your account can't do this right now.";
    case 'not-owner':
      return 'Only the owner can delete a workspace.';
    case 'not-found':
      return 'That workspace was not found. It may already be deleted.';
    case 'too-many-requests':
      return `Too many tries. Wait ${describeWait(failure.retryAfter)} and try again.`;
    case 'offline':
      return 'You appear to be offline, or the request took too long. Try again in a moment.';
    default:
      return subject === 'account'
        ? 'Could not delete your account. Nothing was changed. Try again in a moment.'
        : 'Could not delete the workspace. Try again in a moment.';
  }
}
