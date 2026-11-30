import {
  DELETE_ACCOUNT_CONFIRM_WORD,
  type DeleteAccountPlanResult,
  type DeletionPlanSharedWorkspace,
} from '@atrium/shared';
import {
  Button,
  Loader,
  Modal,
  ModalBasicLayout,
  ModalContent,
  ModalHeader,
  TextField,
} from '@vibe/core';
import { GoogleAuthProvider, reauthenticateWithPopup } from 'firebase/auth';
import { useCallback, useEffect, useRef, useState } from 'react';
import { signInErrorMessage, isSilentSignInError } from '../../auth/auth-errors';
import { useAuth } from '../../auth/auth-context';
import { setDeletionNotice } from '../../auth/deletion-notice';
import { deletionCalls } from '../../lib/callables';
import { auth } from '../../lib/firebase';
import { submitOnEnter } from '../dialogs/submitOnEnter';
import {
  allChosen,
  keepValidChoices,
  memberLabel,
  summarize,
  toDecisions,
  transferCandidates,
  type Choices,
} from './deletion-model';
import { classifyDeletionError, describeDeletionFailure } from './deletion-errors';
import styles from './deletion.module.css';

type Phase = 'loading' | 'unavailable' | 'loadFailed' | 'steps' | 'working';
type Step = 1 | 2 | 3;

const TITLES: Record<Step, string> = {
  1: 'Delete my account',
  2: 'Your workspaces',
  3: 'Confirm deletion',
};

