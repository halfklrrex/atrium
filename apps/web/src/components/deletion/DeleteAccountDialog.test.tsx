import type { DeleteAccountPlanResult } from '@atrium/shared';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hasDeletionNotice } from '../../auth/deletion-notice';
import { DeleteAccountDialog } from './DeleteAccountDialog';

const mocks = vi.hoisted(() => ({
  plan: vi.fn(),
  start: vi.fn(),
  signOut: vi.fn(),
  reauth: vi.fn(),
  getIdToken: vi.fn(),
}));

vi.mock('../../lib/callables', () => ({
  deletionCalls: { plan: mocks.plan, start: mocks.start },
}));
vi.mock('../../lib/firebase', () => ({
  auth: { currentUser: { uid: 'me', getIdToken: mocks.getIdToken } },
}));
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  reauthenticateWithPopup: mocks.reauth,
}));
vi.mock('../../auth/auth-context', () => ({ useAuth: () => ({ signOut: mocks.signOut }) }));

const member = (uid: string, name: string, role: 'admin' | 'member' = 'member') => ({
  uid,
  displayName: name,
  email: `${name.toLowerCase().replace(/ /g, '.')}@example.com`,
  role,
});

const FAMILY = {
  workspaceId: 'w-family',
  name: 'Family',
  icon: 'F',
  color: '#579bfc',
  boardCount: 6,
  otherMembers: [member('u-sam', 'Sam Rivera'), member('u-kim', 'Kim Lee', 'admin')],
};
const CLUB = {
  workspaceId: 'w-club',
  name: 'Book club',
  icon: 'B',
  color: '#579bfc',
  boardCount: 1,
  otherMembers: [member('u-pat', 'Pat Doe')],
};

const plan = (over: Partial<DeleteAccountPlanResult> = {}): DeleteAccountPlanResult => ({
  ownedShared: [FAMILY, CLUB],
  ownedSolo: [{ workspaceId: 'w-solo', name: 'Personal' }],
  memberOfCount: 2,
  isLastSiteAdmin: false,
  ...over,
});

const fail = (code: string, reason?: string, extra: Record<string, unknown> = {}, message = 'x') =>
  Object.assign(new Error(message), {
    code: `functions/${code}`,
    details: reason ? { reason, ...extra } : undefined,
  });

const user = userEvent.setup();
const onClose = vi.fn();

async function open(result: DeleteAccountPlanResult = plan(), steps = 3) {
  mocks.plan.mockResolvedValue(result);
  render(<DeleteAccountDialog onClose={onClose} />);
  await screen.findByText(`Step 1 of ${steps}`);
}
// Vibe's Loader has role="alert" too, so look for an alert that carries text.
const currentAlert = () => {
  const found = screen.getAllByRole('alert').find((e) => e.textContent);
  if (!found) throw new Error('No alert with text');
  return found;
};
const alertWithText = () => waitFor(currentAlert);
// Vibe buttons use aria-disabled, not the disabled attribute.
const isOff = (el: HTMLElement) => el.getAttribute('aria-disabled') === 'true';
const button = (name: string) => screen.getByRole('button', { name });
const card = (name: string) => screen.getByRole('listitem', { name });

async function chooseAll() {
  await user.click(within(card('Family')).getByRole('button', { name: 'Transfer to' }));
  await user.click(within(card('Book club')).getByRole('button', { name: 'Delete it' }));
}
async function toConfirm() {
  await user.click(button('Continue'));
  await chooseAll();
  await user.click(button('Continue'));
  await screen.findByLabelText('Type DELETE to confirm');
}
async function typeDelete() {
  await user.type(screen.getByLabelText('Type DELETE to confirm'), 'DELETE');
}

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.signOut.mockResolvedValue(undefined);
  mocks.getIdToken.mockResolvedValue('token');
  onClose.mockReset();
  sessionStorage.clear();
});

