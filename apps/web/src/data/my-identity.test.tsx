import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMyIdentity } from './my-identity';

const mocks = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  doc: null as Record<string, unknown> | null,
}));

vi.mock('../lib/firebase', () => ({ db: {} }));
vi.mock('../auth/auth-context', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('./user-settings', () => ({
  useMyUserDoc: () => ({ data: mocks.doc, loading: false }),
}));

describe('useMyIdentity', () => {
  beforeEach(() => {
    mocks.user = {
      uid: 'u1',
      displayName: 'Avery Quinn',
      email: 'avery@example.com',
      photoURL: 'https://example.com/google.png',
    };
    mocks.doc = {};
  });

  it('uses the Google name and picture when nothing was set', () => {
    const { result } = renderHook(() => useMyIdentity());
    expect(result.current).toEqual({
      name: 'Avery Quinn',
      photoURL: 'https://example.com/google.png',
      email: 'avery@example.com',
      googleName: 'Avery Quinn',
      hasNameOverride: false,
      hasPictureOverride: false,
    });
  });

  it('prefers the name and picture set in Atrium', () => {
    mocks.doc = { displayNameOverride: 'Ave', photoVersion: 4 };
    const { result } = renderHook(() => useMyIdentity());
    expect(result.current.name).toBe('Ave');
    expect(result.current.googleName).toBe('Avery Quinn');
    expect(result.current.photoURL).toBe('https://atrium-workboards.web.app/avatar/u1?v=4');
    expect(result.current.hasNameOverride).toBe(true);
    expect(result.current.hasPictureOverride).toBe(true);
  });

  it('falls back to the email, then to "Account", without a Google name', () => {
    mocks.user = { uid: 'u1', displayName: null, email: 'avery@example.com', photoURL: null };
    expect(renderHook(() => useMyIdentity()).result.current.name).toBe('avery@example.com');
    mocks.user = { uid: 'u1', displayName: null, email: null, photoURL: null };
    expect(renderHook(() => useMyIdentity()).result.current.name).toBe('Account');
  });

  it('ignores junk stored in the two fields', () => {
    mocks.doc = { displayNameOverride: '   ', photoVersion: -1 };
    const { result } = renderHook(() => useMyIdentity());
    expect(result.current.hasNameOverride).toBe(false);
    expect(result.current.hasPictureOverride).toBe(false);
  });

  it('is empty while signed out', () => {
    mocks.user = null;
    const { result } = renderHook(() => useMyIdentity());
    expect(result.current.photoURL).toBeNull();
    expect(result.current.name).toBe('Account');
  });
});
