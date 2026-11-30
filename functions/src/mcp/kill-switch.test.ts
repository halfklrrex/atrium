import { describe, expect, it } from 'vitest';
import { FLAG_CACHE_TTL_MS, createConnectorFlags, type McpConfigDoc } from './kill-switch';

function setup(initial?: McpConfigDoc, env = true) {
  const state = { doc: initial, env, reads: 0, now: 1_000_000, fail: false };
  const flags = createConnectorFlags({
    envEnabled: () => state.env,
    readConfig: async () => {
      state.reads += 1;
      if (state.fail) throw new Error('unavailable');
      return state.doc;
    },
    now: () => state.now,
  });
  return { state, flags };
}

describe('connector flags', () => {
  it('is permissive when the document is missing or has no fields', async () => {
    const a = setup(undefined);
    expect(await a.flags.isEnabled()).toBe(true);
    expect(await a.flags.writesEnabled()).toBe(true);
    const b = setup({});
    expect(await b.flags.isEnabled()).toBe(true);
  });

  it('stops everything with enabled: false, and only writes with writesEnabled: false', async () => {
    const off = setup({ enabled: false });
    expect(await off.flags.isEnabled()).toBe(false);
    const paused = setup({ writesEnabled: false });
    expect(await paused.flags.isEnabled()).toBe(true);
    expect(await paused.flags.writesEnabled()).toBe(false);
  });

  it('only a literal false stops it', async () => {
    const h = setup({ enabled: 'no', writesEnabled: 0 });
    expect(await h.flags.isEnabled()).toBe(true);
    expect(await h.flags.writesEnabled()).toBe(true);
  });

  it('never reads Firestore while the environment switch is off, and cannot turn it on', async () => {
    const h = setup({ enabled: true }, false);
    expect(await h.flags.isEnabled()).toBe(false);
    expect(h.state.reads).toBe(0);
  });

  it('caches for about 30 seconds, then sees the change', async () => {
    const h = setup({});
    expect(await h.flags.isEnabled()).toBe(true);
    h.state.doc = { enabled: false };
    h.state.now += FLAG_CACHE_TTL_MS - 1;
    expect(await h.flags.isEnabled()).toBe(true);
    expect(h.state.reads).toBe(1);
    h.state.now += 1;
    expect(await h.flags.isEnabled()).toBe(false);
    expect(h.state.reads).toBe(2);
  });

  it('shares one read between concurrent requests', async () => {
    const h = setup({});
    await Promise.all([h.flags.isEnabled(), h.flags.writesEnabled(), h.flags.isEnabled()]);
    expect(h.state.reads).toBe(1);
  });

  it('is permissive when the read fails, and keeps the last known value', async () => {
    const h = setup({ enabled: false });
    h.state.fail = true;
    expect(await h.flags.isEnabled()).toBe(true);
    h.state.fail = false;
    h.state.now += FLAG_CACHE_TTL_MS;
    expect(await h.flags.isEnabled()).toBe(false);
    h.state.fail = true;
    h.state.now += FLAG_CACHE_TTL_MS;
    expect(await h.flags.isEnabled()).toBe(false);
  });
});
