import { describe, expect, it } from 'vitest';
import { makeBoard, makeWorkspace, ts } from '../test/fixtures';
import { effectiveRole, isArchivedWorkspace, isWorkspaceArchived } from './effective-role';

const roles = { u1: 'owner', u2: 'admin', u3: 'member', u4: 'viewer' } as const;
const live = makeWorkspace({ id: 'w1', roles });
const shelved = makeWorkspace({ id: 'w1', roles, archivedAt: ts(), archivedBy: 'u1' });
const board = makeBoard({ id: 'b1', kind: 'main', access: {} });

describe('effectiveRole (WS-archive-1)', () => {
  it('is the normal role in an active workspace', () => {
    expect(effectiveRole(board, 'u1', live)).toBe('owner');
    expect(effectiveRole(board, 'u3', live)).toBe('editor');
    expect(effectiveRole(board, 'u4', live)).toBe('viewer');
  });

  it('turns every role that can open the entity into viewer in an archived workspace', () => {
    for (const uid of ['u1', 'u2', 'u3', 'u4']) {
      expect(effectiveRole(board, uid, shelved)).toBe('viewer');
    }
  });

  it('also demotes an explicit owner or editor grant', () => {
    const granted = makeBoard({ id: 'b2', kind: 'private', access: { u1: 'owner', u3: 'editor' } });
    expect(effectiveRole(granted, 'u1', shelved)).toBe('viewer');
    expect(effectiveRole(granted, 'u3', shelved)).toBe('viewer');
  });

  it('keeps null for people who cannot open it', () => {
    const hidden = makeBoard({ id: 'b3', kind: 'private', access: { u1: 'owner' } });
    expect(effectiveRole(hidden, 'u2', shelved)).toBeNull();
    expect(effectiveRole(board, 'stranger', shelved)).toBeNull();
  });

  it('falls back to the plain role while the workspace is still loading', () => {
    expect(effectiveRole(board, 'u1', null)).toBeNull();
    expect(effectiveRole(board, 'u1', undefined)).toBeNull();
  });

  it('knows when a workspace is archived', () => {
    expect(isWorkspaceArchived(live)).toBe(false);
    expect(isWorkspaceArchived(shelved)).toBe(true);
    expect(isArchivedWorkspace(shelved)).toBe(true);
    expect(isArchivedWorkspace(live)).toBe(false);
    expect(isArchivedWorkspace(null)).toBe(false);
  });
});
