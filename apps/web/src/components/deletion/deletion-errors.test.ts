import { describe, expect, it } from 'vitest';
import { classifyDeletionError, describeDeletionFailure } from './deletion-errors';

const err = (code: string, reason?: string, extra: Record<string, unknown> = {}, message = 'x') =>
  Object.assign(new Error(message), {
    code: `functions/${code}`,
    details: reason ? { reason, ...extra } : undefined,
  });

describe('classifyDeletionError', () => {
  it.each([
    'recent-sign-in',
    'plan-changed',
    'last-site-admin',
    'confirm-mismatch',
    'account-deleting',
    'account-not-approved',
    'not-owner',
  ])('maps the reason %s', (reason) => {
    expect(classifyDeletionError(err('failed-precondition', reason))).toEqual({ kind: reason });
  });

  it('reads retryAfter of too-many-requests, with a default', () => {
    expect(
      classifyDeletionError(err('resource-exhausted', 'too-many-requests', { retryAfter: 7 })),
    ).toEqual({ kind: 'too-many-requests', retryAfter: 7 });
    expect(classifyDeletionError(err('resource-exhausted', 'too-many-requests'))).toEqual({
      kind: 'too-many-requests',
      retryAfter: 2,
    });
  });

  it('tells the kill switch from a network failure (both are `unavailable`)', () => {
    expect(
      classifyDeletionError(
        err('unavailable', 'kill-switch', {}, 'Account deletion is not available yet.'),
      ),
    ).toEqual({ kind: 'unavailable' });
    expect(
      classifyDeletionError(
        err('unavailable', undefined, {}, 'Account deletion is not available yet.'),
      ),
    ).toEqual({
      kind: 'offline',
    });
    expect(classifyDeletionError(err('deadline-exceeded'))).toEqual({ kind: 'offline' });
  });

  it('maps not-found and falls back to other', () => {
    expect(classifyDeletionError(err('not-found'))).toEqual({ kind: 'not-found' });
    expect(classifyDeletionError(err('internal'))).toEqual({ kind: 'other' });
    expect(classifyDeletionError(null)).toEqual({ kind: 'other' });
    expect(classifyDeletionError('boom')).toEqual({ kind: 'other' });
  });
});

describe('describeDeletionFailure', () => {
  it('has plain text for every kind, for both subjects', () => {
    const kinds = [
      { kind: 'unavailable' },
      { kind: 'recent-sign-in' },
      { kind: 'plan-changed' },
      { kind: 'last-site-admin' },
      { kind: 'confirm-mismatch' },
      { kind: 'account-deleting' },
      { kind: 'account-not-approved' },
      { kind: 'not-owner' },
      { kind: 'not-found' },
      { kind: 'too-many-requests', retryAfter: 65 },
      { kind: 'offline' },
      { kind: 'other' },
    ] as const;
    for (const failure of kinds) {
      for (const subject of ['account', 'workspace'] as const) {
        expect(describeDeletionFailure(failure, subject).length).toBeGreaterThan(10);
      }
    }
    expect(describeDeletionFailure({ kind: 'too-many-requests', retryAfter: 65 }, 'account')).toBe(
      'Too many tries. Wait 1 minute 5 seconds and try again.',
    );
  });
});
