import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exportMatches, requestedSizes } from './prepare-data.mjs';

test('requestedSizes: default, custom and junk input', () => {
  assert.deepEqual(requestedSizes({}), [1000, 5000, 10000]);
  assert.deepEqual(requestedSizes({ PERF_SIZES: '1000, 5000' }), [1000, 5000]);
  assert.deepEqual(requestedSizes({ PERF_SIZES: 'x,0,-5,2000' }), [2000]);
});

test('exportMatches: only for the exact sizes and a complete export', () => {
  const dir = mkdtempSync(join(tmpdir(), 'perf-data-'));
  try {
    assert.equal(exportMatches([1000], dir), false);
    writeFileSync(join(dir, 'perf-sizes.json'), JSON.stringify({ sizes: [1000] }));
    assert.equal(exportMatches([1000], dir), false, 'no export metadata yet');
    writeFileSync(join(dir, 'firebase-export-metadata.json'), '{}');
    assert.equal(exportMatches([1000], dir), true);
    assert.equal(exportMatches([1000, 5000], dir), false);
    writeFileSync(join(dir, 'perf-sizes.json'), 'not json');
    assert.equal(exportMatches([1000], dir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
