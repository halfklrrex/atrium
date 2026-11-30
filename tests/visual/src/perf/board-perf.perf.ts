import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cpus, platform, release, totalmem } from 'node:os';
import { FIRESTORE_DATABASE_ID } from '@atrium/shared';
import { test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  median,
  resultsToMarkdown,
  summarizeFrames,
  summarizeLongTasks,
} from '../../../../scripts/perf/report-format.mjs';
import { FIRESTORE_HOST, PROJECT_ID } from '../env';
import {
  PERF_RESULTS_DIR,
  PERF_RUNS,
  PERF_SIZES,
  PERF_STORAGE_STATE,
  PERF_TARGET,
  PERF_URL,
} from './env';
import { DevTools, FirestoreWire, installProbeOn, type PageProbe } from './probe';

/**
 * PERF-1: how fast the seeded big boards open, scroll, filter, edit and switch views. Numbers only,
 * no assertions: this is a measurement, not a gate. A step that fails is written into the result's
 * notes and the run goes on, so one broken selector never throws away the other numbers.
 *
 * Run it with `pnpm test:perf` (see docs/plans/2026-11-30-perf-baseline.md). It needs the
 * emulators (Java) and writes JSON and Markdown into tests/visual/perf-results/.
 */

declare global {
  interface Window {
    __perf: PageProbe;
  }
}

const VIEWPORT = { width: 1440, height: 900 };
const SETTLE_MS = 800;
const LOAD_TIMEOUT_MS = 300_000;

interface OpenMeasure {
  firstRowMs: number;
  loadedMs: number;
  longTaskCount: number;
  longTaskMs: number;
  longTaskMaxMs: number;
  scriptMs: number;
  layoutStyleMs: number;
  docsReceived: number;
  kbReceived: number;
  domNodes: number;
  heapMb: number;
}

interface Session {
  context: BrowserContext;
  page: Page;
  wire: FirestoreWire;
  dev: DevTools;
}

/** The totals come from DevTools, which also counts time before the page asked for anything. */
async function measureOpen(session: Session, topLevel: number): Promise<OpenMeasure> {
  const { page, wire, dev } = session;
  await page.waitForFunction(
    (top) => {
      const p = window.__perf;
      return (
        p.firstRow !== null && p.countSum >= top && performance.now() - p.lastCountChange > 800 // nothing changed for 800 ms
      );
    },
    topLevel,
    { timeout: LOAD_TIMEOUT_MS, polling: 200 },
  );
  const probe = await page.evaluate(() => ({
    firstRow: window.__perf.firstRow,
    loaded: window.__perf.lastCountChange,
    longTasks: window.__perf.longTasks,
  }));
  const tasks = summarizeLongTasks(probe.longTasks.filter((t) => t.s <= probe.loaded + SETTLE_MS));
  const metrics = await dev.metrics();
  return {
    firstRowMs: Math.round(probe.firstRow ?? 0),
    loadedMs: Math.round(probe.loaded),
    longTaskCount: tasks.count,
    longTaskMs: tasks.totalMs,
    longTaskMaxMs: tasks.maxMs,
    scriptMs: Math.round(metrics.scriptMs),
    layoutStyleMs: Math.round(metrics.layoutMs + metrics.styleMs),
    docsReceived: wire.docsReceived,
    kbReceived: Math.round(wire.bytesReceived / 1024),
    domNodes: metrics.nodes,
    heapMb: Math.round((await dev.heapMb()) * 10) / 10,
  };
}

async function newSession(browser: Browser): Promise<Session> {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    storageState: PERF_STORAGE_STATE,
    baseURL: PERF_URL,
    serviceWorkers: 'block',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  await installProbeOn(context);
  if (process.env.PERF_CACHE === 'memory') {
    await context.addInitScript(() => localStorage.setItem('atrium:firestore-cache', 'memory'));
  }
  const page = await context.newPage();
  const wire = await FirestoreWire.attach(page);
  const dev = await DevTools.attach(page);
  return { context, page, wire, dev };
}

