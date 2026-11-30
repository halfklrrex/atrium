// PERF-1: pure helpers shared by the performance spec: statistics and the Markdown table. Kept as
// plain JavaScript in scripts/ so `pnpm test:node` can test them without a browser.

/** The median of a list of numbers (`null` for an empty list; nulls and NaN are ignored). */
export function median(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The p-th percentile (0 to 100, nearest rank) of a list of numbers. */
export function percentile(values, p) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1];
}

/** Frame statistics from the gaps between animation frames, in milliseconds. */
export function summarizeFrames(deltas) {
  const frames = deltas.filter((d) => Number.isFinite(d) && d > 0);
  return {
    frames: frames.length,
    p50: percentile(frames, 50),
    p95: percentile(frames, 95),
    max: frames.length ? Math.max(...frames) : null,
    // A frame slower than two 60 Hz frames counts as dropped.
    slowFrames: frames.filter((d) => d > 33.4).length,
  };
}

/** Count, total and longest of the long tasks (`{ d }` entries, milliseconds). */
export function summarizeLongTasks(tasks) {
  const durations = tasks.map((t) => t.d);
  return {
    count: durations.length,
    totalMs: Math.round(durations.reduce((a, b) => a + b, 0)),
    maxMs: durations.length ? Math.round(Math.max(...durations)) : 0,
  };
}

const fmt = (value, digits = 0, unit = '') =>
  value === null || value === undefined || Number.isNaN(value)
    ? 'n/a'
    : `${Number(value).toLocaleString('en-US', {
        maximumFractionDigits: digits,
        minimumFractionDigits: digits,
      })}${unit}`;

/** The Markdown report for one result file (see board-perf.perf.ts for the shape). */
export function resultsToMarkdown(result) {
  const { meta, boards } = result;
  const lines = [];
  lines.push('# Performance run', '');
  lines.push(
    `- Date: ${meta.date}`,
    `- Target: ${meta.target} (${meta.target === 'build' ? 'production bundle through vite preview' : 'Vite dev server'})`,
    `- Machine: ${meta.cpu}, ${meta.cores} cores, ${meta.memoryGb} GB, ${meta.platform}`,
    `- Browser: ${meta.browser} (headless), viewport ${meta.viewport}`,
    `- Cold opens per board: ${meta.runs} (the median is shown)`,
    '- Firestore: local emulator, so network latency is near zero. Server-side time is not representative of production.',
    '',
  );

  const cols = boards.map((b) => `${b.size.toLocaleString('en-US')} items`);
  const row = (label, pick) => `| ${label} | ${boards.map((b) => pick(b) ?? 'n/a').join(' | ')} |`;
  lines.push(`| Metric | ${cols.join(' | ')} |`, `| --- | ${cols.map(() => '---').join(' | ')} |`);
  lines.push(row('Documents on the board', (b) => fmt(b.documents)));
  lines.push(row('Cold open: first rows (ms)', (b) => fmt(b.open?.median?.firstRowMs)));
  lines.push(row('Cold open: all loaded (ms)', (b) => fmt(b.open?.median?.loadedMs)));
  lines.push(row('Cold open: long tasks (count)', (b) => fmt(b.open?.median?.longTaskCount)));
  lines.push(row('Cold open: long task time (ms)', (b) => fmt(b.open?.median?.longTaskMs)));
  lines.push(row('Cold open: longest task (ms)', (b) => fmt(b.open?.median?.longTaskMaxMs)));
  lines.push(row('Cold open: script time (ms)', (b) => fmt(b.open?.median?.scriptMs)));
  lines.push(row('Cold open: layout + style time (ms)', (b) => fmt(b.open?.median?.layoutStyleMs)));
  lines.push(row('Firestore documents received on open', (b) => fmt(b.open?.median?.docsReceived)));
  lines.push(row('Firestore bytes received on open (KB)', (b) => fmt(b.open?.median?.kbReceived)));
  lines.push(row('DOM nodes after open', (b) => fmt(b.open?.median?.domNodes)));
  lines.push(row('JS heap after open (MB)', (b) => fmt(b.open?.median?.heapMb, 1)));
  lines.push(row('Warm reopen: first rows (ms)', (b) => fmt(b.warm?.firstRowMs)));
  lines.push(row('Warm reopen: all loaded (ms)', (b) => fmt(b.warm?.loadedMs)));
  lines.push(row('Warm reopen: documents received', (b) => fmt(b.warm?.docsReceived)));
  lines.push(row('Scroll: frame p50 (ms)', (b) => fmt(b.scroll?.frames.p50, 1)));
  lines.push(row('Scroll: frame p95 (ms)', (b) => fmt(b.scroll?.frames.p95, 1)));
  lines.push(row('Scroll: worst frame (ms)', (b) => fmt(b.scroll?.frames.max, 1)));
  lines.push(row('Scroll: slow frames', (b) => fmt(b.scroll?.frames.slowFrames)));
  lines.push(row('Scroll: long task time (ms)', (b) => fmt(b.scroll?.longTasks.totalMs)));
  lines.push(row('Search "garden": until rows update (ms)', (b) => fmt(b.filter?.applyMs)));
  lines.push(row('Search "garden": long task time (ms)', (b) => fmt(b.filter?.longTasks.totalMs)));
  lines.push(row('Search cleared: until rows update (ms)', (b) => fmt(b.filter?.clearMs)));
  lines.push(row('Cell edit: until the cell shows it (ms)', (b) => fmt(b.edit?.uiMs)));
  lines.push(row('Cell edit: until the write is acknowledged (ms)', (b) => fmt(b.edit?.ackMs)));
  lines.push(row('Switch to Kanban: cards drawn (ms)', (b) => fmt(b.kanban?.ms)));
  lines.push(row('Switch to Kanban: long task time (ms)', (b) => fmt(b.kanban?.longTasks.totalMs)));
  lines.push(row('Switch to Calendar: items drawn (ms)', (b) => fmt(b.calendar?.ms)));
  lines.push(
    row('Switch to Calendar: long task time (ms)', (b) => fmt(b.calendar?.longTasks.totalMs)),
  );
  lines.push(row('JS heap at the end (MB)', (b) => fmt(b.heapEndMb, 1)));
  lines.push('');

  const notes = boards.flatMap((b) => (b.notes ?? []).map((n) => `- ${b.size} items: ${n}`));
  if (notes.length) lines.push('## Notes', '', ...notes, '');
  return lines.join('\n');
}
