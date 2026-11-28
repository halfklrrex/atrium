import { describe, expect, it } from 'vitest';
import { describeExportError, describeWait, exportFileName } from './data-export';

describe('exportFileName', () => {
  it('uses the local date, zero padded', () => {
    expect(exportFileName(new Date(2026, 0, 5, 23, 59))).toBe('atrium-my-data-2026-01-05.json');
    expect(exportFileName(new Date(2026, 10, 28))).toBe('atrium-my-data-2026-11-28.json');
  });
});

describe('describeWait', () => {
  it('speaks seconds and minutes', () => {
    expect(describeWait(1)).toBe('1 second');
    expect(describeWait(45)).toBe('45 seconds');
    expect(describeWait(60)).toBe('1 minute');
    expect(describeWait(240)).toBe('4 minutes');
    expect(describeWait(90)).toBe('1 minute 30 seconds');
    expect(describeWait(0)).toBe('1 second');
  });
});

describe('describeExportError', () => {
  it('names the wait for export-too-soon', () => {
    expect(describeExportError({ details: { reason: 'export-too-soon', retryAfter: 240 } })).toBe(
      'You downloaded your data a moment ago. Try again in 4 minutes.',
    );
  });
  it('explains export-too-large', () => {
    expect(describeExportError({ details: { reason: 'export-too-large' } })).toMatch(/too large/);
  });
  it('explains an offline failure', () => {
    expect(describeExportError({ code: 'functions/unavailable' })).toMatch(/offline/);
  });
  it('falls back for anything else without leaking the message', () => {
    expect(describeExportError(new Error('stack internals'))).toBe(
      'Could not prepare your file. Try again in a moment.',
    );
    expect(describeExportError(null)).toBe('Could not prepare your file. Try again in a moment.');
  });
});
