import { describe, expect, it } from 'vitest';
import { FakeDeletionStore } from './deletion-fake-store';
import {
  DELETION_SAFETY_NET_MAX_JOBS,
  DELETION_STALL_MS,
  runDeletionSafetyNet,
  runIsolatedSteps,
  type SafetyNetStore,
} from './deletion-safety-net';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const noLog = { info() {}, error() {} };

function store(): FakeDeletionStore {
  const s = new FakeDeletionStore();
  s.nowMs = NOW;
  return s;
}

const job = (s: FakeDeletionStore, id: string, over: Record<string, unknown>) =>
  s.db.set(`deletionJobs/${id}`, {
    kind: 'account',
    status: 'running',
    phase: 'user',
    sub: {},
    runs: 4,
    errors: 0,
    notBefore: null,
    updatedAt: NOW,
    ...over,
  });

describe('the daily safety net: a missing index', () => {
  it('skips the sweeps, still restarts stalled jobs, and does not fail the run', async () => {
    const s = store();
    job(s, 'account-due', { status: 'sweep-pending', phase: 'sweep', notBefore: NOW });
    job(s, 'account-failed', { status: 'failed' });
    const real = s.safetyNet();
    const noIndex: SafetyNetStore = {
      ...real,
      listSweepsDue: async () => {
        throw Object.assign(new Error('The query requires an index.'), { code: 9 });
      },
    };
    const lines: string[] = [];
    const result = await runDeletionSafetyNet(noIndex, NOW, {
      info() {},
      error: (message, data) => void lines.push(JSON.stringify([message, data])),
    });
    expect(result.sweepsSkipped).toBe(true);
    expect(result.failed).toBe(false);
    expect(result.started).toEqual([]);
    expect(result.nudged).toEqual(['account-failed']);
    expect(s.db.get('deletionJobs/account-due')).toMatchObject({ status: 'sweep-pending' });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('requires an index');
  });

  it('still throws any other error from the sweep query', async () => {
    const s = store();
    const broken: SafetyNetStore = {
      ...s.safetyNet(),
      listSweepsDue: async () => {
        throw Object.assign(new Error('down'), { code: 14 });
      },
    };
    await expect(runDeletionSafetyNet(broken, NOW, noLog)).rejects.toThrow('down');
  });
});

describe('the daily safety net: sweeps', () => {
  it('starts a sweep-pending job only once notBefore has passed', async () => {
    const s = store();
    job(s, 'account-early', { status: 'sweep-pending', phase: 'sweep', notBefore: NOW + 1 });
    job(s, 'account-due', { status: 'sweep-pending', phase: 'sweep', notBefore: NOW });
    job(s, 'account-late', { status: 'sweep-pending', phase: 'sweep', notBefore: NOW - HOUR });
    const result = await runDeletionSafetyNet(s.safetyNet(), NOW, noLog);
    expect(result.started.sort()).toEqual(['account-due', 'account-late']);
    expect(s.db.get('deletionJobs/account-early')).toMatchObject({
      status: 'sweep-pending',
      runs: 4,
    });
    // The write that starts the worker also bumps `runs`, so a slice in flight cannot overwrite it.
    expect(s.db.get('deletionJobs/account-due')).toMatchObject({
      status: 'running',
      phase: 'sweep',
      sub: {},
      errors: 0,
      runs: 5,
    });
  });

  it('is idempotent: a job already started is not started twice', async () => {
    const s = store();
    job(s, 'account-due', { status: 'sweep-pending', phase: 'sweep', notBefore: NOW });
    await runDeletionSafetyNet(s.safetyNet(), NOW, noLog);
    const second = await runDeletionSafetyNet(s.safetyNet(), NOW, noLog);
    expect(second.started).toEqual([]);
    expect(s.db.get('deletionJobs/account-due')?.runs).toBe(5);
  });
});

describe('the daily safety net: stalled and failed jobs', () => {
  it('nudges failed jobs and running jobs idle for more than an hour', async () => {
    const s = store();
    job(s, 'account-failed', { status: 'failed', errors: 20 });
    job(s, 'account-stalled', { updatedAt: NOW - DELETION_STALL_MS - 1 });
    job(s, 'account-busy', { updatedAt: NOW - DELETION_STALL_MS + 1000 });
    job(s, 'account-waiting', { status: 'sweep-pending', notBefore: NOW + HOUR, updatedAt: 0 });
    const result = await runDeletionSafetyNet(s.safetyNet(), NOW, noLog);
    expect(result.nudged.sort()).toEqual(['account-failed', 'account-stalled']);
    expect(s.db.get('deletionJobs/account-failed')).toMatchObject({
      status: 'running',
      errors: 0,
      nudgedAt: NOW,
      runs: 5,
    });
    expect(s.db.get('deletionJobs/account-busy')?.runs).toBe(4);
    expect(s.db.get('deletionJobs/account-waiting')).toMatchObject({
      status: 'sweep-pending',
      runs: 4,
    });
  });
});

describe('the daily safety net: limits and isolation', () => {
  it('touches at most 50 jobs a run', async () => {
    const s = store();
    for (let i = 0; i < 70; i += 1) {
      job(s, `account-f${String(i).padStart(2, '0')}`, { status: 'failed' });
    }
    const result = await runDeletionSafetyNet(s.safetyNet(), NOW, noLog);
    expect(result.nudged).toHaveLength(DELETION_SAFETY_NET_MAX_JOBS);
  });

  it('one job failing does not skip the others, and is reported', async () => {
    const s = store();
    job(s, 'account-a', { status: 'sweep-pending', notBefore: NOW });
    job(s, 'account-b', { status: 'sweep-pending', notBefore: NOW });
    job(s, 'account-c', { status: 'failed' });
    const real = s.safetyNet();
    const logged: string[] = [];
    const flaky: SafetyNetStore = {
      ...real,
      startSweep: async (id, nowMs) => {
        if (id === 'account-a')
          throw Object.assign(new Error('Avery Quinn avery@example.com'), { code: 14 });
        return real.startSweep(id, nowMs);
      },
    };
    const result = await runDeletionSafetyNet(flaky, NOW, {
      info() {},
      error: (message, data) => void logged.push(JSON.stringify([message, data])),
    });
    expect(result.failed).toBe(true);
    expect(result.started).toEqual(['account-b']);
    expect(result.nudged).toEqual(['account-c']);
    // The log carries the job id and a code, never the error text.
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('account-a');
    expect(logged[0]).not.toContain('Avery');
    expect(logged[0]).not.toContain('example.com');
  });
});

describe('runIsolatedSteps', () => {
  it('runs every step even when one throws or reports a failure', async () => {
    const ran: string[] = [];
    const errors: string[] = [];
    const failed = await runIsolatedSteps(
      [
        {
          name: 'notifications',
          run: async () => {
            ran.push('notifications');
            throw new Error('Avery Quinn');
          },
        },
        {
          name: 'inbox',
          run: async () => {
            ran.push('inbox');
            return { failed: true };
          },
        },
        {
          name: 'deletions',
          run: async () => {
            ran.push('deletions');
          },
        },
      ],
      { error: (message) => void errors.push(message) },
    );
    expect(ran).toEqual(['notifications', 'inbox', 'deletions']);
    expect(failed).toEqual(['notifications', 'inbox']);
    expect(errors.join()).not.toContain('Avery');
  });

  it('reports nothing when every step is fine', async () => {
    expect(
      await runIsolatedSteps([{ name: 'one', run: async () => ({ failed: false }) }], {
        error() {},
      }),
    ).toEqual([]);
  });
});
