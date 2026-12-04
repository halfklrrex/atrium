import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAWER_QUERY, PHONE_QUERY, useIsDrawerLayout, useIsPhone } from './use-media-query';

const realMatchMedia = window.matchMedia;

/** A matchMedia stub for a viewport width; `resize` fires the change listeners. */
function stubViewport(initial: number) {
  let width = initial;
  const listeners = new Set<() => void>();
  window.matchMedia = ((query: string) => {
    const max = Number(/width < (\d+)px/.exec(query)?.[1] ?? Infinity);
    return {
      get matches() {
        return width < max;
      },
      media: query,
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    };
  }) as unknown as typeof window.matchMedia;
  return (next: number) => {
    width = next;
    listeners.forEach((l) => l());
  };
}

afterEach(() => {
  window.matchMedia = realMatchMedia;
  vi.restoreAllMocks();
});

describe('drawer breakpoint', () => {
  it('uses the drawer below 900 px and the permanent sidebar from 900 px', () => {
    const resize = stubViewport(768);
    const { result } = renderHook(() => useIsDrawerLayout());
    expect(result.current).toBe(true);
    act(() => resize(899));
    expect(result.current).toBe(true);
    act(() => resize(900));
    expect(result.current).toBe(false);
    act(() => resize(1280));
    expect(result.current).toBe(false);
  });

  it('keeps the phone query at 768 px, separate from the drawer', () => {
    stubViewport(768);
    const phone = renderHook(() => useIsPhone());
    const drawer = renderHook(() => useIsDrawerLayout());
    expect(PHONE_QUERY).toBe('(width < 768px)');
    expect(DRAWER_QUERY).toBe('(width < 900px)');
    expect(phone.result.current).toBe(false);
    expect(drawer.result.current).toBe(true);
  });

  it('matches the max-width blocks in the shell and sidebar CSS', () => {
    const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');
    for (const css of [
      read('../components/AppShell/AppShell.module.css'),
      read('../components/Sidebar/Sidebar.module.css'),
    ]) {
      expect(css).toContain('@media (max-width: 899px)');
    }
    expect(read('../components/Sidebar/Sidebar.module.css')).not.toContain('max-width: 767px');
  });
});