/** Long tasks that started inside `[from, to]` (page clock). */
const longTasksIn = (page: Page, from: number, to: number) =>
  page
    .evaluate(
      ([a, b]) => window.__perf.longTasks.filter((t) => t.s >= (a ?? 0) && t.s <= (b ?? 0)),
      [from, to] as const,
    )
    .then(summarizeLongTasks);

const now = (page: Page) => page.evaluate(() => performance.now());

/** Scrolls the table's scroll container top to bottom in rAF-paced steps; records frame gaps. */
async function scrollThrough(page: Page) {
  return page.evaluate(async () => {
    const grid = document.querySelector('[role="grid"][aria-label$=" items"]');
    let el = grid?.parentElement ?? null;
    while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
    if (!el) return null;
    el.scrollTop = 0;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const stepPx = 900;
    const total = el.scrollHeight - el.clientHeight;
    const steps = Math.min(400, Math.ceil(total / stepPx));
    const deltas: number[] = [];
    const start = performance.now();
    let last = start;
    for (let i = 0; i < steps; i += 1) {
      el.scrollTop += stepPx;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const t = performance.now();
      deltas.push(t - last);
      last = t;
    }
    const rows = document.querySelectorAll('[role="row"][data-item-id]').length;
    return { deltas, start, end: last, steps, scrolledPx: steps * stepPx, totalPx: total, rows };
  });
}

/** Waits until the table's visible rows changed from `previous` and then stayed put for 500 ms. */
async function waitForRowsChange(page: Page, previous: string) {
  await page.waitForFunction(
    (prev) =>
      window.__perf.rowSignature !== prev && performance.now() - window.__perf.lastRowChange > 500,
    previous,
    { timeout: 120_000, polling: 100 },
  );
  return page.evaluate(() => ({
    signature: window.__perf.rowSignature,
    at: window.__perf.lastRowChange,
    // The group headers keep showing the unfiltered count, so the rows are the evidence.
    rowsInDom: document.querySelectorAll('[role="row"][data-item-id]').length,
  }));
}

/** Opens a view tab; returns true when it had to load the URL instead (the page clock restarts). */
async function openView(
  page: Page,
  viewId: string,
  fallbackUrl: string,
  notes: string[],
): Promise<boolean> {
  try {
    await page.locator(`[data-view-id="${viewId}"]`).click({ timeout: 8_000 });
    return false;
  } catch {
    notes.push(`view "${viewId}": tab not found, opened by URL (includes a full page load)`);
    await page.goto(fallbackUrl);
    return true;
  }
}

/** Reads a document straight from the emulator (admin token), to see when a write became visible. */
async function serverValue(boardId: string, itemId: string, field: string): Promise<string | null> {
  const url =
    `http://${FIRESTORE_HOST}/v1/projects/${PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}` +
    `/documents/boards/${boardId}/items/${itemId}`;
  const response = await fetch(url, { headers: { authorization: 'Bearer owner' } });
  if (!response.ok) return null;
  const doc = (await response.json()) as {
    fields?: { values?: { mapValue?: { fields?: Record<string, { stringValue?: string }> } } };
  };
  return doc.fields?.values?.mapValue?.fields?.[field]?.stringValue ?? null;
}

const results: Record<string, unknown>[] = [];
let browserVersion = 'unknown';

test.describe.configure({ mode: 'serial' });

