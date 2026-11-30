import { describe, expect, it } from 'vitest';
import { IDEMPOTENCY_LEASE_MS } from '../api/idempotency';
import { FakeMcpIdempotencyStore } from './idempotency';

describe('MCP idempotency store: the run token', () => {
  it('lets only the holder of the pending marker complete or release it', async () => {
    const store = new FakeMcpIdempotencyStore();
    const a = await store.begin('u_mcp:k', 'h', 1000);
    expect(a.kind).toBe('run');
    // The lease runs out; a retry takes the key.
    const b = await store.begin('u_mcp:k', 'h', 1000 + IDEMPOTENCY_LEASE_MS + 1);
    expect(b.kind).toBe('run');
    const tokenA = (a as { token: string }).token;
    const tokenB = (b as { token: string }).token;
    expect(tokenA).not.toBe(tokenB);

    // The late first call can neither store its result nor free the key.
    expect(await store.complete('u_mcp:k', 'h', 200, '{"who":"A"}', 5000, tokenA)).toBe(false);
    expect(await store.release('u_mcp:k', tokenA)).toBe(false);
    expect(store.records.get('u_mcp:k')?.state).toBe('pending');

    expect(await store.complete('u_mcp:k', 'h', 200, '{"who":"B"}', 5000, tokenB)).toBe(true);
    const again = await store.begin('u_mcp:k', 'h', 6000);
    expect(again).toMatchObject({ kind: 'replay', body: '{"who":"B"}' });
    // A stale release cannot delete the finished record either.
    expect(await store.release('u_mcp:k', tokenA)).toBe(false);
    expect(store.records.has('u_mcp:k')).toBe(true);
  });
});
