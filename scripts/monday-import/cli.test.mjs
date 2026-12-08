import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCliArgs, resolveOptions } from './monday-import.mjs';

test('"live" is refused as a scratch label, in any case', () => {
  for (const label of ['live', 'LIVE']) {
    const values = parseCliArgs(['--workspace', 'w1', '--owner', 'u1', '--scratch', label]);
    assert.throws(() => resolveOptions(values), /cannot be "live"/);
  }
});