test.afterAll(() => {
  mkdirSync(PERF_RESULTS_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const result = {
    meta: {
      date: new Date().toISOString(),
      target: PERF_TARGET,
      cpu: cpus()[0]?.model ?? 'unknown',
      cores: cpus().length,
      memoryGb: Math.round(totalmem() / 1024 ** 3),
      platform: `${platform()} ${release()}`,
      browser: `Chromium ${browserVersion}`,
      viewport: `${VIEWPORT.width}x${VIEWPORT.height}`,
      runs: PERF_RUNS,
    },
    boards: results,
  };
  const base = `${PERF_RESULTS_DIR}/perf-${stamp}-${PERF_TARGET}`;
  writeFileSync(`${base}.json`, JSON.stringify(result, null, 2));
  writeFileSync(`${base}.md`, resultsToMarkdown(result));
  console.log(`perf results: ${base}.json and ${base}.md`);
});

for (const size of PERF_SIZES) {
  test(`board with ${size} items`, async ({ browser }) => {
    browserVersion = browser.version();
    const boardId = `perfBoard${size}`;
    const boardUrl = `/boards/${boardId}`;
    const notes: string[] = [];
    const board: Record<string, unknown> = { size, notes };
    results.push(board);

    // ---- Cold opens: a new context each time, so nothing is cached (auth only).
    const runs: OpenMeasure[] = [];
    let session: Session | null = null;
    for (let run = 0; run < PERF_RUNS; run += 1) {
      if (session) await session.context.close();
      session = await newSession(browser);
      await session.page.goto(boardUrl, { waitUntil: 'commit' });
      try {
        runs.push(await measureOpen(session, size));
      } catch (error) {
        const shown = await session.page
          .locator('main')
          .innerText({ timeout: 5_000 })
          .catch(() => '');
        notes.push(
          `cold open ${run + 1} never finished loading: ${String(error).slice(0, 120)}; the page showed "${shown.slice(0, 160).replace(/\s+/g, ' ')}"`,
        );
        await session.context.close();
        return;
      }
    }
    if (!session) throw new Error('no session');
    const { page, wire, dev } = session;
    const first = runs[0];
    if (!first) throw new Error('no runs');
    const pick = (key: keyof OpenMeasure) => median(runs.map((r) => r[key]));
    board.open = {
      runs,
      median: Object.fromEntries(
        (Object.keys(first) as (keyof OpenMeasure)[]).map((key) => [key, pick(key)]),
      ),
    };
    board.documents = size + (size / 10) * 2 + 3; // items, subitems (every tenth item has two), board and two views
    const heapAfterOpen = runs.at(-1)?.heapMb;

    // ---- Warm reopen: the same browser profile again, with the Firestore cache filled.
    try {
      await page.waitForTimeout(2_000);
      wire.reset();
      await page.reload({ waitUntil: 'commit' });
      board.warm = await measureOpen(session, size);
    } catch (error) {
      notes.push(`warm reopen failed: ${String(error).slice(0, 200)}`);
    }

    // ---- Scroll through the table.
    try {
      const scroll = await scrollThrough(page);
      if (scroll) {
        board.scroll = {
          frames: summarizeFrames(scroll.deltas),
          longTasks: await longTasksIn(page, scroll.start, scroll.end),
          steps: scroll.steps,
          scrolledPx: scroll.scrolledPx,
          totalPx: scroll.totalPx,
          rowsInDomAtEnd: scroll.rows,
        };
      } else {
        notes.push('scroll: no scrollable table container found');
      }
    } catch (error) {
      notes.push(`scroll failed: ${String(error).slice(0, 200)}`);
    }

    // ---- Filter: the board's search box (a text filter over every visible column).
    try {
      await page.evaluate(() => {
        const grid = document.querySelector('[role="grid"][aria-label$=" items"]');
        let el = grid?.parentElement ?? null;
        while (el && el.scrollHeight <= el.clientHeight + 1) el = el.parentElement;
        if (el) el.scrollTop = 0;
      });
      await page
        .getByRole('toolbar', { name: 'Board tools' })
        .getByRole('button', { name: 'Search' })
        .click();
      const input = page.getByLabel('Search this board');
      const before = await page.evaluate(() => window.__perf.rowSignature);
      const start = await now(page);
      await input.fill('garden');
      const applied = await waitForRowsChange(page, before);
      const clearStart = await now(page);
      await page.getByRole('button', { name: 'Clear search' }).click();
      const cleared = await waitForRowsChange(page, applied.signature);
      board.filter = {
        applyMs: Math.round(applied.at - start),
        clearMs: Math.round(cleared.at - clearStart),
        rowsInDomFiltered: applied.rowsInDom,
        rowsInDomAfterClear: cleared.rowsInDom,
        longTasks: await longTasksIn(page, start, cleared.at),
      };
    } catch (error) {
      notes.push(`filter failed: ${String(error).slice(0, 200)}`);
    }

    // ---- Cell edit round trip on the first visible row's Budget cell.
    try {
      const itemId = await page
        .locator('[role="row"][data-item-id]')
        .first()
        .getAttribute('data-item-id');
      if (!itemId) throw new Error('no row');
      const cell = page.locator(`[data-cell="${itemId}:budget"]`);
      // A click on an editable cell opens its inline editor at once.
      await cell.click();
      await cell.locator('input').fill('987654');
      const start = await now(page);
      const wallStart = Date.now();
      const prof = process.env.PERF_PROFILE ? await page.context().newCDPSession(page) : null;
      if (prof) {
        await prof.send('Profiler.enable');
        await prof.send('Profiler.setSamplingInterval', { interval: 200 });
        await prof.send('Profiler.start');
      }
      await page.keyboard.press('Enter');
      const shown = await page.waitForFunction(
        (id) => {
          const text = document.querySelector(`[data-cell="${id}:budget"]`)?.textContent ?? '';
          return text.replace(/\D/g, '').includes('987654') ? performance.now() : false;
        },
        itemId,
        { timeout: 30_000, polling: 'raf' },
      );
      const uiMs = Math.round(((await shown.jsonValue()) as number) - start);
      if (prof) {
        await new Promise((r) => setTimeout(r, 1500));
        const { profile } = await prof.send('Profiler.stop');
        writeFileSync(
          join(PERF_RESULTS_DIR, `cell-edit-${boardId}.cpuprofile`),
          JSON.stringify(profile),
        );
      }
      let ackMs: number | null = null;
      for (let i = 0; i < 400; i += 1) {
        if ((await serverValue(boardId, itemId, 'budget')) === '987654') {
          ackMs = Date.now() - wallStart;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      board.edit = { uiMs, ackMs };
    } catch (error) {
      notes.push(`cell edit failed: ${String(error).slice(0, 200)}`);
    }

    // ---- Kanban and Calendar: switched to from the table, in the same session.
    for (const [key, path] of [
      ['kanban', 'perf-kanban'],
      ['calendar', 'perf-calendar'],
    ] as const) {
      try {
        const start = await now(page);
        const reloaded = await openView(page, path, `${boardUrl}/views/${path}`, notes);
        const from = reloaded ? 0 : start;
        await page.waitForFunction(
          (kind) => {
            const p = window.__perf;
            const count = kind === 'kanban' ? p.cardCount : p.calendarCount;
            return count > 0 && performance.now() - p.lastViewChange > 800;
          },
          key,
          { timeout: 120_000, polling: 200 },
        );
        const probe = await page.evaluate(() => ({
          at: window.__perf.lastViewChange,
          cards: window.__perf.cardCount,
          items: window.__perf.calendarCount,
        }));
        board[key] = {
          ms: Math.round(probe.at - from),
          drawn: key === 'kanban' ? probe.cards : probe.items,
          longTasks: await longTasksIn(page, from, probe.at),
        };
      } catch (error) {
        notes.push(`${key} view failed: ${String(error).slice(0, 200)}`);
      }
    }

    board.heapAfterOpenMb = heapAfterOpen;
    board.heapEndMb = Math.round((await dev.heapMb()) * 10) / 10;
    await session.context.close();
  });
}