describe('DeleteAccountDialog step 1: warning', () => {
  it('explains what is deleted and what stays, with Continue and Cancel', async () => {
    await open();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/can't be undone/)).toBeInTheDocument();
    expect(within(dialog).getByText(/show as "Deleted user"/)).toBeInTheDocument();
    expect(within(dialog).getByText(/transferred or deleted/)).toBeInTheDocument();
    expect(isOff(button('Continue'))).toBe(false);
    await user.click(button('Cancel'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls plan once and start never while only reading', async () => {
    await open();
    expect(mocks.plan).toHaveBeenCalledTimes(1);
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('stops at step 1 for the last site admin: an alert and no Continue', async () => {
    await open(plan({ isLastSiteAdmin: true }));
    expect(currentAlert()).toHaveTextContent(/only site admin/);
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });
});

describe('DeleteAccountDialog step 2: workspaces', () => {
  it('disables Continue until every shared workspace has a choice', async () => {
    await open();
    await user.click(button('Continue'));
    expect(screen.getByText(/You own 3 workspaces/)).toBeInTheDocument();
    expect(isOff(button('Continue'))).toBe(true);
    await user.click(within(card('Family')).getByRole('button', { name: 'Transfer to' }));
    expect(isOff(button('Continue'))).toBe(true);
    await user.click(within(card('Book club')).getByRole('button', { name: 'Delete it' }));
    expect(isOff(button('Continue'))).toBe(false);
  });

  it('lists admins first in the New owner picker and keeps the pick', async () => {
    await open();
    await user.click(button('Continue'));
    await user.click(within(card('Family')).getByRole('button', { name: 'Transfer to' }));
    const select = screen.getByLabelText('New owner');
    const options = within(select)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual([
      'Kim Lee (kim.lee@example.com)',
      'Sam Rivera (sam.rivera@example.com)',
    ]);
    await user.selectOptions(select, 'u-sam');
    expect(select).toHaveValue('u-sam');
  });

  it('lists workspaces with no other members as deleted with the account', async () => {
    await open();
    await user.click(button('Continue'));
    expect(within(card('Personal')).getByText(/deleted with your account/)).toBeInTheDocument();
  });

  it('offers only Delete it when the other members cannot be a new owner', async () => {
    await open(
      plan({ ownedShared: [{ ...FAMILY, otherMembers: [] }], ownedSolo: [], memberOfCount: 0 }),
    );
    await user.click(button('Continue'));
    const family = card('Family');
    expect(within(family).queryByRole('button', { name: 'Transfer to' })).toBeNull();
    expect(within(family).getByRole('button', { name: 'Delete it' })).toBeInTheDocument();
    expect(isOff(button('Continue'))).toBe(true);
    await user.click(within(family).getByRole('button', { name: 'Delete it' }));
    expect(isOff(button('Continue'))).toBe(false);
  });

  it('goes back to step 1 and moves focus to the step label', async () => {
    await open();
    await user.click(button('Continue'));
    expect(screen.getByText('Step 2 of 3')).toHaveFocus();
    await user.click(button('Back'));
    expect(screen.getByText('Step 1 of 3')).toHaveFocus();
  });

  it('skips the workspace step when the person owns none', async () => {
    await open(plan({ ownedShared: [], ownedSolo: [], memberOfCount: 1 }), 2);
    await user.click(button('Continue'));
    expect(await screen.findByLabelText('Type DELETE to confirm')).toBeInTheDocument();
    expect(screen.getByText(/You'll leave 1 other workspace\./)).toBeInTheDocument();
  });
});

describe('DeleteAccountDialog step 3: confirm', () => {
  it('summarizes the choices and enables Delete my account only for DELETE', async () => {
    await open();
    await toConfirm();
    expect(
      screen.getByText(
        /Family will be given to the new owner you chose\. Book club and Personal will be deleted for everyone in it\. You'll leave 2 other workspaces\./,
      ),
    ).toBeInTheDocument();
    const remove = button('Delete my account');
    expect(isOff(remove)).toBe(true);
    await user.type(screen.getByLabelText('Type DELETE to confirm'), 'delete');
    expect(isOff(remove)).toBe(true);
    await user.clear(screen.getByLabelText('Type DELETE to confirm'));
    await typeDelete();
    expect(isOff(remove)).toBe(false);
  });

  it('starts with exactly the decisions, then shows progress, signs out and leaves the notice', async () => {
    let finish!: () => void;
    mocks.start.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    await open();
    await toConfirm();
    await typeDelete();
    await user.click(button('Delete my account'));
    expect(mocks.start).toHaveBeenCalledWith([
      { workspaceId: 'w-family', action: 'transfer', newOwnerUid: 'u-kim' },
      { workspaceId: 'w-club', action: 'delete' },
    ]);
    await act(async () => finish());
    expect(
      await screen.findByText('Deleting your account. You can close this window.'),
    ).toBeVisible();
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(hasDeletionNotice()).toBe(true);
  });

  it('keeps the dialog open on Escape while the deletion starts', async () => {
    mocks.start.mockReturnValue(new Promise(() => {}));
    await open();
    await toConfirm();
    await typeDelete();
    await user.click(button('Delete my account'));
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes on Escape when nothing is running', async () => {
    await open();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});

describe('DeleteAccountDialog error codes', () => {
  async function submitWith(error: unknown, reload?: DeleteAccountPlanResult) {
    mocks.start.mockRejectedValueOnce(error);
    await open();
    await toConfirm();
    await typeDelete();
    if (reload) mocks.plan.mockResolvedValue(reload);
    await user.click(button('Delete my account'));
  }

  it('recent-sign-in: shows the alert and the Google button, reauthenticates, then retries once', async () => {
    mocks.start.mockRejectedValueOnce(fail('failed-precondition', 'recent-sign-in'));
    mocks.start.mockResolvedValueOnce(undefined);
    mocks.reauth.mockResolvedValue({});
    await open();
    await toConfirm();
    await typeDelete();
    await user.click(button('Delete my account'));
    expect(await alertWithText()).toHaveTextContent(
      'Your last sign-in was too long ago. Sign in with Google again, then continue.',
    );
    await user.click(button('Sign in with Google again'));
    await waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(2));
    expect(mocks.reauth).toHaveBeenCalledTimes(1);
    expect(mocks.getIdToken).toHaveBeenCalledWith(true);
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
  });

  it('recent-sign-in: a second refusal after reauth shows the button again and does not loop', async () => {
    mocks.start.mockRejectedValue(fail('failed-precondition', 'recent-sign-in'));
    mocks.reauth.mockResolvedValue({});
    await open();
    await toConfirm();
    await typeDelete();
    await user.click(button('Delete my account'));
    await user.click(await screen.findByRole('button', { name: 'Sign in with Google again' }));
    await waitFor(() => expect(mocks.start).toHaveBeenCalledTimes(2));
    const again = await screen.findByRole('button', { name: 'Sign in with Google again' });
    await waitFor(() => expect(isOff(again)).toBe(false));
    expect(mocks.start).toHaveBeenCalledTimes(2);
  });

  it('recent-sign-in: a canceled Google popup keeps the dialog as it was', async () => {
    mocks.reauth.mockRejectedValue(
      Object.assign(new Error('closed'), { code: 'auth/popup-closed-by-user' }),
    );
    await submitWith(fail('failed-precondition', 'recent-sign-in'));
    await user.click(await screen.findByRole('button', { name: 'Sign in with Google again' }));
    await waitFor(() => expect(mocks.reauth).toHaveBeenCalled());
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(isOff(button('Sign in with Google again'))).toBe(false);
  });

  it('plan-changed: reloads the plan, returns to step 2 with valid choices kept, shows the alert', async () => {
    await submitWith(
      fail('failed-precondition', 'plan-changed'),
      plan({ ownedShared: [{ ...FAMILY, otherMembers: [member('u-sam', 'Sam Rivera')] }, CLUB] }),
    );
    await screen.findByText('Step 2 of 3');
    await waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(2));
    await alertWithText();
    expect(currentAlert()).toHaveTextContent(/Something changed in your workspaces/);
    // Family's transfer went to Kim, who is no longer a member: that choice is asked again. The
    // delete choice for Book club is kept.
    expect(within(card('Book club')).getByRole('button', { name: 'Delete it' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await waitFor(() => expect(isOff(button('Continue'))).toBe(true));
  });

  it('last-site-admin: reloads the plan and stops at step 1', async () => {
    await submitWith(
      fail('failed-precondition', 'last-site-admin'),
      plan({ isLastSiteAdmin: true }),
    );
    await screen.findByText('Step 1 of 3');
    expect(currentAlert()).toHaveTextContent(/only site admin/);
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  it('confirm-mismatch: shows the message and keeps the typed text', async () => {
    await submitWith(fail('invalid-argument', 'confirm-mismatch'));
    expect(await alertWithText()).toHaveTextContent(/confirmation does not match/);
    expect(screen.getByLabelText('Type DELETE to confirm')).toHaveValue('DELETE');
  });

  it('too-many-requests: says how long to wait (retryAfter)', async () => {
    await submitWith(fail('resource-exhausted', 'too-many-requests', { retryAfter: 3 }));
    expect(await alertWithText()).toHaveTextContent('Wait 3 seconds and try again.');
    expect(isOff(button('Delete my account'))).toBe(false);
  });

  it('account-not-approved: shows the message', async () => {
    await submitWith(fail('permission-denied', 'account-not-approved'));
    expect(await alertWithText()).toHaveTextContent("Your account can't do this");
  });

  it('account-deleting: treats the deletion as started, signs out with the notice', async () => {
    await submitWith(fail('permission-denied', 'account-deleting'));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
    expect(hasDeletionNotice()).toBe(true);
    expect(screen.getByText('Deleting your account. You can close this window.')).toBeVisible();
  });

  it('an unknown failure: a plain message and nothing is signed out', async () => {
    await submitWith(fail('internal'));
    expect(await alertWithText()).toHaveTextContent(
      'Could not delete your account. Nothing was changed.',
    );
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
});

describe('DeleteAccountDialog while the callable is off or failing', () => {
  it('unavailable (kill switch): shows "not available yet" and calls nothing else', async () => {
    mocks.plan.mockRejectedValue(fail('unavailable', 'kill-switch'));
    render(<DeleteAccountDialog onClose={onClose} />);
    expect(await alertWithText()).toHaveTextContent(
      'Deleting your account is not available yet. Nothing was changed. Try again later.',
    );
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete my account' })).toBeNull();
    expect(mocks.start).not.toHaveBeenCalled();
    await user.click(button('Close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('offline (unavailable without the kill-switch text): offers Try again', async () => {
    mocks.plan.mockRejectedValueOnce(fail('unavailable', undefined, {}, 'Failed to fetch'));
    render(<DeleteAccountDialog onClose={onClose} />);
    expect(await alertWithText()).toHaveTextContent(/offline/);
    mocks.plan.mockResolvedValueOnce(plan());
    await user.click(button('Try again'));
    expect(await screen.findByText('Step 1 of 3')).toBeInTheDocument();
  });

  it('account-not-approved on plan: shows the message', async () => {
    mocks.plan.mockRejectedValue(fail('permission-denied', 'account-not-approved'));
    render(<DeleteAccountDialog onClose={onClose} />);
    expect(await alertWithText()).toHaveTextContent("Your account can't do this");
  });

  it('account-deleting on plan: shows progress and signs out', async () => {
    mocks.plan.mockRejectedValue(fail('permission-denied', 'account-deleting'));
    render(<DeleteAccountDialog onClose={onClose} />);
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalled());
    expect(hasDeletionNotice()).toBe(true);
  });

  it('too-many-requests on plan: shows the wait', async () => {
    mocks.plan.mockRejectedValue(
      fail('resource-exhausted', 'too-many-requests', { retryAfter: 2 }),
    );
    render(<DeleteAccountDialog onClose={onClose} />);
    expect(await alertWithText()).toHaveTextContent('Wait 2 seconds');
  });
});
