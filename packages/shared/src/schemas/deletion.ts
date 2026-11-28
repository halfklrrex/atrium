import { z } from 'zod';
import { workspaceRoleSchema } from '../roles';
import {
  idSchema,
  timestampSchema,
  uidSchema,
  workspaceIconSchema,
  hexColorSchema,
} from './common';

/**
 * Account and workspace deletion (GDPR-2 G2, docs/specs/GDPR-2-export-and-deletion.md): the job
 * document, the audit row and the requests and results of the `deleteAccount` and `deleteWorkspace`
 * callables. The callable names live in `../privacy.ts`.
 */

/** What a person types to confirm an account deletion. */
export const DELETE_ACCOUNT_CONFIRM_WORD = 'DELETE';
/** How recent the sign-in must be for `deleteAccount` `start` (seconds): ten minutes. */
export const DELETE_ACCOUNT_AUTH_MAX_AGE_SECONDS = 10 * 60;
/** How long after the lock the final sweep waits (a Firebase ID token lives up to an hour): 65 minutes. */
export const DELETE_ACCOUNT_SWEEP_DELAY_MS = 65 * 60 * 1000;
/** How long after the seal a workspace job's final sweep waits: ten minutes. */
export const DELETE_WORKSPACE_SWEEP_DELAY_MS = 10 * 60 * 1000;
/** Consecutive failed slices after which a job is marked `failed`. */
export const DELETION_JOB_MAX_ERRORS = 20;

export const deletionJobKindSchema = z.enum(['account', 'workspace']);
export type DeletionJobKind = z.infer<typeof deletionJobKindSchema>;

export const deletionJobStatusSchema = z.enum(['running', 'sweep-pending', 'failed']);
export type DeletionJobStatus = z.infer<typeof deletionJobStatusSchema>;

/**
 * Phases of an account job, in the order the worker runs them. `personal` holds the person's own
 * rows that are not messages: connected apps and API tokens (revoked at the lock, rows deleted
 * here), API counters and idempotency rows, the webhooks and incoming hooks they created, their docs
 * access, their teams.
 */
export const ACCOUNT_DELETION_PHASES = [
  'lock',
  'inbox',
  'transfers',
  'workspaces',
  'memberships',
  'personal',
  'scrub',
  'user',
  'sweep',
  'finish',
] as const;
export const accountDeletionPhaseSchema = z.enum(ACCOUNT_DELETION_PHASES);
export type AccountDeletionPhase = z.infer<typeof accountDeletionPhaseSchema>;

/** Phases of a workspace job, in order (also the sub-phases of each workspace inside an account job). */
export const WORKSPACE_DELETION_PHASES = [
  'seal',
  'boards',
  'dashboards',
  'docs',
  'references',
  'workspace',
  'sweep',
  'finish',
] as const;
export const workspaceDeletionPhaseSchema = z.enum(WORKSPACE_DELETION_PHASES);
export type WorkspaceDeletionPhase = z.infer<typeof workspaceDeletionPhaseSchema>;

export const deletionJobPhaseSchema = z.union([
  accountDeletionPhaseSchema,
  workspaceDeletionPhaseSchema,
]);
export type DeletionJobPhase = z.infer<typeof deletionJobPhaseSchema>;

/**
 * The collection-group queries of the `scrub` phase, each with its own cursor in `sub.scrub`. The
 * first twelve are the spec's list; `doc-presence` covers `docs/{id}/presence` (addendum).
 */
export const DELETION_SCRUB_STEPS = [
  'updates-author',
  'replies-author',
  'updates-likes',
  'replies-likes',
  'activity-actor',
  'activity-target',
  'notifications-actor',
  'invites-sent',
  'invites-email',
  'views-owner',
  'automations-run-as',
  'presence',
  'doc-presence',
] as const;
export const deletionScrubStepSchema = z.enum(DELETION_SCRUB_STEPS);
export type DeletionScrubStep = z.infer<typeof deletionScrubStepSchema>;

/** One choice made for an owned workspace that has other members. */
export const deletionTransferSchema = z
  .object({ workspaceId: idSchema, newOwnerUid: uidSchema })
  .strict();
export type DeletionTransfer = z.infer<typeof deletionTransferSchema>;

/** The cursor of a job: which workspace and sub-phase, which scrub query, the last document path. */
export const deletionJobSubSchema = z
  .object({
    workspaceId: idSchema.optional(),
    phase: workspaceDeletionPhaseSchema.optional(),
    scrub: deletionScrubStepSchema.optional(),
    after: z.string().max(1500).nullable().optional(),
  })
  .strict();
export type DeletionJobSub = z.infer<typeof deletionJobSubSchema>;

/**
 * `deletionJobs/{jobId}`: the state machine of one deletion. Functions only: no client reads or writes
 * it. `jobId` is `account-{uid}` or `workspace-{workspaceId}`, so a second request finds the first.
 */
