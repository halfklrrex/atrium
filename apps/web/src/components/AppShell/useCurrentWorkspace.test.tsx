import { renderHook } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeBoard, makeWorkspace, ts } from '../../test/fixtures';
import { useCurrentWorkspace } from './useCurrentWorkspace';

const mocks = vi.hoisted(() => ({
  workspaces: [] as unknown[],
  board: null as { workspaceId: string } | null,
  doc: null as { workspaceId: string } | null,
  dashboard: null as { workspaceId: string } | null,
  lastWorkspaceId: null as string | null,
}));

vi.mock('../../lib/firebase', () => ({ db: {} }));
vi.mock('../../auth/auth-context', () => ({
  useAuth: () => ({ user: { uid: 'u1' }, lastWorkspaceId: mocks.lastWorkspaceId }),
}));
vi.mock('../../data', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  useWorkspaces: () => ({ data: mocks.workspaces, loading: false, error: null }),
  useBoard: () => ({ data: mocks.board, loading: false, error: null }),
  useDocMeta: () => ({ data: mocks.doc, loading: false, error: null }),
  useDashboard: () => ({ data: mocks.dashboard, loading: false, error: null }),
}));

const live = makeWorkspace({ id: 'live', name: 'Live' });
const other = makeWorkspace({ id: 'other', name: 'Other' });
const shelved = makeWorkspace({
  id: 'shelved',
  name: 'Shelved',
  archivedAt: ts(),
  archivedBy: 'u1',
});

const at = (path: string) =>
  renderHook(() => useCurrentWorkspace(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={<>{children}</>} />
        </Routes>
      </MemoryRouter>
    ),
  }).result.current;

beforeEach(() => {
  mocks.workspaces = [live, other, shelved];
  mocks.board = null;
  mocks.doc = null;
  mocks.dashboard = null;
  mocks.lastWorkspaceId = null;
});

describe('useCurrentWorkspace with archived workspaces', () => {
  it('lists only active workspaces', () => {
    expect(at('/').workspaces.map((w) => w.id)).toEqual(['live', 'other']);
  });

  it('never falls back to an archived workspace as the last one opened', () => {
    mocks.lastWorkspaceId = 'shelved';
    expect(at('/').workspace?.id).toBe('live');
  });

  it('never falls back to an archived workspace as the first one', () => {
    mocks.workspaces = [shelved, other];
    expect(at('/').workspace?.id).toBe('other');
  });

  it('is null when every workspace is archived', () => {
    mocks.workspaces = [shelved];
    expect(at('/').workspace).toBeNull();
  });

  it('still resolves an archived workspace opened by URL', () => {
    expect(at('/workspaces/shelved').workspace?.id).toBe('shelved');
  });

  it('still resolves an archived workspace through its board', () => {
    mocks.board = makeBoard({ id: 'b1', workspaceId: 'shelved' });
    expect(at('/boards/b1').workspace?.id).toBe('shelved');
  });

  it('resolves an archived workspace through its doc', () => {
    mocks.doc = { workspaceId: 'shelved' };
    expect(at('/docs/d1').workspace?.id).toBe('shelved');
  });

  it('resolves an archived workspace through its dashboard', () => {
    mocks.dashboard = { workspaceId: 'shelved' };
    expect(at('/dashboards/x1').workspace?.id).toBe('shelved');
  });

  it('follows a doc into an active workspace too', () => {
    mocks.lastWorkspaceId = 'live';
    mocks.doc = { workspaceId: 'other' };
    expect(at('/docs/d1').workspace?.id).toBe('other');
  });

  it('keeps remembering an active last workspace', () => {
    mocks.lastWorkspaceId = 'other';
    expect(at('/').workspace?.id).toBe('other');
  });
});