/** Settings > Privacy and data > Delete my account (GDPR-2 G2): warning, workspaces, confirm. */
export function DeleteAccountDialog({ onClose }: { onClose: () => void }) {
  const { signOut } = useAuth();
  const [phase, setPhase] = useState<Phase>('loading');
  const [loadMessage, setLoadMessage] = useState('');
  const [plan, setPlan] = useState<DeleteAccountPlanResult | null>(null);
  const [step, setStep] = useState<Step>(1);
  const [choices, setChoices] = useState<Choices>({});
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);
  const [busy, setBusy] = useState(false);
  const stepRef = useRef<HTMLParagraphElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadPlan = useCallback(async (): Promise<DeleteAccountPlanResult | null> => {
    setPhase('loading');
    try {
      const loaded = await deletionCalls.plan();
      if (!mounted.current) return null;
      setPlan(loaded);
      setChoices((previous) => keepValidChoices(loaded, previous));
      setPhase('steps');
      return loaded;
    } catch (e) {
      if (!mounted.current) return null;
      const failure = classifyDeletionError(e);
      if (failure.kind === 'account-deleting') {
        void finish();
        return null;
      }
      setLoadMessage(describeDeletionFailure(failure, 'account'));
      setPhase(failure.kind === 'unavailable' ? 'unavailable' : 'loadFailed');
      return null;
    }
    // `finish` only uses stable values (signOut).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // The plan is loaded once when the dialog opens.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPlan();
  }, [loadPlan]);

  // Move focus to the step label when the step changes, so screen readers announce the new step.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    stepRef.current?.focus();
  }, [step]);

  /** The deletion has started (or was already running): sign out and leave a notice on the login page. */
  async function finish() {
    setPhase('working');
    setDeletionNotice();
    try {
      await signOut();
    } catch {
      // The account is locked server-side; the next token refresh fails anyway.
    }
  }

  const hasWorkspaceStep = !!plan && (plan.ownedShared.length > 0 || plan.ownedSolo.length > 0);
  const lastAdmin = !!plan?.isLastSiteAdmin;
  const canClose = !busy && phase !== 'working';
  const safeClose = () => {
    if (canClose) onClose();
  };

  const next = () => {
    setError(null);
    if (step === 1) setStep(hasWorkspaceStep ? 2 : 3);
    else if (step === 2) setStep(3);
  };
  const back = () => {
    setError(null);
    if (step === 3) setStep(hasWorkspaceStep ? 2 : 1);
    else if (step === 2) setStep(1);
  };

  function choose(workspace: DeletionPlanSharedWorkspace, action: 'transfer' | 'delete') {
    setChoices((previous) => {
      if (action === 'delete')
        return { ...previous, [workspace.workspaceId]: { action: 'delete' } };
      const first = transferCandidates(workspace)[0];
      if (!first) return previous;
      const current = previous[workspace.workspaceId];
      return {
        ...previous,
        [workspace.workspaceId]:
          current?.action === 'transfer' ? current : { action: 'transfer', newOwnerUid: first.uid },
      };
    });
  }

  const submit = async () => {
    if (!plan || busy || typed !== DELETE_ACCOUNT_CONFIRM_WORD) return;
    setBusy(true);
    setError(null);
    try {
      await deletionCalls.start(toDecisions(plan, choices));
      await finish();
    } catch (e) {
      if (!mounted.current) return;
      const failure = classifyDeletionError(e);
      setBusy(false);
      switch (failure.kind) {
        case 'recent-sign-in':
          setNeedsReauth(true);
          setError(describeDeletionFailure(failure, 'account'));
          return;
        case 'plan-changed':
        case 'last-site-admin': {
          const loaded = await loadPlan();
          if (!mounted.current || !loaded) return;
          setTyped('');
          setStep(failure.kind === 'last-site-admin' ? 1 : hasStepFor(loaded) ? 2 : 3);
          setError(describeDeletionFailure(failure, 'account'));
          return;
        }
        case 'account-deleting':
          await finish();
          return;
        default:
          setError(describeDeletionFailure(failure, 'account'));
      }
    }
  };

  const reauthenticate = async () => {
    const user = auth.currentUser;
    if (!user || busy) return;
    setBusy(true);
    setError(null);
    try {
      await reauthenticateWithPopup(user, new GoogleAuthProvider());
      await user.getIdToken(true);
    } catch (e) {
      if (!mounted.current) return;
      setBusy(false);
      if (!isSilentSignInError(e)) {
        setError(signInErrorMessage(e) ?? 'Could not sign in again. Try once more.');
      }
      return;
    }
    if (!mounted.current) return;
    setBusy(false);
    setNeedsReauth(false);
    // Retry once, automatically, with the fresh sign-in.
    await submit();
  };

  let body: React.ReactNode;
  let footer: React.ReactNode;
  let title = TITLES[step];

  if (phase === 'loading') {
    title = TITLES[1];
    body = (
      <div className={styles.working} role="status">
        <Loader size="medium" />
        <p className={styles.text}>Checking your workspaces...</p>
      </div>
    );
    footer = (
      <div className={styles.footer}>
        <div className={styles.footerEnd}>
          <Button kind="secondary" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    );
  } else if (phase === 'unavailable' || phase === 'loadFailed') {
    title = TITLES[1];
    body = (
      <div className={styles.body}>
        <p className={styles.alert} role="alert">
          {loadMessage}
        </p>
      </div>
    );
    footer = (
      <div className={styles.footer}>
        <div className={styles.footerEnd}>
          {phase === 'loadFailed' ? (
            <Button kind="secondary" onClick={() => void loadPlan()}>
              Try again
            </Button>
          ) : null}
          <Button kind="secondary" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    );
  } else if (phase === 'working') {
    title = 'Deleting your account';
    body = (
      <div className={styles.working} role="status">
        <Loader size="medium" />
        <p className={styles.text}>Deleting your account. You can close this window.</p>
      </div>
    );
    footer = null;
  } else if (plan) {
    const totalSteps = hasWorkspaceStep ? 3 : 2;
    const shownStep = hasWorkspaceStep ? step : step === 1 ? 1 : 2;
    const stepLabel = (
      <p className={styles.stepLabel} ref={stepRef} tabIndex={-1}>
        Step {shownStep} of {totalSteps}
      </p>
    );

    if (step === 1) {
      body = (
        <div className={styles.body}>
          {stepLabel}
          <p className={styles.text}>
            This permanently removes your account and your personal data. It can&apos;t be undone.
          </p>
          <ul className={styles.bullets}>
            <li>
              Your profile, favorites, recents, notifications, push tokens, API tokens and connected
              apps are deleted.
            </li>
            <li>Your support conversations are deleted.</li>
            <li>
              Updates and replies you wrote on shared boards stay and show as &quot;Deleted
              user&quot;.
            </li>
            <li>Workspaces you own are transferred or deleted. You choose on the next step.</li>
          </ul>
          {lastAdmin ? (
            <p className={styles.alert} role="alert">
              You&apos;re the only site admin. Another account must be made a site admin before you
              can delete yours.
            </p>
          ) : null}
          {error ? (
            <p className={styles.alert} role="alert">
              {error}
            </p>
          ) : null}
        </div>
      );
      footer = (
        <div className={styles.footer}>
          <div className={styles.footerEnd}>
            <Button kind="secondary" onClick={onClose}>
              Cancel
            </Button>
            {lastAdmin ? null : <Button onClick={next}>Continue</Button>}
          </div>
        </div>
      );
    } else if (step === 2) {
      const ready = allChosen(plan, choices);
      body = (
        <div className={styles.body}>
          {stepLabel}
          <p className={styles.text}>
            You own {plan.ownedShared.length + plan.ownedSolo.length} workspace
            {plan.ownedShared.length + plan.ownedSolo.length === 1 ? '' : 's'}. Choose what happens
            to each.
          </p>
          <ul className={styles.cards}>
            {plan.ownedShared.map((workspace) => (
              <WorkspaceChoiceCard
                key={workspace.workspaceId}
                workspace={workspace}
                choice={choices[workspace.workspaceId] ?? null}
                onChoose={(action) => choose(workspace, action)}
                onOwner={(uid) =>
                  setChoices((previous) => ({
                    ...previous,
                    [workspace.workspaceId]: { action: 'transfer', newOwnerUid: uid },
                  }))
                }
              />
            ))}
            {plan.ownedSolo.map((solo) => (
              <li
                key={solo.workspaceId}
                className={`${styles.card} ${styles.cardSolo}`}
                aria-label={solo.name}
              >
                <span className={styles.cardName}>{solo.name}</span>
                <span className={styles.cardMeta}>Only you · deleted with your account</span>
              </li>
            ))}
          </ul>
          {error ? (
            <p className={styles.alert} role="alert">
              {error}
            </p>
          ) : null}
        </div>
      );
      footer = (
        <div className={styles.footer}>
          <Button kind="tertiary" onClick={back}>
            Back
          </Button>
          <div className={styles.footerEnd}>
            <Button kind="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={next} disabled={!ready}>
              Continue
            </Button>
          </div>
        </div>
      );
    } else {
      const confirmed = typed === DELETE_ACCOUNT_CONFIRM_WORD;
      body = (
        <div className={styles.body}>
          {stepLabel}
          {summarize(plan, choices) ? (
            <p className={styles.text}>{summarize(plan, choices)}</p>
          ) : null}
          <TextField
            title="Type DELETE to confirm"
            inputAriaLabel="Type DELETE to confirm"
            value={typed}
            onChange={(value: string) => setTyped(value)}
            onKeyDown={submitOnEnter(() => void submit())}
            disabled={busy}
            autoFocus
            size="medium"
          />
          {error ? (
            <p className={styles.alert} role="alert">
              {error}
            </p>
          ) : null}
          {needsReauth ? (
            <Button kind="secondary" onClick={() => void reauthenticate()} disabled={busy}>
              Sign in with Google again
            </Button>
          ) : null}
        </div>
      );
      footer = (
        <div className={styles.footer}>
          <Button kind="tertiary" onClick={back} disabled={busy}>
            Back
          </Button>
          <div className={styles.footerEnd}>
            <Button kind="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button
              color="negative"
              onClick={() => void submit()}
              disabled={!confirmed || busy}
              loading={busy}
            >
              Delete my account
            </Button>
          </div>
        </div>
      );
    }
  }

  return (
    <Modal
      id="delete-account-dialog"
      show
      size="medium"
      className={styles.modal}
      onClose={safeClose}
    >
      <ModalBasicLayout>
        <ModalHeader title={title} />
        <ModalContent>{body}</ModalContent>
      </ModalBasicLayout>
      {footer}
    </Modal>
  );
}