export const deletionJobSchema = z
  .object({
    kind: deletionJobKindSchema,
    /** Account: the person. Workspace: the owner who asked. */
    uid: uidSchema,
    /** Account only: the normalized email, needed to delete invites addressed to it. */
    email: z.string().max(320).nullable(),
    /** Workspace jobs. */
    workspaceId: idSchema.nullable(),
    transfers: z.array(deletionTransferSchema),
    deleteWorkspaces: z.array(idSchema),
    status: deletionJobStatusSchema,
    phase: deletionJobPhaseSchema,
    sub: deletionJobSubSchema,
    runs: z.number().int().min(0),
    errors: z.number().int().min(0),
    /** An error code and message, never document contents. */
    lastError: z.string().max(300).nullable(),
    /** Boards, dashboards, threads deleted; workspaces transferred; documents scrubbed. */
    counts: z.record(z.string(), z.number().int().min(0)),
    /** Account: when sign-in was made impossible. */
    lockedAt: timestampSchema.nullable(),
    /** Earliest final sweep (`lockedAt + 65 min`; workspace jobs `now + 10 min`). */
    notBefore: timestampSchema.nullable(),
    /** The random id of the audit row, saved when the job enters `finish`. */
    auditId: z.string().max(64).nullable().optional(),
    /** Set by the daily safety net when it restarts a stalled or failed job. */
    nudgedAt: timestampSchema.nullable().optional(),
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
  })
  .strict()
  .superRefine((job, ctx) => {
    const phases: readonly string[] =
      job.kind === 'account' ? ACCOUNT_DELETION_PHASES : WORKSPACE_DELETION_PHASES;
    if (!phases.includes(job.phase)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Phase does not belong to this kind',
        path: ['phase'],
      });
    }
    if (job.kind === 'workspace' && !job.workspaceId) {
      ctx.addIssue({
        code: 'custom',
        message: 'A workspace job names its workspace',
        path: ['workspaceId'],
      });
    }
  });
export type DeletionJob = z.infer<typeof deletionJobSchema>;

/** `deletionJobs/{jobId}/boards/{boardId}`: a board the job found, so the sweep can delete it again. */
export const deletionJobBoardSchema = z.object({ done: z.boolean() }).strict();
export type DeletionJobBoard = z.infer<typeof deletionJobBoardSchema>;

/**
 * `system/deletionAudit/entries/{autoId}`: that a deletion happened and how big it was. Holds no uid,
 * workspace id, name or email; the strict object keeps it that way. Kept indefinitely.
 */
export const deletionAuditEntrySchema = z
  .object({
    kind: deletionJobKindSchema,
    startedAt: timestampSchema,
    finishedAt: timestampSchema,
    counts: z.record(z.string(), z.number().int().min(0)),
  })
  .strict();
export type DeletionAuditEntry = z.infer<typeof deletionAuditEntrySchema>;

// ---------------------------------------------------------------------------
// deleteAccount
// ---------------------------------------------------------------------------

const planMemberSchema = z
  .object({
    uid: uidSchema,
    displayName: z.string().max(200).nullable(),
    email: z.string().max(320).nullable(),
    role: workspaceRoleSchema,
  })
  .strict();

/** A workspace the person owns that has other members: they choose a new owner or deletion. */
export const deletionPlanSharedWorkspaceSchema = z
  .object({
    workspaceId: idSchema,
    name: z.string().max(80),
    icon: workspaceIconSchema,
    color: hexColorSchema,
    boardCount: z.number().int().min(0),
    otherMembers: z.array(planMemberSchema),
  })
  .strict();
export type DeletionPlanSharedWorkspace = z.infer<typeof deletionPlanSharedWorkspaceSchema>;

export const deleteAccountPlanRequestSchema = z.object({ action: z.literal('plan') }).strict();

/** What `plan` returns: what the dialog has to ask. */
export const deleteAccountPlanResultSchema = z
  .object({
    ownedShared: z.array(deletionPlanSharedWorkspaceSchema),
    ownedSolo: z.array(z.object({ workspaceId: idSchema, name: z.string().max(80) }).strict()),
    /** Workspaces owned by someone else that the person will leave. */
    memberOfCount: z.number().int().min(0),
    isLastSiteAdmin: z.boolean(),
  })
  .strict();
export type DeleteAccountPlanResult = z.infer<typeof deleteAccountPlanResultSchema>;

export const deletionDecisionSchema = z.discriminatedUnion('action', [
  z
    .object({ workspaceId: idSchema, action: z.literal('transfer'), newOwnerUid: uidSchema })
    .strict(),
  z.object({ workspaceId: idSchema, action: z.literal('delete') }).strict(),
]);
export type DeletionDecision = z.infer<typeof deletionDecisionSchema>;

export const deleteAccountStartRequestSchema = z
  .object({
    action: z.literal('start'),
    confirm: z.literal(DELETE_ACCOUNT_CONFIRM_WORD),
    decisions: z
      .array(deletionDecisionSchema)
      .max(200)
      .refine(
        (decisions) => new Set(decisions.map((d) => d.workspaceId)).size === decisions.length,
        'One decision per workspace.',
      ),
  })
  .strict();

export const deleteAccountRequestSchema = z.discriminatedUnion('action', [
  deleteAccountPlanRequestSchema,
  deleteAccountStartRequestSchema,
]);
export type DeleteAccountRequest = z.infer<typeof deleteAccountRequestSchema>;

export const deleteAccountStartResultSchema = z.object({ status: z.literal('started') }).strict();
export type DeleteAccountStartResult = z.infer<typeof deleteAccountStartResultSchema>;

/** `plan` returns the plan, `start` returns `{ status: 'started' }`. */
export const deleteAccountResultSchema = z.union([
  deleteAccountPlanResultSchema,
  deleteAccountStartResultSchema,
]);
export type DeleteAccountResult = z.infer<typeof deleteAccountResultSchema>;

// ---------------------------------------------------------------------------
// deleteWorkspace
// ---------------------------------------------------------------------------

export const deleteWorkspaceRequestSchema = z
  .object({ workspaceId: idSchema, confirmName: z.string().max(200) })
  .strict();
export type DeleteWorkspaceRequest = z.infer<typeof deleteWorkspaceRequestSchema>;

export const deleteWorkspaceResultSchema = z.object({ status: z.literal('started') }).strict();
export type DeleteWorkspaceResult = z.infer<typeof deleteWorkspaceResultSchema>;
