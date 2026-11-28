/**
 * The daily safety net of the deletion engine (GDPR-2 G2, "The daily safety net"): it starts the final
 * sweep of jobs whose wait is over and restarts jobs that stalled or failed. It runs as a step of
 * `purgeOldNotifications`. A restart is a write to the job document, which triggers the worker.
 * Logs carry job ids and counts only.
 */

/** A job `running` for longer than this without a write counts as stalled. */
export const DELETION_STALL_MS = 60 * 60 * 1000;
/** At most this many jobs are touched per run (the rest wait for tomorrow). */
export const DELETION_SAFETY_NET_MAX_JOBS = 50;

export interface SafetyNetStore {
  /** Ids of jobs with `status == 'sweep-pending'` and `notBefore <= now`. */
  listSweepsDue(nowMs: number, limit: number): Promise<string[]>;
  /** Ids of `failed` jobs and of `running` jobs whose `updatedAt` is older than `staleMs`. */
  listStalled(nowMs: number, staleMs: number, limit: number): Promise<string[]>;
  /**
   * Transaction: when the job is still `sweep-pending` with `notBefore <= now`, sets `status: 'running'`,
   * `phase: 'sweep'`, an empty cursor, `errors: 0` and bumps `runs`. Returns whether it did.
   */
  startSweep(jobId: string, nowMs: number): Promise<boolean>;
  /**
   * Transaction: when the job is `failed`, or `running` and stale, sets `status: 'running'`,
   * `errors: 0`, `nudgedAt` and bumps `runs`. Returns whether it did.
   */
  nudge(jobId: string, nowMs: number, staleMs: number): Promise<boolean>;
}

export interface SafetyNetLogger {
  info(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
}

export interface SafetyNetResult {
  started: string[];
  nudged: string[];
  /** True when any job could not be restarted (the daily run is then marked failed). */
  failed: boolean;
}

/** One job failing never skips the others. */
export async function runDeletionSafetyNet(
  store: SafetyNetStore,
  nowMs: number,
  logger: SafetyNetLogger,
): Promise<SafetyNetResult> {
  const result: SafetyNetResult = { started: [], nudged: [], failed: false };
  const touched = new Set<string>();
  const budget = () => DELETION_SAFETY_NET_MAX_JOBS - touched.size;

  const sweeps = await store.listSweepsDue(nowMs, DELETION_SAFETY_NET_MAX_JOBS);
  for (const jobId of sweeps) {
    if (budget() <= 0) break;
    touched.add(jobId);
    try {
      if (await store.startSweep(jobId, nowMs)) result.started.push(jobId);
    } catch (error) {
      result.failed = true;
      logger.error('Could not start a deletion sweep.', { jobId, code: codeOf(error) });
    }
  }

  const stalled = budget() > 0 ? await store.listStalled(nowMs, DELETION_STALL_MS, budget()) : [];
  for (const jobId of stalled) {
    if (budget() <= 0) break;
    if (touched.has(jobId)) continue;
    touched.add(jobId);
    try {
      if (await store.nudge(jobId, nowMs, DELETION_STALL_MS)) result.nudged.push(jobId);
    } catch (error) {
      result.failed = true;
      logger.error('Could not restart a deletion job.', { jobId, code: codeOf(error) });
    }
  }

  logger.info('Deletion safety net finished.', {
    started: result.started,
    nudged: result.nudged,
  });
  return result;
}

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' || typeof code === 'number' ? String(code) : 'unknown';
};

export interface DailyStep {
  name: string;
  run(): Promise<{ failed?: boolean } | void>;
}

/**
 * Runs the steps of the daily purge one after the other. A step that throws or reports `failed` is
 * logged and never skips the next one. Returns the names of the steps that failed.
 */
export async function runIsolatedSteps(
  steps: ReadonlyArray<DailyStep>,
  logger: Pick<SafetyNetLogger, 'error'>,
): Promise<string[]> {
  const failed: string[] = [];
  for (const step of steps) {
    try {
      const outcome = await step.run();
      if (outcome && outcome.failed) failed.push(step.name);
    } catch (error) {
      failed.push(step.name);
      logger.error(`Daily purge step failed: ${step.name}.`, { code: codeOf(error) });
    }
  }
  return failed;
}
