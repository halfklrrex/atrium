import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_DELETION_PHASES,
  WORKSPACE_DELETION_PHASES,
  deleteAccountPlanResultSchema,
  deleteAccountRequestSchema,
  deleteWorkspaceRequestSchema,
  deletionAuditEntrySchema,
  deletionJobSchema,
} from './deletion';
import { workspaceSchema } from './workspace';
import { userSchema } from './user';

const ts = { seconds: 1, nanoseconds: 0, toDate: () => new Date(1000), toMillis: () => 1000 };

const accountJob = {
  kind: 'account' as const,
  uid: 'u1',
  email: 'avery@example.com',
  workspaceId: null,
  transfers: [{ workspaceId: 'w1', newOwnerUid: 'u2' }],
  deleteWorkspaces: ['w2'],
  status: 'running' as const,
  phase: 'lock' as const,
  sub: {},
  runs: 0,
  errors: 0,
  lastError: null,
  counts: {},
  lockedAt: null,
  notBefore: null,
  createdAt: ts,
  updatedAt: ts,
};

describe('deletionJobSchema', () => {
  it('accepts an account job and a workspace job', () => {
    expect(deletionJobSchema.safeParse(accountJob).success).toBe(true);
    const workspaceJob = {
      ...accountJob,
      kind: 'workspace' as const,
      email: null,
      workspaceId: 'w1',
      transfers: [],
      deleteWorkspaces: [],
      phase: 'boards' as const,
      sub: { workspaceId: 'w1', phase: 'boards' as const, after: null },
    };
    expect(deletionJobSchema.safeParse(workspaceJob).success).toBe(true);
  });

  it('refuses a phase of the other kind and a workspace job without a workspace', () => {
    expect(deletionJobSchema.safeParse({ ...accountJob, phase: 'boards' }).success).toBe(false);
    expect(
      deletionJobSchema.safeParse({ ...accountJob, kind: 'workspace', phase: 'seal' }).success,
    ).toBe(false);
  });

  it('refuses unknown fields, a bad status and an over-long error', () => {
    expect(deletionJobSchema.safeParse({ ...accountJob, extra: 1 }).success).toBe(false);
    expect(deletionJobSchema.safeParse({ ...accountJob, status: 'done' }).success).toBe(false);
    expect(deletionJobSchema.safeParse({ ...accountJob, lastError: 'x'.repeat(301) }).success).toBe(
      false,
    );
  });

  it('lists the account phases in worker order, lock first and finish last', () => {
    expect(ACCOUNT_DELETION_PHASES[0]).toBe('lock');
    expect(ACCOUNT_DELETION_PHASES.at(-1)).toBe('finish');
    expect(WORKSPACE_DELETION_PHASES[0]).toBe('seal');
  });
});

describe('deletionAuditEntrySchema', () => {
  it('holds counts only: any identifier is refused', () => {
    const entry = { kind: 'account', startedAt: ts, finishedAt: ts, counts: { boards: 2 } };
    expect(deletionAuditEntrySchema.safeParse(entry).success).toBe(true);
    for (const key of ['uid', 'workspaceId', 'name', 'email']) {
      expect(deletionAuditEntrySchema.safeParse({ ...entry, [key]: 'x' }).success).toBe(false);
    }
  });
});

describe('deleteAccountRequestSchema', () => {
  it('accepts plan, and start with typed DELETE and one decision per workspace', () => {
    expect(deleteAccountRequestSchema.safeParse({ action: 'plan' }).success).toBe(true);
    expect(
      deleteAccountRequestSchema.safeParse({
        action: 'start',
        confirm: 'DELETE',
        decisions: [
          { workspaceId: 'w1', action: 'transfer', newOwnerUid: 'u2' },
          { workspaceId: 'w2', action: 'delete' },
        ],
      }).success,
    ).toBe(true);
  });

  it('refuses a wrong confirmation, duplicate decisions and a transfer without a new owner', () => {
    const start = { action: 'start', confirm: 'DELETE', decisions: [] };
    expect(deleteAccountRequestSchema.safeParse({ ...start, confirm: 'delete' }).success).toBe(
      false,
    );
    expect(
      deleteAccountRequestSchema.safeParse({
        ...start,
        decisions: [
          { workspaceId: 'w1', action: 'delete' },
          { workspaceId: 'w1', action: 'delete' },
        ],
      }).success,
    ).toBe(false);
    expect(
      deleteAccountRequestSchema.safeParse({
        ...start,
        decisions: [{ workspaceId: 'w1', action: 'transfer' }],
      }).success,
    ).toBe(false);
  });
});

describe('deleteAccountPlanResultSchema and deleteWorkspaceRequestSchema', () => {
  it('accepts an empty plan', () => {
    const plan = { ownedShared: [], ownedSolo: [], memberOfCount: 0, isLastSiteAdmin: false };
    expect(deleteAccountPlanResultSchema.safeParse(plan).success).toBe(true);
  });

  it('asks for a workspace id and the typed name', () => {
    expect(
      deleteWorkspaceRequestSchema.safeParse({ workspaceId: 'w1', confirmName: 'Team' }).success,
    ).toBe(true);
    expect(deleteWorkspaceRequestSchema.safeParse({ workspaceId: 'w1' }).success).toBe(false);
  });
});

describe('server-only fields on existing schemas', () => {
  it('accepts deletingAt and deletionJobId on a workspace, and lastExportAt on a user', () => {
    const workspace = {
      name: 'Team',
      description: '',
      icon: 'T',
      color: '#6161ff',
      ownerId: 'u1',
      memberIds: ['u1'],
      roles: { u1: 'owner' },
      kind: 'open',
      createdAt: ts,
      createdBy: 'u1',
      updatedAt: ts,
    };
    expect(workspaceSchema.safeParse(workspace).success).toBe(true);
    expect(
      workspaceSchema.safeParse({ ...workspace, deletingAt: ts, deletionJobId: 'workspace-w1' })
        .success,
    ).toBe(true);
    const user = {
      displayName: 'Avery Quinn',
      email: 'avery@example.com',
      photoURL: null,
      timezone: 'UTC',
      locale: 'en',
      lastWorkspaceId: null,
      theme: 'system',
      createdAt: ts,
    };
    expect(userSchema.safeParse(user).success).toBe(true);
    expect(userSchema.safeParse({ ...user, lastExportAt: ts }).success).toBe(true);
  });
});
