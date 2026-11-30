import type { BrowserContext, CDPSession, Page } from '@playwright/test';

/** What the in-page probe keeps on `window.__perf`. */
export interface PageProbe {
  longTasks: { s: number; d: number }[];
  /** `performance.now()` when the first item row (or kanban card) appeared. */
  firstRow: number | null;
  firstCard: number | null;
  /** Sum of the group item counts shown in the table ("120 items" labels). */
  countSum: number;
  /** `performance.now()` of the last change of `countSum`. */
  lastCountChange: number;
  /** Number of kanban cards and calendar items in the DOM, and when that last changed. */
  cardCount: number;
  calendarCount: number;
  lastViewChange: number;
  /** The first rows' ids plus the groups' heights: changes when a filter or search changes the table. */
  rowSignature: string;
  lastRowChange: number;
}

/**
 * Runs inside the page before any app code: records long tasks and, from DOM mutations, when the
 * first rows appeared and when the number of rows and cards last changed. It only reads the DOM.
 */
export function installProbe(): void {
  const w = window as unknown as { __perf: PageProbe };
  const probe: PageProbe = {
    longTasks: [],
    firstRow: null,
    firstCard: null,
    countSum: 0,
    lastCountChange: 0,
    cardCount: 0,
    calendarCount: 0,
    lastViewChange: 0,
    rowSignature: '',
    lastRowChange: 0,
  };
  w.__perf = probe;
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        probe.longTasks.push({ s: entry.startTime, d: entry.duration });
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    // Long tasks are Chromium only; the run reports zero.
  }
  let scheduled = false;
  const check = () => {
    scheduled = false;
    const now = performance.now();
    if (probe.firstRow === null && document.querySelector('[role="row"][data-item-id]')) {
      probe.firstRow = now;
    }
    if (probe.firstCard === null && document.querySelector('[data-card]')) probe.firstCard = now;
    let sum = 0;
    document.querySelectorAll('[class*="groupCount"]').forEach((el) => {
      const match = /^(\d+) items?$/.exec(el.textContent?.trim() ?? '');
      if (match) sum += Number(match[1]);
    });
    if (sum !== probe.countSum) {
      probe.countSum = sum;
      probe.lastCountChange = now;
    }
    const rows = [...document.querySelectorAll('[role="row"][data-item-id]')]
      .slice(0, 6)
      .map((row) => row.getAttribute('data-item-id'))
      .join(',');
    const heights = [...document.querySelectorAll('[role="grid"][aria-label$=" items"]')]
      .map((grid) => Math.round(grid.getBoundingClientRect().height))
      .join(',');
    const signature = `${rows}|${heights}`;
    if (signature !== probe.rowSignature) {
      probe.rowSignature = signature;
      probe.lastRowChange = now;
    }
    const cards = document.querySelectorAll('[data-card]').length;
    const calendar = document.querySelectorAll('[data-item]').length;
    if (cards !== probe.cardCount || calendar !== probe.calendarCount) {
      probe.cardCount = cards;
      probe.calendarCount = calendar;
      probe.lastViewChange = now;
    }
  };
  new MutationObserver(() => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(check);
    }
  }).observe(document, { subtree: true, childList: true, characterData: true });
}

export async function installProbeOn(context: BrowserContext): Promise<void> {
  await context.addInitScript(installProbe);
}

/** Totals of the DevTools `Performance` domain, in milliseconds (durations) and counts. */
export interface DevToolsMetrics {
  nodes: number;
  scriptMs: number;
  layoutMs: number;
  styleMs: number;
  taskMs: number;
}

/** A live view of what Chromium itself reports (heap, DOM nodes, script and layout time). */
export class DevTools {
  private constructor(readonly session: CDPSession) {}

  static async attach(page: Page): Promise<DevTools> {
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    return new DevTools(session);
  }

  async metrics(): Promise<DevToolsMetrics> {
    const { metrics } = await this.session.send('Performance.getMetrics');
    const get = (name: string) => metrics.find((m) => m.name === name)?.value ?? 0;
    return {
      nodes: get('Nodes'),
      scriptMs: get('ScriptDuration') * 1000,
      layoutMs: get('LayoutDuration') * 1000,
      styleMs: get('RecalcStyleDuration') * 1000,
      taskMs: get('TaskDuration') * 1000,
    };
  }

  /** Used JS heap in MB after a forced garbage collection, so it shows what is really retained. */
  async heapMb(): Promise<number> {
    await this.session.send('HeapProfiler.collectGarbage');
    const usage = await this.session.send('Runtime.getHeapUsage');
    return usage.usedSize / 1024 / 1024;
  }
}

/**
 * Counts what Firestore sends over the wire: documents (`documentChange` entries in the listen
 * streams, which is what the reads are billed for) and bytes. The emulator has no read counter, so
 * this reads the streamed response bodies through the DevTools network domain.
 */
export class FirestoreWire {
  docsReceived = 0;
  bytesReceived = 0;
  listenResponses = 0;
  private tail = '';
  private readonly streaming = new Set<string>();

  private constructor(private readonly session: CDPSession) {}

  static async attach(page: Page): Promise<FirestoreWire> {
    const session = await page.context().newCDPSession(page);
    const wire = new FirestoreWire(session);
    await session.send('Network.enable');
    session.on('Network.responseReceived', (event) => {
      if (!event.response.url.includes('/google.firestore.v1.Firestore/Listen/')) return;
      wire.listenResponses += 1;
      wire.streaming.add(event.requestId);
      session
        .send('Network.streamResourceContent', { requestId: event.requestId })
        .then((result) => wire.take(result.bufferedData, true))
        .catch(() => undefined);
    });
    session.on('Network.dataReceived', (event) => {
      if (!wire.streaming.has(event.requestId)) return;
      wire.bytesReceived += event.dataLength;
      const data = (event as { data?: string }).data;
      if (data) wire.take(data, false);
    });
    return wire;
  }

  private take(base64: string | undefined, counted: boolean): void {
    if (!base64) return;
    const chunk = Buffer.from(base64, 'base64').toString('utf8');
    if (counted) this.bytesReceived += Buffer.byteLength(chunk);
    const combined = this.tail + chunk;
    this.docsReceived += combined.split('"documentChange"').length - 1;
    // A marker is 16 characters, so keeping the last 15 never counts one twice.
    this.tail = combined.slice(-15);
  }

  reset(): void {
    this.docsReceived = 0;
    this.bytesReceived = 0;
    this.listenResponses = 0;
    this.tail = '';
  }
}
