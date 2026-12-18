import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeWorkspace, ts } from '../test/fixtures';
import {
  isWorkspaceArchived,
  splitWorkspaces,
  useActiveWorkspaces,
  useArchivedWorkspaces,
  useWorkspaces,
} from './hooks';

const mocks = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock('../lib/firebase', () => ({ db: {} }));
vi.mock('./firestore', () => ({
  queries: { workspacesForMember: (uid: string) => ({ uid }) },
  refs: {},
}));
vi.mock('./useSnapshot', () => ({
  useQuerySnapshot: (q: unknown) => ({ data: q ? mocks.rows : [], loading: false, error: null }),
  useDocSnapshot: () => ({ data: null, loading: false, error: null }),
}));

const active = makeWorkspace({ id: 'a', name: 'Beta' });
const alsoActive = makeWorkspace({ id: 'b', name: 'Alpha', archivedAt: null });
const old = makeWorkspace({ id: 'c', name: 'Old', archivedAt: ts(1_000), archivedBy: 'u1' });
const recent = makeWorkspace({ id: 'd', name: 'Recent', archivedAt: ts(5_000), archivedBy: 'u1' });

describe('workspace lists (WS-archive-1)', () => {
  it('treats absent and null archivedAt as active, a timestamp as archived', () => {
    expect(isWorkspaceArchived(active)).toBe(false);
    expect(isWorkspaceArchived(alsoActive)).toBe(false);
    expect(isWorkspaceArchived(old)).toBe(true);
  });

  it('splits a list and keeps its order', () => {
    const { active: a, archived } = splitWorkspaces([active, old, alsoActive, recent]);
    expect(a.map((w) => w.id)).toEqual(['a', 'b']);
    expect(archived.map((w) => w.id)).toEqual(['c', 'd']);
  });

  it('useWorkspaces still returns everything, sorted by name', () => {
    mocks.rows = [active, old, alsoActive, recent];
    const { result } = renderHook(() => useWorkspaces('u1'));
    expect(result.current.data.map((w) => w.name)).toEqual(['Alpha', 'Beta', 'Old', 'Recent']);
  });

  it('useActiveWorkspaces leaves archived ones out', () => {
    mocks.rows = [active, old, alsoActive, recent];
    const { result } = renderHook(() => useActiveWorkspaces('u1'));
    expect(result.current.data.map((w) => w.name)).toEqual(['Alpha', 'Beta']);
    expect(result.current.loading).toBe(false);
  });

  it('useArchivedWorkspaces lists only archived ones, newest archive first', () => {
    mocks.rows = [active, old, alsoActive, recent];
    const { result } = renderHook(() => useArchivedWorkspaces('u1'));
    expect(result.current.data.map((w) => w.name)).toEqual(['Recent', 'Old']);
  });

  it('returns nothing without a uid', () => {
    mocks.rows = [active, old];
    expect(renderHook(() => useActiveWorkspaces(null)).result.current.data).toEqual([]);
    expect(renderHook(() => useArchivedWorkspaces(null)).result.current.data).toEqual([]);
  });
});
