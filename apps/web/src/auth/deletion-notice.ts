/**
 * One-shot notice for the login page after the app signed a person out because their account is
 * being deleted (GDPR-2 G2). Same pattern as `blocked-notice.ts`: the flag lives in `sessionStorage`
 * so it survives the redirect to /login but not the tab, and every access is guarded.
 */
const KEY = 'atrium.accountDeletionNotice';

export const ACCOUNT_DELETION_NOTICE = 'Your account is being deleted. This finishes within a day.';

export function setDeletionNotice(): void {
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // The notice is a courtesy; signing out matters more.
  }
}

/** Reads the flag without clearing it (safe to call twice, e.g. in StrictMode). */
export function hasDeletionNotice(): boolean {
  try {
    return sessionStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function clearDeletionNotice(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}
