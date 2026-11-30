import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  median,
  percentile,
  resultsToMarkdown,
  summarizeFrames,
  summarizeLongTasks,
} from './report-format.mjs';

test('median: odd, even, empty and non-finite values', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
  assert.equal(median([null, NaN, 5]), 5);
});

test('percentile: nearest rank', () => {
  const values = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(values, 50), 50);
  assert.equal(percentile(values, 95), 95);
  assert.equal(percentile(values, 100), 100);
  assert.equal(percentile([], 95), null);
});

test('summarizeFrames counts frames slower than two 60 Hz frames', () => {
  const summary = summarizeFrames([16.7, 16.7, 16.7, 50, 120, 0, NaN]);
  assert.equal(summary.frames, 5);
  assert.equal(summary.slowFrames, 2);
  assert.equal(summary.max, 120);
});

test('summarizeLongTasks', () => {
  assert.deepEqual(summarizeLongTasks([]), { count: 0, totalMs: 0, maxMs: 0 });
  assert.deepEqual(summarizeLongTasks([{ d: 60.4 }, { d: 200.2 }]), {
    count: 2,
    totalMs: 261,
    maxMs: 200,
  });
});

test('resultsToMarkdown renders a table with n/a for missing numbers', () => {
  const tasks = { count: 0, totalMs: 0, maxMs: 0 };
  const md = resultsToMarkdown({
    meta: {
      date: '2026-11-30',
      target: 'build',
      cpu: 'Test CPU',
      cores: 8,
      memoryGb: 16,
      platform: 'darwin',
      browser: 'Chromium 1',
      viewport: '1440x900',
      runs: 3,
    },
    boards: [
      {
        size: 1000,
        documents: 1202,
        open: { median: { firstRowMs: 800, loadedMs: 1500.4, longTaskCount: 2 } },
        scroll: { frames: summarizeFrames([16, 17]), longTasks: tasks },
        notes: ['a note'],
      },
    ],
  });
  assert.match(md, /\| Metric \| 1,000 items \|/);
  assert.match(md, /Cold open: all loaded \(ms\) \| 1,500 \|/);
  assert.match(md, /Warm reopen: first rows \(ms\) \| n\/a \|/);
  assert.match(md, /- 1000 items: a note/);
});