const hasStepFor = (plan: DeleteAccountPlanResult) =>
  plan.ownedShared.length > 0 || plan.ownedSolo.length > 0;

function WorkspaceChoiceCard({
  workspace,
  choice,
  onChoose,
  onOwner,
}: {
  workspace: DeletionPlanSharedWorkspace;
  choice: Choices[string];
  onChoose: (action: 'transfer' | 'delete') => void;
  onOwner: (uid: string) => void;
}) {
  const candidates = transferCandidates(workspace);
  const others = workspace.otherMembers.length;
  const selectId = `delete-owner-${workspace.workspaceId}`;
  return (
    <li className={styles.card} aria-label={workspace.name}>
      <div className={styles.cardHead}>
        <span className={styles.cardName}>{workspace.name}</span>
        <span className={styles.cardMeta}>
          {others === 0
            ? `${workspace.boardCount} board${workspace.boardCount === 1 ? '' : 's'}`
            : `${others + 1} members · ${workspace.boardCount} board${workspace.boardCount === 1 ? '' : 's'}`}
        </span>
      </div>
      <div className={styles.choices} role="group" aria-label={`What happens to ${workspace.name}`}>
        {candidates.length > 0 ? (
          <Button
            kind="secondary"
            size="small"
            active={choice?.action === 'transfer'}
            aria-pressed={choice?.action === 'transfer'}
            onClick={() => onChoose('transfer')}
          >
            Transfer to
          </Button>
        ) : null}
        <Button
          kind="secondary"
          size="small"
          color={choice?.action === 'delete' ? 'negative' : undefined}
          active={choice?.action === 'delete'}
          aria-pressed={choice?.action === 'delete'}
          onClick={() => onChoose('delete')}
        >
          Delete it
        </Button>
      </div>
      {choice?.action === 'transfer' ? (
        <label className={styles.field} htmlFor={selectId}>
          New owner
          <select
            id={selectId}
            className={styles.select}
            value={choice.newOwnerUid}
            onChange={(e) => onOwner(e.target.value)}
          >
            {candidates.map((member) => (
              <option key={member.uid} value={member.uid}>
                {memberLabel(member)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </li>
  );
}
